import './loadEnv';
import { timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import compression from 'compression';
import express from 'express';
import { Server, type Socket } from 'socket.io';
import {
  LIMITS,
  type Ack,
  type ClientToServerEvents,
  type DoorsAiModel,
  type ServerToClientEvents,
  type ShutdownNotice,
} from '../shared/types';
import { GM_GRACE_MS, GameError, Room, cleanText, newRoomCode } from './game';
import { randomDoorsTheme, randomTopic } from './topics';
import { AiLimitError, acquireAiSlot, generateTopics, releaseRoomAiSlots, sanitizeGenre } from './ai';
import type { DoorsRound } from './doors';
import { answerQuestion, generateSecretAnswer, judgeGuess, type HistoryItem, type Judgement, type SecretAnswer } from './doorsAi';
import { AI_REPLY_FAILED, generateHints, generateReply, type ItoAiJob } from './itoAi';
import { normalizeText } from '../shared/normalize';
import { gameLog } from './gameLog';
import { logRoomChange, playerName, roundSnapshot } from './roundLog';

const PORT = Number(process.env.PORT ?? 47213);
const HOST_GRACE_MS = 30_000;
const ROOM_IDLE_MS = 60 * 60_000;
// 一度もロビーを出ずに無人になったルームは早く片付ける (作成の連打で枠を埋められないようにする)
const UNPLAYED_ROOM_IDLE_MS = 3 * 60_000;
const SWEEP_INTERVAL_MS = 60_000;
// 人の操作がこの時間無い部屋は、接続中の人がいても全員の接続を切る (開いたまま放置したタブが枠を使い続けないように)。
// 部屋は消さず、切断後は上の ROOM_IDLE_MS / UNPLAYED_ROOM_IDLE_MS で片付ける。環境変数はテストで短くするためのもの
const ROOM_ACTION_IDLE_MS = positiveMs(process.env.ROOM_ACTION_IDLE_MS) ?? 30 * 60_000;

/** 環境変数のミリ秒を読む。有限の正の数でなければ undefined (Infinity で無効にされないように) */
function positiveMs(raw: string | undefined): number | undefined {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}
// 接続元アドレスごとのルーム作成の上限。直近 CREATE_WINDOW_MS に CREATE_MAX_PER_WINDOW 回まで。
// 同じ回線 (会社・会議室) から数部屋を一度に作る使い方は止めず、連打だけを断る。
// 接続ごとに数えると、つなぎ直すだけで逃れられる
const CREATE_WINDOW_MS = 30_000;
const CREATE_MAX_PER_WINDOW = 5;
// 接続元アドレスごとの、まだ一度もロビーを出ていないルームの数の上限。
// 作っては離れるのを繰り返して、少ないアドレスで MAX_ROOMS を埋められないようにする
const MAX_UNPLAYED_ROOMS_PER_KEY = 5;
// 接続元アドレスごとの、itoのAI参加者への質問と例えの作り直しの上限 (全ルーム合計)。
// AI呼出の全体枠 (1分に60回) は全ルームで共有するので、1つの接続元が複数のルームで質問を続けて
// 全体枠を使い切り、ほかのルームのAIを止められないようにする。同じ回線から数人で遊んでも足りる量にする
const AI_REQUEST_WINDOW_MS = 60_000;
const AI_REQUESTS_PER_KEY = 12;
const MAX_ROOMS = 200;
// 接続元アドレスごとの同時接続数。同じ回線 (家庭・会議室・社内) で数ルーム遊ぶ使い方は止めない。
// 50 = 17人が各2〜3タブでも収まる。1部屋14席で3部屋満員でも42本
const MAX_CONNECTIONS_PER_KEY = 50;
// 存在しないコードへの join の失敗は、接続元アドレスごとのトークンバケットで制限する (コードの総当たり対策)。
// 容量 JOIN_FAIL_BUCKET_MAX、JOIN_FAIL_REFILL_MS ごとに1回復するので、総当たりは毎分10件まで。
// 枠を減らすのは異なるコードへの失敗だけで、同じコードは JOIN_FAIL_SAME_CODE_MS の間は1回と数える
// (再起動で消えたルームへ同じ回線の複数人が入り直しても詰まらない)。
// 枠が空の間は、ルームの有無によらず同じ応答で断る。その間の join は枠も回復も動かさない (時刻だけで回復する)
const JOIN_FAIL_BUCKET_MAX = 10;
const JOIN_FAIL_REFILL_MS = 6_000;
const JOIN_FAIL_SAME_CODE_MS = 60_000;
// 同じ席へtoken付きで入ったとき、同じ席の旧ソケットへ送る生存確認の待ち。応答が無ければ下位接続を閉じる
const SEAT_PROBE_TIMEOUT_MS = 3_000;
const EVENTS_PER_SECOND = 20;
// 10の扉の提案・承認・取り消しは人の手の速さで足りるので、全体の上限より狭くする
const DOORS_BURST_WINDOW_MS = 3_000;
const DOORS_BURST_MAX = 6;
// 終了の告知を送ってから接続を閉じるまでの待ち。io.close()は送信待ちのデータを捨てるので、告知が届く間を空ける
const SHUTDOWN_NOTICE_MS = 1_000;
// 終了信号から強制終了までの上限。docker stopの既定の猶予 (10秒) より短くする
const SHUTDOWN_FORCE_EXIT_MS = 5_000;

/** 終了信号を受けた後か。二重の終了処理を防ぎ、新しい接続を断る */
let shuttingDown = false;
const rooms = new Map<string, Room>();
/** 一度でもロビーを出たルームのコード。ルームを消すときに一緒に消す */
const playedRooms = new Set<string>();
/** 放置で切る告知を送り、切断を待っている部屋 */
const closingRooms = new Set<Room>();
/** ルームを作った接続元の単位 (createKey)。ルームを消すときに一緒に消す */
const roomCreators = new Map<string, string>();

const app = express();
// 画面ファイルの場所。ビルド済みJS (dist/server/index.js) からは隣の dist/client、
// 開発時 (tsx server/index.ts) は repo ルートの dist/client を見る。
// ソースの隣の client/ はviteの元ファイルなので、存在の有無ではなく実行中のファイルの種類で分ける
const serverFile = fileURLToPath(import.meta.url);
const clientDir = serverFile.endsWith('.ts')
  ? join(dirname(serverFile), '..', 'dist', 'client')
  : join(dirname(serverFile), '..', 'client');
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; connect-src 'self'; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'",
  );
  next();
});
// 死活確認用。SPAのフォールバックより前に置く。内部の状態は返さない。終了処理中も200のまま (socket.ioのallowRequestや接続数制限はHTTPのこの経路に掛からない)
app.get('/healthz', (_req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({ ok: true });
});
if (existsSync(clientDir)) {
  app.use(compression());
  app.use(
    express.static(clientDir, {
      // 既定のETag/Last-Modifiedは残し、Cache-Controlだけ種類ごとに上書きする
      setHeaders: (res, filePath) => {
        const rel = relative(clientDir, filePath).split(sep);
        if (rel[0] === 'assets') res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        else if (rel[0] === 'bgm' || rel[0] === 'gm') res.setHeader('Cache-Control', 'public, max-age=86400');
        else if (filePath.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache');
      },
    }),
  );
  app.get('/{*path}', (req, res) => {
    // 拡張子付きで見つからない資源 (音声・JS など) は HTML を返さず 404 にする
    if (/\.[A-Za-z0-9]+$/.test(req.path)) {
      res.sendStatus(404);
      return;
    }
    res.set('Cache-Control', 'no-cache');
    // rootを渡すと、配置先パスの`.xxx`ディレクトリ (dotfiles判定) に影響されない
    res.sendFile('index.html', { root: clientDir });
  });
}
const httpServer = createServer(app);
const io = new Server<ClientToServerEvents, ServerToClientEvents, Record<string, never>, SocketData>(httpServer, {
  maxHttpBufferSize: 16 * 1024,
  // 他サイトのページからの接続を断る
  allowRequest: (req, callback) => {
    // 終了処理中は新しい接続を受けない
    if (shuttingDown) return callback('server shutting down', false);
    // 同時接続の上限は、ここ (HTTPの握手) で断る。connectionで切ると、クライアントは自動で再接続せず戻れない
    const addressKey = addressToKey(req.socket.remoteAddress ?? '');
    if (addressKey && (connectionCounts.get(addressKey) ?? 0) >= MAX_CONNECTIONS_PER_KEY) {
      return callback('too many connections', false);
    }
    const origin = req.headers.origin;
    if (!origin) return callback(null, true);
    try {
      callback(null, new URL(origin).host === req.headers.host);
    } catch {
      callback(null, false);
    }
  },
});

interface SocketData {
  code?: string;
  playerId?: string;
  windowStart?: number;
  windowCount?: number;
  doorsWindowStart?: number;
  doorsWindowCount?: number;
}
type GameSocket = Socket<ClientToServerEvents, ServerToClientEvents, Record<string, never>, SocketData>;

// ルーム作成を数える単位ごとの、直近 CREATE_WINDOW_MS 以内に作った時刻 (古い順)
const recentCreates = new Map<string, number[]>();
// AIへの質問・作り直しを数える単位ごとの、直近 AI_REQUEST_WINDOW_MS 以内に受け付けた時刻 (古い順)
const recentAiRequests = new Map<string, number[]>();
// 接続元ごとの同時接続数
const connectionCounts = new Map<string, number>();
// 接続元ごとの、存在しないコードへの join 失敗のトークンバケット
interface JoinBucket {
  tokens: number;
  /** tokens を最後に確定した時刻 (回復の端数を残すため、現在時刻ではなく回復の区切りで進める) */
  refilledAt: number;
  /** 枠を減らしたコードと、そのときの時刻 */
  charged: Map<string, number>;
}
const joinBuckets = new Map<string, JoinBucket>();
/** 時刻だけでバケットを回復させる。join の中身や結果には依存しない */
function refillJoinBucket(b: JoinBucket, now: number): void {
  if (b.tokens >= JOIN_FAIL_BUCKET_MAX) {
    b.refilledAt = now;
    return;
  }
  const gained = Math.floor((now - b.refilledAt) / JOIN_FAIL_REFILL_MS);
  if (gained <= 0) return;
  b.tokens = Math.min(JOIN_FAIL_BUCKET_MAX, b.tokens + gained);
  b.refilledAt = b.tokens >= JOIN_FAIL_BUCKET_MAX ? now : b.refilledAt + gained * JOIN_FAIL_REFILL_MS;
}
/** 枠が空なら次に1回復するまでの秒数 (切り上げ)、空でなければ0 */
function joinBlockedSec(key: string, now: number): number {
  const b = joinBuckets.get(key);
  if (!b) return 0;
  refillJoinBucket(b, now);
  if (b.tokens > 0) return 0;
  return Math.max(1, Math.ceil((b.refilledAt + JOIN_FAIL_REFILL_MS - now) / 1000));
}
/** 枠が空でないときだけ呼ぶ。異なるコードへの失敗だけ枠を減らす */
function recordJoinFailure(key: string, code: string, now: number): void {
  let b = joinBuckets.get(key);
  if (!b) {
    b = { tokens: JOIN_FAIL_BUCKET_MAX, refilledAt: now, charged: new Map() };
    joinBuckets.set(key, b);
  }
  refillJoinBucket(b, now);
  for (const [c, at] of b.charged) if (now - at >= JOIN_FAIL_SAME_CODE_MS) b.charged.delete(c);
  if (b.charged.has(code)) return;
  b.charged.set(code, now);
  if (b.tokens >= JOIN_FAIL_BUCKET_MAX) b.refilledAt = now;
  b.tokens -= 1;
}
/** 合言葉の比較 (長さを揃えてから timingSafeEqual) */
function isJoinKeyValid(room: Room, key: unknown): boolean {
  if (typeof key !== 'string') return false;
  const expected = Buffer.from(room.joinKey);
  const given = Buffer.from(key);
  return given.length === expected.length && timingSafeEqual(given, expected);
}
// IPv6は端末ごとにアドレスを変えられるので、先頭64bit (/64) にまとめて数える
function ipv6Prefix(address: string): string {
  const [head = '', tail = ''] = address.split('::');
  const headGroups = head ? head.split(':') : [];
  const tailGroups = address.includes('::') && tail ? tail.split(':') : [];
  const groups = address.includes('::')
    ? [...headGroups, ...Array<string>(8 - headGroups.length - tailGroups.length).fill('0'), ...tailGroups]
    : headGroups;
  return groups
    .slice(0, 4)
    .map((g) => g.toLowerCase().replace(/^0+(?=.)/, ''))
    .join(':');
}
// 数える単位。アドレスが取れないときは接続ごとに戻す (リバースプロキシを置くと全員が同じアドレスになるので、置く前に見直す)
function addressToKey(rawAddress: string): string | null {
  const address = rawAddress.replace(/^::ffff:/i, '');
  if (!address) return null;
  return address.includes(':') ? `v6:${ipv6Prefix(address)}` : `addr:${address}`;
}
/** その単位が作ったルームのうち、残っていて一度もロビーを出ていないものの数 */
function countUnplayedRoomsBy(key: string): number {
  let n = 0;
  for (const [code, creator] of roomCreators) if (creator === key && !playedRooms.has(code)) n++;
  return n;
}

/**
 * 接続元ごとのAIへの依頼の上限を確かめてから fn を実行する。上限なら GameError を投げる。
 * 数えるのは fn が受け付けたとき (投げずに戻ったとき) だけ。宛先違いなどで断った依頼は数えない
 */
function withAiRequestQuota(key: string, fn: () => void): void {
  const now = Date.now();
  const recent = (recentAiRequests.get(key) ?? []).filter((at) => now - at < AI_REQUEST_WINDOW_MS);
  if (recent.length >= AI_REQUESTS_PER_KEY) {
    recentAiRequests.set(key, recent);
    throw new GameError(`AIへの質問は同じ回線から1分に${AI_REQUESTS_PER_KEY}回までです。少し待ってください`);
  }
  fn();
  recentAiRequests.set(key, [...recent, now]);
}

function createKey(socket: GameSocket): string {
  return addressToKey(socket.handshake.address ?? '') ?? `socket:${socket.id}`;
}

function broadcast(room: Room): void {
  room.lastActiveAt = Date.now();
  logRoomChange(room);
  if (room.phase !== 'lobby') playedRooms.add(room.code);
  // 状態が変わるたびに、AI GMが次にすることがあるかを見る。処理中の印は配信の前に付ける
  driveAiGm(room);
  driveItoAi(room);
  // 10の扉でGMがランダムなら、ロビーで次のGMを引いておいてから配る (切断・退出・設定変更で決め直す)
  room.refreshNextGm();
  for (const s of roomSockets(room.code)) {
    if (s.data.code === room.code && s.data.playerId) {
      s.emit('state', room.viewFor(s.data.playerId));
    }
  }
}

/**
 * 放置された部屋の全員へ告知を送り、届く間を空けてから接続を切る。
 * disconnect(true) (io server disconnect) で切るので、クライアントは自動再接続しない。戻るときは画面の再接続ボタンから
 */
function closeIdleRoom(room: Room): void {
  // 告知から切断までの間に次の掃除が来ても、二重に告知しない
  if (closingRooms.has(room)) return;
  closingRooms.add(room);
  const sockets = [...roomSockets(room.code)];
  for (const s of sockets) s.emit('idle-close', { idleMin: Math.max(1, Math.round(ROOM_ACTION_IDLE_MS / 60_000)) });
  setTimeout(() => {
    closingRooms.delete(room);
    // 告知の後に別の部屋へ移ったソケットは切らない
    for (const s of sockets) if (s.connected && s.data.code === room.code) s.disconnect(true);
  }, SHUTDOWN_NOTICE_MS);
}

/** Socket.IOのroom (socket.join) に入っているソケットだけを返す。全接続は走査しない */
function* roomSockets(code: string): Generator<GameSocket> {
  const ids = io.sockets.adapter.rooms.get(code);
  if (!ids) return;
  for (const id of ids) {
    const s = io.sockets.sockets.get(id);
    if (s) yield s;
  }
}

function aiErrorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** ルームが破棄されておらず、ラウンドが差し替わっていないか */
function isCurrentRound(room: Room, round: DoorsRound): boolean {
  return rooms.get(room.code) === room && room.doors === round;
}

/**
 * AI GMの仕事を1つ始める。答えが未定なら答えを決め、送信済みの提案があれば古い順に1件答える。
 * 終わったら broadcast し、その中で次の仕事を探す。結果が届くまでにラウンドが中止・破棄されていたら捨てる
 */
function driveAiGm(room: Room): void {
  const round = room.doors;
  if (!round?.isAiGm || !round.isRunning || round.aiBusy) return;
  if (round.phase === 'doors-setup') {
    if (round.answer) return;
    round.aiBusy = true;
    generateSecretAnswer(room.code, room.doorsSettings.aiModel, room.topic, room.aiAnswers)
      .then(({ answer, memo }) => {
        if (!isCurrentRound(room, round) || round.phase !== 'doors-setup') return round.endAiAnswer();
        room.setAiAnswer(round, answer, memo);
      })
      .catch((e: unknown) => {
        console.error('AI doors answer failed:', aiErrorText(e));
        const wasSetup = room.doors === round && round.phase === 'doors-setup';
        room.failAiAnswer(round);
        if (wasSetup && e instanceof AiLimitError) {
          room.notice = 'AIの上限に達したので、ロビーに戻りました。少し待ってからもう一度開始してください';
        }
      })
      .finally(() => {
        if (rooms.get(room.code) === room) broadcast(room);
      });
    return;
  }
  const p = round.nextForAi();
  if (!p) return;
  const history = aiHistory(round);
  round.beginAi(p);
  const { id, kind, text } = p;
  const secret = { answer: round.answer, memo: round.memo };
  const job =
    kind === 'question'
      ? answerQuestion(room.code, room.doorsSettings.aiModel, secret, history, text).then((reply) => {
          if (isCurrentRound(room, round) && round.isAwaitingAi(id)) round.applyAiQuestion(id, reply);
        })
      : judge(room.code, room.doorsSettings.aiModel, secret, text).then(({ verdict, reason }) => {
          if (isCurrentRound(room, round) && round.isAwaitingAi(id)) round.applyAiGuess(id, verdict, reason);
        });
  job
    .catch((e: unknown) => {
      console.error('AI doors reply failed:', aiErrorText(e));
      if (isCurrentRound(room, round) && round.isAwaitingAi(id)) {
        round.failAi(
          id,
          e instanceof AiLimitError
            ? 'AIの上限に達しました。少し待ってからホストが再試行してください'
            : 'AIの応答に失敗しました。ホストは再試行できます',
        );
      }
    })
    .finally(() => {
      // 結果を捨てた場合も、処理中の印を残して進行を止めない
      round.releaseAi(id);
      if (rooms.get(room.code) !== room) return;
      room.phase = room.doors?.phase ?? room.phase;
      // AIの回答で手番が動き出す・止まるので、誰も操作しなくても時間切れが起きるよう付け直す
      room.syncDoorsTimer();
      broadcast(room);
    });
}

/**
 * itoのAI参加者の順番待ちから1件を流す (ルーム内で同時に1件だけ)。終わったら broadcast し、その中で次の1件を探す。
 * 結果はラウンド番号と照合してから反映する。待合室へ戻った後に届いた古い応答は Room 側で捨てる
 */
function driveItoAi(room: Room): void {
  const table = room.itoAi;
  if (table.running || room.phase === 'lobby') return;
  const job = table.takeJob();
  if (!job) return;
  table.running = true;
  runItoAiJob(room, room.round, job)
    .catch((e: unknown) => console.error('ito AI job chain failed:', aiErrorText(e)))
    .finally(() => {
      table.running = false;
      if (rooms.get(room.code) === room) broadcast(room);
    });
}

async function runItoAiJob(room: Room, round: number, job: ItoAiJob): Promise<void> {
  if (job.kind === 'hint') {
    try {
      const { hints } = await generateHints(room.code, job.persona, room.topic, job.need, job.done, job.signal);
      room.applyAiHints(job.aiId, round, hints);
    } catch (e) {
      console.error('ito AI hint failed:', aiErrorText(e));
      room.failAiHints(job.aiId, round);
    }
    return;
  }
  // 人が書いた例え (ほかの参加者のもの) は公開情報なので渡す。ほかのAIの数字・理由は渡さない
  const nameById = new Map(room.players.map((p) => [p.id, p.name]));
  // 途中で退室した参加者の例えも残るので、名前が引けなければ空文字にする
  const publicHints = room.cards
    .filter((c) => c.ownerId !== job.aiId && c.hint)
    .map((c) => ({ name: nameById.get(c.ownerId) ?? '', hint: c.hint }));
  try {
    const reply = await generateReply(
      room.code,
      job.persona,
      job.cards,
      {
        topic: room.topic,
        hints: publicHints,
        history: job.history,
        question: job.question,
      },
      job.signal,
    );
    room.applyAiReply(job.aiId, round, job.qaId, reply, true);
  } catch (e) {
    console.error('ito AI reply failed:', aiErrorText(e));
    room.applyAiReply(job.aiId, round, job.qaId, AI_REPLY_FAILED, false);
  }
}

/** AIへ渡す履歴。嘘で反転する前の正直な回答を渡し、AIが自分の回答と矛盾しないようにする */
function aiHistory(round: DoorsRound): HistoryItem[] {
  return round.proposals.flatMap((p) =>
    p.kind === 'question' && p.status === 'answered' && p.honestReply ? [{ question: p.text, reply: p.honestReply }] : [],
  );
}

/** 表記の正規化で答えと一致すれば、AIに聞かずに正解にする */
async function judge(roomCode: string, model: DoorsAiModel, secret: SecretAnswer, guess: string): Promise<Judgement> {
  const key = normalizeText(guess);
  // 正規化で空になる (記号だけの) 解答・答えは完全一致にせず、AIの判定に回す
  if (key !== '' && key === normalizeText(secret.answer)) {
    return { verdict: 'correct', reason: '表記をそろえると答えと一致しました' };
  }
  return judgeGuess(roomCode, model, secret, guess);
}

function errorMessage(e: unknown): string {
  if (e instanceof GameError) return e.message;
  console.error(e);
  return 'サーバでエラーが起きました';
}

type Payload = Record<string, unknown>;

/** 1ソケットあたり1秒に EVENTS_PER_SECOND 回を超えたら true */
function isFlooding(socket: GameSocket): boolean {
  const now = Date.now();
  if (!socket.data.windowStart || now - socket.data.windowStart >= 1000) {
    socket.data.windowStart = now;
    socket.data.windowCount = 0;
  }
  socket.data.windowCount = (socket.data.windowCount ?? 0) + 1;
  return socket.data.windowCount > EVENTS_PER_SECOND;
}

/** 10の扉の提案・承認・取り消しを、1ソケットあたり DOORS_BURST_WINDOW_MS に DOORS_BURST_MAX 回までにする */
function isDoorsFlooding(socket: GameSocket): boolean {
  const now = Date.now();
  if (!socket.data.doorsWindowStart || now - socket.data.doorsWindowStart >= DOORS_BURST_WINDOW_MS) {
    socket.data.doorsWindowStart = now;
    socket.data.doorsWindowCount = 0;
  }
  socket.data.doorsWindowCount = (socket.data.doorsWindowCount ?? 0) + 1;
  return socket.data.doorsWindowCount > DOORS_BURST_MAX;
}

/** 入室済みソケットの操作を、例外を ack へ変換して実行する。ev は記録に残すイベント名 */
function withRoom(socket: GameSocket, ev: string, fn: (room: Room, playerId: string, payload: Payload) => void) {
  return (...args: unknown[]) => {
    const last = args[args.length - 1];
    const ack: Ack = typeof last === 'function' ? (last as Ack) : () => {};
    const first = args[0];
    const payload: Payload = first && typeof first === 'object' ? (first as Payload) : {};
    if (isFlooding(socket)) return ack({ ok: false, error: '操作が多すぎます。少し待ってください', retry: true });
    const { code, playerId } = socket.data;
    const room = code ? rooms.get(code) : undefined;
    if (!room || !playerId) return ack({ ok: false, error: 'ルームに入っていません' });
    room.lastActionAt = Date.now();
    const who = { pid: playerId, name: playerName(room, playerId), payload };
    let isLogged = false;
    try {
      fn(room, playerId, payload);
      // 操作の記録は配信より先に書く (配信で起きる ito:result などが操作の後に並ぶように)
      gameLog(ev, room.code, { ...who, ok: true });
      isLogged = true;
      broadcast(room);
      ack({ ok: true });
    } catch (e) {
      if (!isLogged) gameLog(ev, room.code, { ...who, ok: false, error: errorMessage(e) });
      ack({ ok: false, error: errorMessage(e) });
    }
  };
}

/** ソケットがいま入っているルームから抜ける (同じ席の別ソケットが残っていれば接続中のまま) */
function detach(socket: GameSocket): void {
  const { code, playerId } = socket.data;
  socket.data.code = undefined;
  socket.data.playerId = undefined;
  if (code) void socket.leave(code);
  const room = code ? rooms.get(code) : undefined;
  if (!room || !playerId || isPlayerOnline(room.code, playerId)) return;
  room.setConnected(playerId, false);
  gameLog('room:disconnect', room.code, { pid: playerId, name: playerName(room, playerId) });
  broadcast(room);
  if (playerId === room.hostId) {
    setTimeout(() => {
      if (rooms.get(room.code) === room && room.reassignHostIfAway()) broadcast(room);
    }, HOST_GRACE_MS + 1_000);
  }
  watchGm(room, playerId);
}

/** ラウンド中のGMが席を離れたら、猶予を過ぎても戻らないときにラウンドを中止する */
function watchGm(room: Room, playerId: string): void {
  if (!room.isRunningGm(playerId)) return;
  setTimeout(() => {
    if (rooms.get(room.code) === room && room.abortIfGmAway()) broadcast(room);
  }, GM_GRACE_MS + 1_000);
}

function enter(socket: GameSocket, room: Room, name: string, token: unknown, ack: Ack, isManual = false): void {
  try {
    // token で同じ席へ入り直すのは自動再接続でも起きるので、人の操作に数えない (放置したタブが瞬断のたびに延命しないように)。
    // 放置で切られた後に再接続ボタンで戻ったとき (isManual) は人の操作なので数える。数えないと次の掃除でまた切られる
    const isRejoin = typeof token === 'string' && room.players.some((p) => p.token === token);
    const player = room.join(name, typeof token === 'string' ? token : undefined);
    gameLog('room:join', room.code, { pid: player.id, name: player.name, isRejoin, isManual });
    if (!isRejoin || isManual) room.lastActionAt = Date.now();
    if (socket.data.code !== room.code || socket.data.playerId !== player.id) detach(socket);
    socket.data.code = room.code;
    socket.data.playerId = player.id;
    void socket.join(room.code);
    room.reassignHostIfAway();
    ack({ ok: true, code: room.code, token: player.token });
    broadcast(room);
    probeOtherSeatSockets(socket, room.code, player.id);
  } catch (e) {
    gameLog('room:join', room.code, { name, ok: false, error: errorMessage(e) });
    ack({ ok: false, error: errorMessage(e) });
  }
}

/**
 * 席を引き継いだ新しいソケット以外の、同じ席のソケットへ生存確認を送り、応答しないものの下位接続を閉じる。
 * 回線の切替などで切れたソケットがサーバに残ると、切断検知 (ping) まで接続元の枠を使い続けるため。
 * 応答したソケット (生きている別タブ) は閉じない。disconnect(true) は使わない: io server disconnect は
 * クライアントが自動再接続しないので、応答が遅れただけのタブが戻れなくなる。下位接続の切断なら再接続する
 */
function probeOtherSeatSockets(current: GameSocket, code: string, playerId: string): void {
  for (const other of roomSockets(code)) {
    if (other === current || other.data.code !== code || other.data.playerId !== playerId) continue;
    other.timeout(SEAT_PROBE_TIMEOUT_MS).emit('seat:probe', (err: Error | null) => {
      // discard=true: 未送信のパケット (この probe 自身) の送信完了を待たずに閉じる。
      // 待つと、ポーリング中の死んだ接続では drain が来ず、閉じずに枠が残る
      if (err) other.conn.close(true);
    });
  }
}

function isPlayerOnline(code: string, playerId: string): boolean {
  for (const s of roomSockets(code)) {
    if (s.data.code === code && s.data.playerId === playerId) return true;
  }
  return false;
}

io.on('connection', (socket: GameSocket) => {
  // 数える単位はソケットの接続元アドレス (handshake.address) で、X-Forwarded-For などクライアントが付けられるヘッダは見ない
  const limitKey = createKey(socket);
  const connections = connectionCounts.get(limitKey) ?? 0;
  if (connections >= MAX_CONNECTIONS_PER_KEY) {
    socket.disconnect(true);
    return;
  }
  connectionCounts.set(limitKey, connections + 1);
  socket.on('disconnect', () => {
    const left = (connectionCounts.get(limitKey) ?? 1) - 1;
    if (left > 0) connectionCounts.set(limitKey, left);
    else connectionCounts.delete(limitKey);
  });

  socket.on('create', (p: { name?: unknown }, ack: Ack) => {
    if (typeof ack !== 'function') return;
    if (isFlooding(socket)) return ack({ ok: false, error: '操作が多すぎます。少し待ってください', retry: true });
    const name = cleanText(p?.name, LIMITS.name);
    if (!name) return ack({ ok: false, error: 'ニックネームを入力してください' });
    const now = Date.now();
    const recent = (recentCreates.get(limitKey) ?? []).filter((at) => now - at < CREATE_WINDOW_MS);
    if (recent.length >= CREATE_MAX_PER_WINDOW) {
      return ack({
        ok: false,
        error: `ルームの作成は${CREATE_WINDOW_MS / 1000}秒に${CREATE_MAX_PER_WINDOW}回までです。少し待ってください`,
      });
    }
    if (countUnplayedRoomsBy(limitKey) >= MAX_UNPLAYED_ROOMS_PER_KEY) {
      return ack({
        ok: false,
        error: '始まっていないルームが多すぎます。作ったルームで遊び始めるか、使わないルームから全員が抜けて数分待ってください',
      });
    }
    if (rooms.size >= MAX_ROOMS) return ack({ ok: false, error: 'ルーム数が上限です。既存のルームに入ってください' });
    let code: string;
    try {
      code = newRoomCode(rooms);
    } catch (e) {
      return ack({ ok: false, error: errorMessage(e) });
    }
    recentCreates.set(limitKey, [...recent, now]);
    roomCreators.set(code, limitKey);
    const room = new Room(code);
    room.onTimeUp = () => broadcast(room);
    rooms.set(room.code, room);
    gameLog('room:create', room.code, { name });
    enter(socket, room, name, undefined, ack);
  });

  socket.on('join', (p: { code?: unknown; name?: unknown; token?: unknown; key?: unknown; manual?: unknown }, ack: Ack) => {
    if (typeof ack !== 'function') return;
    if (isFlooding(socket)) return ack({ ok: false, error: '操作が多すぎます。少し待ってください', retry: true });
    const code = cleanText(p?.code, 4).toUpperCase();
    const room = rooms.get(code);
    const now = Date.now();
    // 断っている間も、席の token を持つ再接続と、ルームの合言葉 (招待URLの k) が合う join は通す
    const isSeatHolder = room !== undefined && typeof p?.token === 'string' && room.players.some((pl) => pl.token === p.token);
    const hasKey = room !== undefined && isJoinKeyValid(room, p?.key);
    if (!isSeatHolder && !hasKey) {
      const blockedSec = joinBlockedSec(limitKey, now);
      if (blockedSec > 0) {
        gameLog('room:join', code || undefined, { ok: false, error: 'blocked', blockedSec });
        return ack({
          ok: false,
          error: `ルームコードの入力が多すぎます。${blockedSec}秒ほど待ってください`,
          retry: true,
          retryAfterSec: blockedSec,
        });
      }
    }
    if (!room) {
      recordJoinFailure(limitKey, code, now);
      gameLog('room:join', code || undefined, { ok: false, error: 'ルームが見つかりません' });
      return ack({ ok: false, error: 'ルームが見つかりません' });
    }
    enter(socket, room, cleanText(p?.name, LIMITS.name), p?.token, ack, p?.manual === true);
  });

  socket.on('leave', (_p: unknown, ack: Ack) => {
    const { code, playerId } = socket.data;
    const room = code ? rooms.get(code) : undefined;
    socket.data.code = undefined;
    socket.data.playerId = undefined;
    if (code) void socket.leave(code);
    // 同じ席の別タブが残っていれば席はそのまま
    if (room && playerId && !isPlayerOnline(room.code, playerId)) {
      gameLog('room:leave', room.code, { pid: playerId, name: playerName(room, playerId) });
      room.leave(playerId);
      watchGm(room, playerId);
      broadcast(room);
    }
    if (typeof ack === 'function') ack({ ok: true });
  });

  socket.on(
    'settings',
    withRoom(socket, 'settings', (room, pid, p) => room.setSettings(pid, p)),
  );
  socket.on(
    'topic:random',
    withRoom(socket, 'topic:random', (room, pid) => room.randomizeTopic(pid)),
  );
  socket.on(
    'topic:set',
    withRoom(socket, 'topic:set', (room, pid, p) => room.setTopic(pid, cleanText(p.topic, LIMITS.topic), 'custom')),
  );
  socket.on(
    'topic:suggest',
    withRoom(socket, 'topic:suggest', (room, pid, p) => room.suggestTopic(pid, cleanText(p.topic, LIMITS.topic))),
  );
  socket.on(
    'topic:suggest-withdraw',
    withRoom(socket, 'topic:suggest-withdraw', (room, pid, p) => room.withdrawSuggestion(pid, p.id)),
  );
  socket.on(
    'topic:dismiss',
    withRoom(socket, 'topic:dismiss', (room, pid, p) => room.dismissSuggestion(pid, p.id)),
  );
  socket.on(
    'topic:ai',
    withRoom(socket, 'topic:ai', (room, pid, p) => {
      if (pid !== room.hostId) throw new GameError('ホストだけが操作できます');
      if (room.phase !== 'lobby') throw new GameError('お題はロビーでだけ変更できます');
      if (room.aiBusy) throw new GameError('AIがお題を考え中です');
      const limited = acquireAiSlot('topic', room.code);
      if (limited) throw new GameError(limited);
      const { mode } = room;
      const label = mode === 'doors' ? 'テーマ' : 'お題';
      room.aiBusy = true;
      room.notice = `AIが${label}を考えています...`;
      generateTopics(sanitizeGenre(p.genre), mode, room.code)
        .then((topics) => {
          if (room.phase !== 'lobby' || room.mode !== mode) return;
          room.topicCandidates = topics;
          room.topic = topics[0]!;
          room.topicSource = 'ai';
          room.notice = '';
        })
        .catch((e: unknown) => {
          console.error('AI topic failed:', e instanceof Error ? e.message : e);
          if (room.phase !== 'lobby' || room.mode !== mode) return;
          room.topic = mode === 'doors' ? randomDoorsTheme(room.topic) : randomTopic(room.topic);
          room.topicSource = 'ai-fallback';
          room.topicCandidates = [];
          room.notice =
            e instanceof AiLimitError
              ? `AIが混み合っているので、内蔵リストから${label}を出しました`
              : `AI生成に失敗したので、内蔵リストから${label}を出しました`;
        })
        .finally(() => {
          room.aiBusy = false;
          broadcast(room);
        })
        .catch((e: unknown) => {
          console.error('AI topic chain failed:', e instanceof Error ? e.message : e);
        });
    }),
  );
  socket.on(
    'topic:pick',
    withRoom(socket, 'topic:pick', (room, pid, p) => room.pickCandidate(pid, p.index)),
  );
  socket.on(
    'start',
    withRoom(socket, 'start', (room, pid) => room.start(pid)),
  );
  socket.on(
    'hint',
    withRoom(socket, 'hint', (room, pid, p) => room.setHint(pid, p.cardId, cleanText(p.hint, LIMITS.hint))),
  );
  socket.on(
    'place',
    withRoom(socket, 'place', (room, pid, p) => room.place(pid, p.cardId, p.toIndex)),
  );
  socket.on(
    'unplace',
    withRoom(socket, 'unplace', (room, pid, p) => room.unplace(pid, p.cardId)),
  );
  socket.on(
    'move',
    withRoom(socket, 'move', (room, _pid, p) => room.move(p.cardId, p.toIndex)),
  );
  socket.on(
    'open',
    withRoom(socket, 'open', (room, pid) => room.open(pid, () => broadcast(room))),
  );
  socket.on(
    'lobby',
    withRoom(socket, 'lobby', (room, pid, p) => room.backToLobby(pid, p.abort)),
  );

  // ---- itoのAI参加者 ----
  socket.on(
    'ai:add',
    withRoom(socket, 'ai:add', (room, pid) => room.addAi(pid)),
  );
  socket.on(
    'ai:remove',
    withRoom(socket, 'ai:remove', (room, pid, p) => room.removeAi(pid, p.aiId)),
  );
  socket.on(
    'ai:ask',
    withRoom(socket, 'ai:ask', (room, pid, p) =>
      withAiRequestQuota(limitKey, () => room.askAi(pid, p.aiId, cleanText(p.question, LIMITS.aiQuestion))),
    ),
  );
  socket.on(
    'ai:regen',
    withRoom(socket, 'ai:regen', (room, pid, p) => withAiRequestQuota(limitKey, () => room.regenAiHints(pid, p.aiId))),
  );

  // ---- 10の扉 ----
  socket.on(
    'mode',
    withRoom(socket, 'mode', (room, pid, p) => room.setMode(pid, p.mode)),
  );
  socket.on(
    'doors:settings',
    withRoom(socket, 'doors:settings', (room, pid, p) => room.setDoorsSettings(pid, p)),
  );
  socket.on(
    'doors:reroll-gm',
    withRoom(socket, 'doors:reroll-gm', (room, pid) => room.rerollGm(pid)),
  );
  socket.on(
    'doors:answer',
    withRoom(socket, 'doors:answer', (room, pid, p) => room.doorsAction((d) => d.setAnswer(pid, cleanText(p.answer, LIMITS.doorsAnswer)))),
  );
  /** 提案・承認・取り消しは連打されやすいので、全体の上限に加えて専用の上限を掛ける */
  const burst = (ev: string, fn: (room: Room, pid: string, p: Payload) => void) =>
    withRoom(socket, ev, (room, pid, p) => {
      if (isDoorsFlooding(socket)) throw new GameError('操作が多すぎます。少し待ってください');
      fn(room, pid, p);
    });
  socket.on(
    'doors:propose',
    burst('doors:propose', (room, pid, p) =>
      room.doorsAction((d, seats) => d.propose(pid, seats, p.kind, cleanText(p.text, LIMITS.doorsProposal))),
    ),
  );
  socket.on(
    'doors:approve',
    burst('doors:approve', (room, pid, p) => room.doorsAction((d, seats) => d.approve(pid, seats, p.id))),
  );
  socket.on(
    'doors:cancel',
    burst('doors:cancel', (room, pid, p) => room.doorsAction((d, seats) => d.cancel(pid, seats, p.id))),
  );
  socket.on(
    'doors:reply',
    withRoom(socket, 'doors:reply', (room, pid, p) => room.doorsAction((d) => d.reply(pid, p.id, p.reply, p.lie))),
  );
  socket.on(
    'doors:correct',
    withRoom(socket, 'doors:correct', (room, pid, p) => room.doorsAction((d) => d.correct(pid, p.id, p.reply, p.lie))),
  );
  socket.on(
    'doors:reject',
    withRoom(socket, 'doors:reject', (room, pid, p) => room.doorsAction((d) => d.reject(pid, p.id))),
  );
  socket.on(
    'doors:extend',
    withRoom(socket, 'doors:extend', (room, pid, p) => room.doorsAction((d) => d.extend(pid === room.hostId || pid === d.gmId, p.delta))),
  );
  socket.on(
    'doors:extend-time',
    withRoom(socket, 'doors:extend-time', (room, pid) => room.doorsAction((d) => d.extendTime(pid === room.hostId || pid === d.gmId))),
  );
  socket.on(
    'doors:ai-retry',
    withRoom(socket, 'doors:ai-retry', (room, pid) => room.doorsAction((d) => d.retryAi(pid === room.hostId))),
  );
  socket.on(
    'doors:extend-request',
    withRoom(socket, 'doors:extend-request', (room, pid) => room.doorsAction((d, seats) => d.requestExtend(pid, seats))),
  );

  socket.on('disconnect', () => detach(socket));
});

setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) {
    const idleMs = playedRooms.has(code) ? ROOM_IDLE_MS : UNPLAYED_ROOM_IDLE_MS;
    if (!room.hasConnected() && now - room.lastActiveAt > idleMs) {
      gameLog('room:close', code, { reason: 'idle', round: roundSnapshot(room) ?? undefined });
      room.dispose();
      rooms.delete(code);
      playedRooms.delete(code);
      roomCreators.delete(code);
      releaseRoomAiSlots(code);
    } else if (room.hasConnected() && now - room.lastActionAt >= ROOM_ACTION_IDLE_MS) {
      closeIdleRoom(room);
    }
  }
  for (const [key, ats] of recentCreates) {
    const kept = ats.filter((at) => now - at < CREATE_WINDOW_MS);
    if (kept.length === 0) recentCreates.delete(key);
    else recentCreates.set(key, kept);
  }
  for (const [key, ats] of recentAiRequests) {
    const kept = ats.filter((at) => now - at < AI_REQUEST_WINDOW_MS);
    if (kept.length === 0) recentAiRequests.delete(key);
    else recentAiRequests.set(key, kept);
  }
  for (const [key, b] of joinBuckets) {
    refillJoinBucket(b, now);
    if (b.tokens >= JOIN_FAIL_BUCKET_MAX) joinBuckets.delete(key);
  }
}, SWEEP_INTERVAL_MS);

