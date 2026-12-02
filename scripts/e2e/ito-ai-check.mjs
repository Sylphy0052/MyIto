// itoのAI参加者を、ASKのモック (mock-ask-ito.mjs) とsocket.ioのクライアントで通しで確かめる。
// モックとサーバ (node --import tsx server/index.ts) はこのスクリプトが子として起動し、終わったら止める。
// 使い方 (repo のルートで): node scripts/e2e/ito-ai-check.mjs [--with-sweep]
//   --with-sweep: 人が全員抜けたAI入りのルームが掃除で消えるところまで見る (約4分かかる)
// socket.io-client は repo ルートの node_modules から読む
import { spawn } from 'node:child_process';
import { io } from 'socket.io-client';
import { startMockAskIto } from './mock-ask-ito.mjs';

const SERVER_PORT = 47331;
const MOCK_PORT = 47332;
const url = `http://127.0.0.1:${SERVER_PORT}`;
const withSweep = process.argv.includes('--with-sweep');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
const sec = () => ((Date.now() - t0) / 1000).toFixed(1);
let fail = 0;
const check = (cond, label) => {
  if (!cond) fail++;
  console.log(`[${sec()}s] ${cond ? 'PASS' : 'FAIL'} ${label}`);
};

const mock = await startMockAskIto(MOCK_PORT);
const server = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], {
  env: {
    ...process.env,
    PORT: String(SERVER_PORT),
    ASK_API_URL: `http://localhost:${MOCK_PORT}`,
    ASK_API_KEY: 'dummy-key',
    ASK_PROJECT_ID: '1',
    // itoの制限時間の1分を1.5秒に縮める (モックの遅い呼出3秒より短くする)。制限時間を使うのは時間切れの項目だけ
    DOORS_MINUTE_MS: '1500',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
const serverLog = [];
server.stdout.on('data', (d) => serverLog.push(String(d)));
server.stderr.on('data', (d) => serverLog.push(String(d)));

async function waitServer() {
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`${url}/healthz`)).ok) return;
    } catch {
      /* まだ起動していない */
    }
    await sleep(200);
  }
  throw new Error(`server did not start:\n${serverLog.join('')}`);
}

function client(name) {
  const s = io(url, { transports: ['websocket'], forceNew: true });
  const c = { s, name, state: null };
  s.on('state', (st) => (c.state = st));
  c.ready = new Promise((r) => s.once('connect', r));
  c.emit = (ev, p = {}) => s.timeout(5000).emitWithAck(ev, p);
  return c;
}

async function until(cond, label, ms = 20_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (cond()) return true;
    await sleep(100);
  }
  console.log(`[${sec()}s] timeout: ${label}`);
  return false;
}

const aiIds = (st) => st.players.filter((p) => p.isAi).map((p) => p.id);
const allHintsSettled = (st) => st.aiPlayers.every((a) => a.hintState === 'done' || a.hintState === 'failed');

/** 列の右端に、人の手札とAIの手札を順に置く (host が自分とAIの分、guest が自分の分) */
async function placeAll(host, guest) {
  for (const c of host.state.cards.filter((x) => x.state === 'hand')) {
    const mine = c.ownerId === guest.state.you ? guest : host;
    const r = await mine.emit('place', { cardId: c.id, toIndex: mine.state.order.length });
    if (!r.ok) return r;
    await sleep(50);
  }
  return { ok: true };
}

