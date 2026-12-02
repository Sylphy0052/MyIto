// 18人・3部屋の通し確認 (socket.io-clientだけ。ブラウザは使わない)。公開用イメージの中でも流せる
// 流れ: 18接続 → 同時create3件 → 各部屋6人 → ito (1/2/3枚) → 1人がtokenで復帰 → 10の扉 (質問5回+解答1回) → 接続上限 (50本目まで通り51本目は断られる)
// 使い方: node multiroom18.mjs <base URL>   (例: docker run --rm --network host -v <絶対パス>/multiroom18.mjs:/app/multiroom18.mjs:ro <イメージ> node multiroom18.mjs http://localhost:<ポート>)
// 注意: 本番に流すと「通し確認P1〜P18」のルーム3つがゲームログに残る。接続上限の確認があるので、ほかの接続が無いときに流す
import { io } from 'socket.io-client';

const base = process.argv[2] ?? 'http://localhost:47214';
// localhost以外 (別のサーバ) へ向けるときは、誤爆を避けるため E2E_ALLOW_REMOTE=1 を必須にする
if (!['localhost', '127.0.0.1', '[::1]'].includes(new URL(base).hostname) && process.env.E2E_ALLOW_REMOTE !== '1') {
  console.error(`localhost以外 (${base}) へは E2E_ALLOW_REMOTE=1 を付けたときだけ流す`);
  process.exit(2);
}
console.log(`宛先: ${base}`);
// 後始末のために、途中で作った接続も全部ここへ入れる
const spare = [];
const T0 = Date.now();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (m) => console.log(`[${((Date.now() - T0) / 1000).toFixed(1).padStart(5)}s] ${m}`);
const results = [];
const check = (name, ok, detail = '') => {
  results.push(ok);
  log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`);
};

function client(label) {
  const s = io(base, { transports: ['websocket'], forceNew: true, reconnection: false });
  const c = { s, label, view: null, states: 0, foreign: 0, code: '', token: '' };
  s.on('state', (v) => {
    c.view = v;
    c.states += 1;
    if (c.code && v.code !== c.code) c.foreign += 1;
  });
  return c;
}
const connected = (c) =>
  new Promise((res, rej) => {
    if (c.s.connected) return res();
    c.s.once('connect', res);
    c.s.once('connect_error', (e) => rej(new Error(`${c.label} connect_error ${e.message}`)));
  });
function emit(c, ev, payload) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${c.label} ${ev}: ack timeout`)), 15_000);
    c.s.emit(ev, payload ?? {}, (res) => {
      clearTimeout(t);
      if (!res?.ok) reject(new Error(`${c.label} ${ev}: ${res?.error}`));
      else resolve(res);
    });
  });
}
async function waitFor(c, pred, what, ms = 20_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (c.view && pred(c.view)) return c.view;
    await sleep(50);
  }
  throw new Error(`${c.label}: timeout waiting ${what} (phase=${c.view?.phase})`);
}

const all = Array.from({ length: 18 }, (_, i) => client(`P${i + 1}`));
const rooms = [0, 1, 2].map((r) => ({ name: `R${r + 1}`, members: all.slice(r * 6, r * 6 + 6), cards: r + 1 }));
for (const r of rooms) for (const c of r.members) c.name = `通し確認${c.label}`;

