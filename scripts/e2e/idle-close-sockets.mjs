// ROOM_ACTION_IDLE_MS=60000 のサーバで、放置した部屋だけが切られるかを見る。引数: <url>
// A: 3人が入ったまま何もしない。40秒時点で1人がtokenで入り直す (延命しないこと)
// C: 1人が何もしない (A と同じ掃除で切られる)
// B: 2人。ホストが20秒ごとに操作を続ける (切られないこと)
// 切断の45秒後に A は manual (再接続ボタン相当) で、C は token だけで入り直す。
// その次の掃除で C だけが再び切られ、A は残ること
// socket.io-client は repo ルートの node_modules から読む
import { io } from 'socket.io-client';

const url = process.argv[2];
if (!url) {
  console.error('usage: node idle-close-sockets.mjs <URL>');
  process.exit(2);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
const sec = () => ((Date.now() - t0) / 1000).toFixed(1);
let fail = 0;
const check = (cond, label) => {
  if (!cond) fail++;
  console.log(`[${sec()}s] ${cond ? 'PASS' : 'FAIL'} ${label}`);
};
const client = (name) => {
  const s = io(url, { transports: ['websocket'], forceNew: true });
  const c = { s, name, notices: 0, reasons: [], reconnects: 0, state: null, states: 0 };
  s.on('idle-close', () => c.notices++);
  s.on('disconnect', (reason) => c.reasons.push({ reason, at: Date.now() }));
  s.io.on('reconnect_attempt', () => c.reconnects++);
  s.on('state', (st) => {
    c.state = st;
    c.states++;
  });
  c.ready = new Promise((r) => s.once('connect', r));
  c.emit = (ev, p = {}) => s.timeout(5000).emitWithAck(ev, p);
  return c;
};

const [a1, a2, a3, b1, b2, c1] = ['a1', 'a2', 'a3', 'b1', 'b2', 'c1'].map(client);
await Promise.all([a1, a2, a3, b1, b2, c1].map((c) => c.ready));
const ra = await a1.emit('create', { name: 'a1' });
const rb = await b1.emit('create', { name: 'b1' });
const rc = await c1.emit('create', { name: 'c1' });
const a3join = await a3.emit('join', { code: ra.code, name: 'a3' });
await a2.emit('join', { code: ra.code, name: 'a2' });
await b2.emit('join', { code: rb.code, name: 'b2' });
const lastActionA = Date.now();
check(ra.ok && rb.ok && rc.ok && a3join.ok, `3部屋を作成 A=${ra.code} B=${rb.code} C=${rc.code}`);

const keepAlive = setInterval(() => void b1.emit('settings', { cardsPerPlayer: 1 + (Date.now() % 2) }), 20_000);

await sleep(40_000);
a3.s.disconnect();
const a3b = client('a3b');
await a3b.ready;
check((await a3b.emit('join', { code: ra.code, name: 'a3', token: a3join.token })).ok, '40秒時点で a3 がtokenで入り直した');

const aMembers = [a1, a2, a3b];
let end = Date.now() + 130_000;
while (Date.now() < end && ![...aMembers, c1].every((c) => c.reasons.length)) await sleep(500);
const closedAt = Date.now();
for (const c of [...aMembers, c1]) {
  const r = c.reasons[0];
  const after = r ? (r.at - lastActionA) / 1000 : NaN;
  check(
    c.notices === 1 && r?.reason === 'io server disconnect' && after >= 60,
    `${c.name}: 告知1回 → ${r?.reason} 最後の操作から${after.toFixed(1)}秒`,
  );
}
await sleep(5000);
check(
  [...aMembers, c1].every((c) => c.reconnects === 0 && !c.s.connected),
  'A,C: 切断後5秒、自動再接続していない',
);
check(b1.s.connected && b2.s.connected && b1.notices === 0, 'B: 操作を続けた部屋は切られていない');

// 切断の45秒後に入り直す
await sleep(45_000 - (Date.now() - closedAt));
const seat = a1.state.you;
for (const c of [a1, c1]) {
  c.s.connect();
  await new Promise((r) => c.s.once('connect', r));
}
const backA = await a1.emit('join', { code: ra.code, name: 'a1', token: ra.token, manual: true });
const backC = await c1.emit('join', { code: rc.code, name: 'c1', token: rc.token });
await sleep(300);
check(backA.ok && a1.state.you === seat, 'a1: 再接続ボタン相当 (manual) で同じ席に戻った');
check(backC.ok, 'c1: tokenだけで入り直した');

// 次の掃除 (切断から約60秒) で C だけが切られる
end = closedAt + 80_000;
while (Date.now() < end && c1.reasons.length < 2) await sleep(500);
await sleep(2000);
check(
  c1.reasons.length === 2 && c1.notices === 2,
  `C: tokenだけの入り直しは延命せず、再び切られた (切断の${((c1.reasons[1]?.at - closedAt) / 1000).toFixed(1)}秒後)`,
);
// 部屋が残っていることは、切られていないソケットへ同じ席の state が届き続けていることで見る
const before = a1.states;
await a1.emit('settings', { cardsPerPlayer: 2 });
await sleep(300);
check(
  a1.s.connected && a1.notices === 1 && a1.states > before && a1.state?.you === seat,
  'A: manualで入り直した部屋は、同じ掃除で切られず、同じ席で操作が届く',
);

clearInterval(keepAlive);
for (const c of [a1, a2, a3b, b1, b2, c1]) c.s.disconnect();
console.log(fail ? `FAIL ${fail}` : 'ALL PASS');
process.exit(fail ? 1 : 0);