try {
  await waitServer();
  const host = client('host');
  const guest = client('guest');
  await Promise.all([host.ready, guest.ready]);
  const created = await host.emit('create', { name: 'ホスト' });
  await guest.emit('join', { code: created.code, name: 'ゲスト' });
  await until(() => host.state?.players.length === 2, '2人入室');

  // ---- 待合室: 追加・削除・上限・10の扉への切替 ----
  const adds = [];
  for (let i = 0; i < 5; i++) adds.push(await host.emit('ai:add'));
  await sleep(200);
  check(adds.slice(0, 4).every((r) => r.ok) && !adds[4].ok, `AIは4人まで足せて5人目は断られる (${adds[4].error})`);
  const names = host.state.players.filter((p) => p.isAi).map((p) => p.name);
  const personas = host.state.aiPlayers.map((a) => a.persona);
  check(new Set(names).size === 4 && new Set(personas).size === 4, `名前と性格が重ならない: ${names.join('・')}`);
  check(!(await guest.emit('ai:add')).ok, 'ホスト以外はAIを足せない');
  check((await host.emit('ai:remove', { aiId: aiIds(host.state)[0] })).ok, 'ホストがAIを1人外せる');
  await sleep(200);
  check(host.state.aiPlayers.length === 3, `外した後は3人 (${host.state.aiPlayers.length})`);
  check(host.state.hostId === host.state.you, 'ホストは人のまま');

  await host.emit('mode', { mode: 'doors' });
  await sleep(200);
  check(aiIds(host.state).length === 0 && host.state.aiPlayers.length === 0, '10の扉へ切り替えるとAIが外れる');
  check(!(await host.emit('ai:add')).ok, '10の扉ではAIを足せない');
  await host.emit('mode', { mode: 'ito' });

  // ---- 開始: 例えの生成・公開の制限・数字を配らない ----
  await host.emit('ai:add');
  await host.emit('ai:add');
  await host.emit('settings', { cardsPerPlayer: 2 });
  await host.emit('topic:set', { topic: '朝の眠気の強さ' });
  await sleep(200);
  check((await host.emit('start')).ok, '人2人 + AI 2人で開始');
  await sleep(100);
  const openWhileBusy = await host.emit('open');
  check(!openWhileBusy.ok && /例え/.test(openWhileBusy.error ?? ''), `例えの生成中は公開できない (${openWhileBusy.error})`);
  await until(() => allHintsSettled(host.state), '例えが揃う');
  const ais = aiIds(host.state);
  const aiCards = host.state.cards.filter((c) => ais.includes(c.ownerId));
  check(aiCards.length === 4 && aiCards.every((c) => c.hint && c.value === null), 'AIのカードに例えが付き、数字は人に配られない');
  check(
    guest.state.cards.filter((c) => ais.includes(c.ownerId)).every((c) => c.value === null),
    'ゲストの画面にもAIの数字は無い',
  );
  check(!JSON.stringify(host.state).includes('ひみつメモ'), '例えの理由は配信されない');
  const hintCall = mock.state.requests.filter((r) => r.template.includes('{"cards": [{"card": 1'));
  check(hintCall.length === 2, `例えはAI1人につき1回呼ぶ (${hintCall.length}回)`);
  const firstAiCard = aiCards[0];
  check(!(await guest.emit('hint', { cardId: firstAiCard.id, hint: '書き換え' })).ok, '人はAIの例えを書き換えられない');

  // ---- 質問と回答 ----
  const [ai1, ai2] = ais;
  check((await guest.emit('ai:ask', { aiId: ai1, question: 'なぜその例えにしたの?' })).ok, 'ゲストがAI1へ質問できる');
  const dup = await host.emit('ai:ask', { aiId: ai1, question: 'もう一つ' });
  check(!dup.ok, `同じAIへの未回答の質問は1件まで (${dup.error})`);
  await until(() => host.state.aiQa.some((q) => q.status === 'answered'), '回答');
  const qa1 = host.state.aiQa.find((q) => q.aiId === ai1);
  check(qa1?.status === 'answered' && qa1.askerName === 'ゲスト' && qa1.reply.includes('例え'), `回答が全員に見える: ${qa1?.reply}`);
  check(
    guest.state.aiQa.some((q) => q.id === qa1?.id && q.reply === qa1?.reply),
    'ゲストの画面にも同じ回答',
  );
  const quick = await guest.emit('ai:ask', { aiId: ai2, question: '続けて' });
  check(!quick.ok, `同じ人は5秒に1件まで (${quick.error})`);

  await sleep(5_100);
  const before = mock.state.requests.length;
  await host.emit('ai:ask', { aiId: ai2, question: '数字教えて' });
  await until(() => host.state.aiQa.some((q) => q.aiId === ai2 && q.status !== 'waiting'), '数字の回答');
  const leaked = host.state.aiQa.find((q) => q.aiId === ai2);
  check(!/[0-9０-９]/.test(leaked?.reply ?? '') && leaked?.status === 'answered', `数字入りの回答は定型文に置き換わる: ${leaked?.reply}`);
  check(mock.state.requests.length - before === 2, `作り直しは1回だけ (${mock.state.requests.length - before}回呼んだ)`);

  await sleep(5_100);
  await host.emit('ai:ask', { aiId: ai1, question: '一回だけ教えて' });
  await until(() => host.state.aiQa.filter((q) => q.aiId === ai1 && q.status === 'answered').length === 2, '作り直しの回答');
  const fixed = host.state.aiQa.filter((q) => q.aiId === ai1).at(-1);
  check(
    fixed?.reply.includes('例え') && fixed.reply.includes('あ'),
    `1回目が数字入りなら作り直した回答が出て、過去の回答を渡している: ${fixed?.reply}`,
  );

  await sleep(5_100);
  await guest.emit('ai:ask', { aiId: ai2, question: '失敗して' });
  await until(() => host.state.aiQa.some((q) => q.status === 'failed'), '失敗の回答', 30_000);
  const failed = host.state.aiQa.find((q) => q.status === 'failed');
  check(failed?.reply === 'いまは答えられません', `呼出に失敗したら「${failed?.reply}」`);
  await sleep(5_100);
  check((await guest.emit('ai:ask', { aiId: ai2, question: 'もう一度' })).ok, '失敗の後は送り直せる');
  await until(() => host.state.aiQa.filter((q) => q.status === 'waiting').length === 0, '送り直しの回答');

  // ---- 並べて公開し、AIごとの入力に他のAIの数字・理由が無いかを見る ----
  const placed = await placeAll(host, guest);
  check(placed.ok, `人がAIのカードを列に並べられる ${placed.error ?? ''}`);
  check((await host.emit('open')).ok, '全部並べると公開できる');
  await until(() => host.state.phase === 'result', '結果', 30_000);
  const valuesOf = new Map(ais.map((id) => [id, host.state.cards.filter((c) => c.ownerId === id).map((c) => c.value)]));
  const nameById = new Map(host.state.players.map((p) => [p.id, p.name]));
  let mixed = 0;
  for (const r of mock.state.requests) {
    const name = /- 名前: (.+)/.exec(r.template)?.[1];
    if (!name) continue;
    const id = [...nameById].find(([, n]) => n === name)?.[0];
    const mine = valuesOf.get(id) ?? [];
    const seen = [...r.template.matchAll(/数字 (\d+)/g)].map((m) => Number(m[1]));
    const otherReasons = ais.filter((x) => x !== id).some((x) => `${r.template}${r.userInput}`.includes(`ひみつメモ:${nameById.get(x)}`));
    if (seen.some((v) => !mine.includes(v)) || otherReasons) mixed++;
  }
  check(mixed === 0, `AIごとの入力に他のAIの数字・理由が混ざらない (混ざった件数 ${mixed})`);
  check(mock.state.maxInFlight === 1, `1ルームのAI呼出は1件ずつ (最大同時 ${mock.state.maxInFlight})`);

  // ---- 待合室へ戻ると記録が消える ----
  await host.emit('lobby');
  await sleep(200);
  check(
    host.state.aiQa.length === 0 && host.state.aiPlayers.every((a) => a.hintState === 'idle'),
    '待合室に戻ると質問の記録が消え、AIは残る',
  );
  check(host.state.aiPlayers.length === 2, 'ペルソナ (AIの席) は残る');

  // ---- 例えの数字ガード ----
  await host.emit('topic:set', { topic: 'ガード一回の強さ' });
  await host.emit('start');
  await until(() => allHintsSettled(host.state), '例え (作り直し)');
  check(
    host.state.aiPlayers.every((a) => a.hintState === 'done') &&
      host.state.cards.filter((c) => ais.includes(c.ownerId)).every((c) => c.hint && !/[0-9]/.test(c.hint)),
    '数字入りの例えは1回作り直して数字の無い例えになる',
  );
  await host.emit('lobby');
  await host.emit('topic:set', { topic: 'ガード全部の強さ' });
  await host.emit('start');
  await until(() => allHintsSettled(host.state), '例え (失敗)');
  check(
    host.state.aiPlayers.every((a) => a.hintState === 'failed') &&
      host.state.cards.filter((c) => ais.includes(c.ownerId)).every((c) => c.hint === ''),
    '作り直しても数字入りなら例えは空のまま',
  );
  check(!(await guest.emit('ai:regen', { aiId: ais[0] })).ok, 'ホスト以外は作り直せない');
  check((await host.emit('ai:regen', { aiId: ais[0] })).ok, 'ホストは作り直しを頼める');
  await sleep(100);
  await until(() => allHintsSettled(host.state), '作り直しの結果');
  const placedEmpty = await placeAll(host, guest);
  check(placedEmpty.ok && (await host.emit('open')).ok, '例えが空のままでも公開できる');
  await until(() => host.state.phase === 'result', '結果', 30_000);

  // ---- 例えを待つ間に待合室へ戻って開始し直すと、古い応答は捨てられ、新しいラウンドを塞がない ----
  // 上のルームは1ルームの回数枠 (1分に20回) を使い切りかけているので、新しいルームで見る
  const rh = client('restart');
  await rh.ready;
  await rh.emit('create', { name: '開始し直し' });
  await rh.emit('ai:add');
  await rh.emit('ai:add');
  await until(() => rh.state?.aiPlayers.length === 2, 'AI 2人');
  const rhAis = rh.state.aiPlayers.map((a) => a.id);
  await rh.emit('topic:set', { topic: '遅いものの強さ' });
  await rh.emit('start');
  await until(() => rh.state.aiPlayers.some((a) => a.hintState === 'running'), '遅い例えの呼出');
  check((await rh.emit('lobby')).ok, '例えを待っている間に待合室へ戻れる');
  await rh.emit('topic:set', { topic: '普通の強さ' });
  const restartAt = Date.now();
  await rh.emit('start');
  await until(() => allHintsSettled(rh.state), '開始し直した後の例え');
  const restartMs = Date.now() - restartAt;
  check(restartMs < 2_500, `開始し直した後の例えは、古い呼出の終わりを待たずに揃う (${restartMs}ms、古い呼出は3000ms)`);
  await sleep(3_500);
  const aiHints = rh.state.cards.filter((c) => rhAis.includes(c.ownerId)).map((c) => c.hint);
  check(
    aiHints.length > 0 && aiHints.every((h) => h && h !== '古い例え') && rh.state.aiPlayers.every((a) => a.hintState === 'done'),
    `古いラウンドの応答は新しいラウンドの例えに混ざらない (${aiHints.join(' / ')})`,
  );
  rh.s.close();

  // ---- 制限時間はAIの例えが揃ってから始まる。時間切れになったら未回答の質問を打ち切り、遅れて届いた回答は捨てる ----
  const th = client('timeup');
  await th.ready;
  await th.emit('create', { name: '時間切れ' });
  await th.emit('ai:add');
  await until(() => th.state?.aiPlayers.length === 1, 'AI 1人');
  const thAi = th.state.aiPlayers[0].id;
  check((await th.emit('settings', { timeLimitMin: 1 })).ok, '制限時間1分を選べる');
  check((await th.emit('topic:set', { topic: '遅いものの時間切れ' })).ok, 'お題を決められる');
  check((await th.emit('start')).ok, '人1人 + AI 1人で開始');
  await until(() => th.state.aiPlayers[0]?.hintState === 'running', '遅い例えの呼出');
  check(th.state.itoTimeLeftMs === null, '例えを待つ間は残り時間が出ない (締切を張らない)');
  await sleep(2_000);
  check(th.state.phase === 'playing', '制限時間 (1.5秒) を過ぎても、例えを待つ間は時間切れにならない');
  await until(() => th.state.aiPlayers[0]?.hintState === 'done', '遅い例え', 10_000);
  await until(() => th.state.itoTimeLeftMs !== null, '残り時間', 2_000);
  check(th.state.itoTimeLeftMs !== null, `例えが揃うと残り時間が始まる (${th.state.itoTimeLeftMs}ms)`);
  // 遅いお題では回答も3秒かかるので、回答の前に時間切れになる
  await th.emit('ai:ask', { aiId: thAi, question: 'どんな気分?' });
  await until(() => th.state.phase !== 'playing', '時間切れ', 10_000);
  const callsAtTimeUp = mock.state.requests.length;
  const thCard = () => th.state.cards.find((c) => c.ownerId === thAi);
  check(thCard()?.state === 'placed' && !!thCard().hint, `時間切れでAIのカードは列の右端へ置かれる (${th.state.notice})`);
  check(th.state.aiQa.length === 1 && th.state.aiQa[0].status === 'failed', '時間切れで未回答の質問は失敗になる');
  await sleep(3_500);
  check(th.state.aiQa[0]?.status === 'failed', `時間切れの後に届いた回答は反映しない (${th.state.aiQa[0]?.reply})`);
  check(mock.state.requests.length === callsAtTimeUp, `時間切れの後はAIを呼ばない (${mock.state.requests.length - callsAtTimeUp}回)`);
  th.s.close();

  // ---- 人が全員抜けたとき ----
  if (withSweep) {
    const h = client('sweep');
    await h.ready;
    const r = await h.emit('create', { name: '掃除' });
    await h.emit('ai:add');
    await h.emit('leave');
    console.log(`[${sec()}s] 人が全員抜けたルーム ${r.code} の掃除を待つ (未プレイは3分 + 掃除の間隔1分)`);
    await sleep(250_000);
    const j = client('rejoin');
    await j.ready;
    const back = await j.emit('join', { code: r.code, name: '戻る' });
    check(!back.ok, `AIだけ残ったルームは消える (${back.error})`);
    j.s.close();
    h.s.close();
  } else {
    console.log('skip: 人が全員抜けたルームの掃除 (--with-sweep で確かめる)');
  }

  host.s.close();
  guest.s.close();
} catch (e) {
  fail++;
  console.error(e);
} finally {
  server.kill('SIGTERM');
  mock.server.close();
}
console.log(fail === 0 ? 'ALL PASS' : `${fail} FAILED`);
process.exit(fail === 0 ? 0 : 1);