httpServer.listen(PORT, () => {
  console.log(`ito server listening on :${PORT}`);
});

/** 終了信号を受けたら全員へ告知し、少し待ってから接続を閉じて終える。ルームはメモリ上にしか無いので消える */
function shutdown(signal: NodeJS.Signals): void {
  if (shuttingDown) {
    // 開発時のCtrl+C2回は待たずに即終了する。SIGTERMの重複は従来どおり無視
    if (signal === 'SIGINT') process.exit(1);
    return;
  }
  shuttingDown = true;
  gameLog('server:shutdown', undefined, {
    signal,
    rooms: [...rooms.values()].flatMap((r) => {
      const round = roundSnapshot(r);
      return round ? [{ room: r.code, round }] : [];
    }),
  });
  console.log(`received ${signal}: notifying ${io.engine.clientsCount} clients and shutting down`);
  const notice: ShutdownNotice = { reason: 'restart' };
  io.emit('shutdown', notice);
  // 閉じる処理が終わらなくても、docker stopの猶予内に終える
  setTimeout(() => {
    // docker stopの通常の入れ替えで閉じ切れなくても異常終了扱いにしないため、終了コードは0
    console.log('shutdown timed out; exiting with code 0');
    process.exit(0);
  }, SHUTDOWN_FORCE_EXIT_MS).unref();
  setTimeout(() => {
    void io.close(() => {
      console.log('shutdown complete');
      process.exit(0);
    });
  }, SHUTDOWN_NOTICE_MS);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
