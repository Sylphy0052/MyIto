import { findMisses } from '../shared/itoOrder';
import type { Phase } from '../shared/types';
import { AI_GM_ID, type DoorsRound } from './doors';
import type { Room } from './game';
import { gameLog, isGameLogEnabled, warnGameLog } from './gameLog';

/**
 * 節目 (ito・10の扉の開始と終わり、ホスト交代) の記録。
 * broadcast は状態が変わる道の合流点なので、部屋ごとに前回の phase と hostId を覚えておき、変わったときに書く。
 * 人の操作・タイマー・AIのどれで変わっても1か所で拾える
 */

interface Track {
  phase: Phase;
  hostId: string;
  /** 記録済みの10の扉のラウンド。ラウンドが替わったら記録済みの印を戻す */
  doorsRound: DoorsRound | null;
  isDoorsBegun: boolean;
  /** 退室した人の名前も引けるよう、見かけた名前を残す */
  names: Map<string, string>;
  /** 並べている間の最後の状態。中止でカードが消える前の中身を残す */
  ito: ItoSnapshot | null;
}

interface ItoSnapshot {
  round: number;
  topic: string;
  cards: { id: string; value: number; hint: string; ownerId: string; owner: string; state: string }[];
  order: string[];
}

const tracks = new WeakMap<Room, Track>();

const ITO_PHASES: readonly Phase[] = ['playing', 'revealing'];

function trackOf(room: Room): Track {
  let t = tracks.get(room);
  if (!t) {
    t = { phase: room.phase, hostId: room.hostId, doorsRound: null, isDoorsBegun: false, names: new Map(), ito: null };
    tracks.set(room, t);
  }
  for (const p of room.players) t.names.set(p.id, p.name);
  return t;
}

/** 記録用の名前。AI GM は 'AI'、見つからなければ ID のまま */
export function playerName(room: Room, id: string): string {
  if (id === AI_GM_ID) return 'AI';
  return trackOf(room).names.get(id) ?? id;
}

function itoSnapshot(room: Room, t: Track): ItoSnapshot {
  return {
    round: room.round,
    topic: room.topic,
    cards: room.cards.map((c) => ({
      id: c.id,
      value: c.value,
      hint: c.hint,
      ownerId: c.ownerId,
      owner: t.names.get(c.ownerId) ?? c.ownerId,
      state: c.state,
    })),
    order: [...room.order],
  };
}

/** 並べた順に、ずれたカードと成否を出す。置かれなかったカードは unplaced へ */
function itoOutcome(snap: ItoSnapshot) {
  const byId = new Map(snap.cards.map((c) => [c.id, c]));
  const row = snap.order.flatMap((id) => {
    const c = byId.get(id);
    return c ? [c] : [];
  });
  const misses = findMisses(row.map((c) => ({ id: c.id, value: c.value })));
  return {
    round: snap.round,
    topic: snap.topic,
    order: row.map((c) => ({ value: c.value, hint: c.hint, owner: c.owner })),
    unplaced: snap.cards.filter((c) => !snap.order.includes(c.id)).map((c) => ({ value: c.value, hint: c.hint, owner: c.owner })),
    isPerfect: row.length > 0 && misses.length === 0,
    // order の添字。card が ずれたカード、partners が逆になった相手
    misses,
  };
}

function doorsSnapshot(room: Room, round: DoorsRound, t: Track) {
  const nameOf = (id: string) => (id === AI_GM_ID ? 'AI' : (t.names.get(id) ?? id));
  return {
    phase: round.phase,
    gm: round.gmId,
    gmName: nameOf(round.gmId),
    isAiGm: round.isAiGm,
    answer: round.answer,
    limit: round.limit,
    baseLimit: round.baseLimit,
    used: round.used,
    maxLies: round.maxLies,
    liesUsed: round.liesUsed,
    outcome: round.outcome,
    loseReason: round.loseReason,
    abortReason: round.abortReason,
    proposals: round.proposals.map((p) => ({
      seq: p.seq,
      author: p.authorName,
      kind: p.kind,
      isFinal: p.isFinal,
      text: p.text,
      status: p.status,
      reply: p.reply,
      lie: p.lie,
      correctedFrom: p.correctedFrom,
      honestReply: p.honestReply,
      reason: p.reason,
    })),
    topic: room.topic,
  };
}