async function itoRound(room) {
  const [host, ...rest] = room.members;
  await emit(host, 'settings', { cardsPerPlayer: room.cards });
  await emit(host, 'start');
  for (const c of room.members) await waitFor(c, (v) => v.phase === 'playing' && v.cards.some((k) => k.ownerId === v.you), 'playing');
  // 公開前: 他人の数字が見えない
  const leak = room.members.some((c) => c.view.cards.some((k) => k.ownerId !== c.view.you && k.value !== null));
  check(`${room.name}: 公開前に他人の数字が見えない`, !leak);
  const mine = new Map();
  for (const c of room.members) {
    const cs = c.view.cards.filter((k) => k.ownerId === c.view.you);
    mine.set(c, cs);
    for (const k of cs) await emit(c, 'hint', { cardId: k.id, hint: `通し確認の例え ${k.value}` });
  }
  const list = [];
  for (const [c, cs] of mine) for (const k of cs) list.push({ c, k });
  list.sort((a, b) => a.k.value - b.k.value);
  for (const [i, { c, k }] of list.entries()) {
    await emit(c, 'place', { cardId: k.id, toIndex: i });
    await waitFor(host, (v) => v.order.length === i + 1, `placed ${i + 1}`);
  }
  await emit(host, 'open');
  const end = await waitFor(host, (v) => v.phase === 'result', 'result', 90_000);
  // end.cards は手札順。並びは end.order (カードIDの列) を引いて見る
  const byId = new Map(end.cards.map((k) => [k.id, k.value]));
  const vals = end.order.map((id) => byId.get(id));
  const asc = vals.length === end.cards.length && vals.every((v, i) => i === 0 || vals[i - 1] <= v);
  check(
    `${room.name}: ito ${room.members.length}人x${room.cards}枚=${end.cards.length}枚 結果到達 revealed=${end.revealed}`,
    end.revealed === end.cards.length && end.cards.length === 6 * room.cards,
    `values=${vals.join(',')}`,
  );
  room.itoOrdered = asc;
  // 結果画面で答えが誰にでも見える・ロビーへ戻る
  await emit(host, 'lobby', { abort: false });
  for (const c of rest) await waitFor(c, (v) => v.phase === 'lobby', 'lobby');
  await waitFor(host, (v) => v.phase === 'lobby', 'lobby');
}

async function doorsRound(room) {
  const [host] = room.members;
  await emit(host, 'mode', { mode: 'doors' });
  await emit(host, 'doors:settings', { gmPick: 'random', questions: 10, maxLies: 0, timeLimitMin: 0 });
  await emit(host, 'start');
  for (const c of room.members) await waitFor(c, (v) => v.phase === 'doors-setup', 'doors-setup');
  const gmId = host.view.doors.gmId;
  const gm = room.members.find((c) => c.view.you === gmId);
  const resp = room.members.filter((c) => c !== gm);
  const ANSWER = 'ペンギン';
  await emit(gm, 'doors:answer', { answer: ANSWER });
  for (const c of room.members) await waitFor(c, (v) => v.phase === 'doors-asking', 'doors-asking');
  const hidden = resp.every((c) => c.view.doors.answer === null);
  check(`${room.name}: 回答者に答えが見えない`, hidden && gm.view.doors.answer === ANSWER);
  const find = (c, text) => c.view.doors?.proposals.find((p) => p.text === text);
  async function ask(author, kind, text, reply) {
    await emit(author, 'doors:propose', { kind, text });
    const p = await (async () => {
      await waitFor(author, () => !!find(author, text), `proposal ${text}`);
      return find(author, text);
    })();
    for (const c of resp) if (c !== author) await emit(c, 'doors:approve', { id: p.id });
    await waitFor(gm, () => find(gm, text)?.status === 'sent', `sent ${text}`);
    await emit(gm, 'doors:reply', { id: p.id, reply, lie: false });
    await waitFor(author, () => find(author, text)?.status === 'answered', `answered ${text}`);
  }
  for (let i = 0; i < 5; i++) await ask(resp[i], 'question', `質問${i + 1}です`, i % 2 ? 'no' : 'yes');
  await ask(resp[0], 'guess', ANSWER, 'correct');
  const fin = await waitFor(host, (v) => v.phase === 'doors-result', 'doors-result');
  check(
    `${room.name}: 10の扉 GM=${gm.label} 回答者5人 質問5回+解答1回 (used=${fin.doors.used}) → ${fin.doors.outcome}`,
    fin.doors.outcome === 'win' && fin.doors.used === 6,
  );
  await sleep(200);
}