/** 進行中のラウンドの中身 (部屋の破棄とサーバ終了で添える)。ラウンドが無ければ null */
export function roundSnapshot(room: Room): Record<string, unknown> | null {
  if (!isGameLogEnabled()) return null;
  // 記録のために部屋の破棄や終了の手順を止めない
  try {
    const t = trackOf(room);
    if (ITO_PHASES.includes(room.phase)) return { mode: 'ito', phase: room.phase, ...itoOutcome(itoSnapshot(room, t)) };
    const round = room.doors;
    if (round?.isRunning) return { mode: 'doors', ...doorsSnapshot(room, round, t) };
  } catch (e) {
    warnGameLog('ラウンドの中身を取れませんでした', e);
  }
  return null;
}

/** broadcast の中から呼ぶ。phase と hostId の変化を見て、節目を書く */
export function logRoomChange(room: Room): void {
  if (!isGameLogEnabled()) return;
  // 記録のために状態の配信を止めない。投げたら警告だけ出して続ける
  try {
    logRoomChangeUnsafe(room);
  } catch (e) {
    warnGameLog('節目を記録できませんでした', e);
  }
}

function logRoomChangeUnsafe(room: Room): void {
  const t = trackOf(room);
  const prev = t.phase;
  const cur = room.phase;

  if (room.hostId !== t.hostId) {
    gameLog('room:host', room.code, {
      from: t.hostId,
      fromName: t.names.get(t.hostId) ?? t.hostId,
      host: room.hostId,
      hostName: t.names.get(room.hostId) ?? room.hostId,
    });
    t.hostId = room.hostId;
  }

  if (room.doors !== t.doorsRound) {
    t.doorsRound = room.doors;
    t.isDoorsBegun = false;
  }

  // 途中で投げても phase は進め、同じ節目を broadcast のたびに書き直さない
  try {
    logIto(room, t, prev, cur);
    logDoors(room, t, prev, cur);

    if (room.mode === 'ito' && ITO_PHASES.includes(cur)) {
      // 取れなかったときに前の中身で結果を書かないよう、先に空にする
      t.ito = null;
      t.ito = itoSnapshot(room, t);
    }
  } finally {
    t.phase = cur;
  }
}

function logIto(room: Room, t: Track, prev: Phase, cur: Phase): void {
  if (cur === 'playing' && prev !== 'playing') {
    const snap = itoSnapshot(room, t);
    gameLog('ito:start', room.code, {
      round: room.round,
      topic: room.topic,
      topicSource: room.topicSource,
      cardsPerPlayer: room.cardsPerPlayer,
      timeLimitMin: room.itoTimeLimitMin,
      players: room.players.map((p) => ({ name: p.name, isAi: p.isAi })),
      cards: snap.cards.map((c) => ({ value: c.value, owner: c.owner })),
    });
    return;
  }
  const wasRunning = ITO_PHASES.includes(prev);
  if (wasRunning && cur === 'result') {
    gameLog('ito:result', room.code, {
      ending: room.itoEndedBy === 'timeup' ? 'timeup' : 'opened',
      ...itoOutcome(itoSnapshot(room, t)),
    });
  } else if (wasRunning && cur === 'lobby') {
    // 中止ではカードがもう消えているので、最後に見た並べている途中の状態を使う
    gameLog('ito:result', room.code, { ending: 'aborted', ...(t.ito ? itoOutcome(t.ito) : {}) });
  }
}

function logDoors(room: Room, t: Track, prev: Phase, cur: Phase): void {
  const round = room.doors;
  if (!round) return;
  if (cur === 'doors-asking' && !t.isDoorsBegun) {
    t.isDoorsBegun = true;
    const s = room.doorsSettings;
    gameLog('doors:begin', room.code, {
      topic: room.topic,
      gm: round.gmId,
      gmName: playerName(room, round.gmId),
      isAiGm: round.isAiGm,
      answer: round.answer,
      limit: round.limit,
      maxLies: round.maxLies,
      timeLimitMin: s.timeLimitMin,
      turnLimitSec: s.turnLimitSec,
      aiModel: round.isAiGm ? s.aiModel : undefined,
      players: room.players.map((p) => ({ name: p.name, isAi: p.isAi })),
    });
  }
  if (cur === 'doors-result' && prev !== 'doors-result') {
    gameLog('doors:end', room.code, doorsSnapshot(room, round, t));
  } else if (cur === 'lobby' && prev === 'doors-setup') {
    // AI GM が答えを決められずロビーへ戻った
    gameLog('doors:end', room.code, {
      ...doorsSnapshot(room, round, t),
      outcome: 'aborted',
      abortReason: 'setup-failed',
    });
  }
}