try {
  await Promise.all(all.map(connected));
  check(
    '18接続が確立',
    all.every((c) => c.s.connected),
  );

  // 同時create
  const created = await Promise.allSettled(rooms.map((r) => emit(r.members[0], 'create', { name: r.members[0].name })));
  const okN = created.filter((x) => x.status === 'fulfilled').length;
  check(
    `同一回線からの同時create 3件がすべて通る (${okN}/3)`,
    okN === 3,
    created
      .filter((x) => x.status === 'rejected')
      .map((x) => x.reason.message)
      .join(';'),
  );
  const failed = created.find((x) => x.status === 'rejected');
  if (failed) throw new Error(`createが通らなかった: ${failed.reason.message}`);
  rooms.forEach((r, i) => {
    const res = created[i].value;
    r.code = res.code;
    r.members[0].code = res.code;
    r.members[0].token = res.token;
    log(`${r.name} 作成 code=${r.code}`);
  });
  await Promise.all(
    rooms.map(async (r) => {
      for (const c of r.members.slice(1)) {
        c.code = r.code;
        const res = await emit(c, 'join', { code: r.code, name: c.name });
        c.token = res.token;
      }
    }),
  );
  for (const r of rooms) {
    await waitFor(r.members[0], (v) => v.players.length === 6, '6 players');
    const names = r.members[0].view.players.map((p) => p.name).sort();
    const expect = r.members.map((c) => c.name).sort();
    check(`${r.name}: 参加者6人が自部屋の人だけ`, JSON.stringify(names) === JSON.stringify(expect), names.join(','));
  }

  await Promise.all(rooms.map((r) => itoRound(r)));
  for (const r of rooms) check(`${r.name}: ito 結果が小さい順に並ぶ`, r.itoOrdered);

  // 10の扉の前に、R2の1人がtokenで復帰する
  const r2 = rooms[1];
  const old = r2.members[3];
  const oldId = old.view.you;
  old.s.close();
  await waitFor(r2.members[0], (v) => v.players.find((p) => p.id === oldId)?.connected === false, 'disconnect');
  const back = client(old.label);
  back.name = old.name;
  back.code = r2.code;
  spare.push(back);
  await connected(back);
  await emit(back, 'join', { code: r2.code, name: old.name, token: old.token });
  await waitFor(back, (v) => v.you === oldId, 'same seat');
  r2.members[3] = back;
  all[all.indexOf(old)] = back;
  check(
    `${r2.name}: ${old.name}がtokenで同じ席に復帰 (人数${back.view.players.length})`,
    back.view.you === oldId && back.view.players.length === 6,
  );

  await Promise.all(rooms.map((r) => doorsRound(r)));

  for (const r of rooms) {
    const counts = r.members.map((c) => c.states).join('/');
    check(
      `${r.name}: 全員が自部屋のstateだけ受信`,
      r.members.every((c) => c.foreign === 0 && c.states > 0),
      `受信数 ${counts}`,
    );
  }

  // 接続上限
  const extra = Array.from({ length: 32 }, (_, i) => client(`X${i}`));
  spare.push(...extra);
  const settled = await Promise.allSettled(extra.map(connected));
  const okExtra = settled.filter((x) => x.status === 'fulfilled').length;
  check(`19〜50本目の接続は通る (${okExtra}/32)`, okExtra === 32);
  const x51 = client('X51');
  spare.push(x51);
  // 拒否の理由まではwebsocketでは取れないので、サーバ停止などでも「断られた」になる。直前の32/32が通っていることで補う
  const r51 = await connected(x51).then(
    () => 'connected',
    (e) => `rejected: ${e.message}`,
  );
  check('51本目の接続は断られる', r51.startsWith('rejected'), r51);

  log(`ルーム: ${rooms.map((r) => r.code).join(',')}`);
  log(`結果: ${results.filter(Boolean).length}/${results.length} PASS`);
  process.exitCode = results.every(Boolean) ? 0 : 1;
} catch (e) {
  console.error('ERROR', e.message);
  log(`途中まで: ${results.filter(Boolean).length}/${results.length} PASS ルーム: ${rooms.map((r) => r.code).join(',')}`);
  process.exitCode = 1;
} finally {
  await sleep(300);
  for (const c of [...all, ...spare]) c.s.close();
  // 失敗時に他の部屋の待ちが残って別のエラーを出さないよう、ここで終える
  process.exit(process.exitCode ?? 0);
}
