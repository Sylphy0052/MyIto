// itoの制限時間を2クライアント (ホスト + ゲスト) で通す
// サーバは `DOORS_MINUTE_MS=6000` で起動する (1分を6秒に縮める)
// 流れ: ホストが制限1分を選ぶ → ゲストは変えられない → 開始 → 残り時間が全員に出る
//       → ホストだけ置く → 時間切れでゲストのカードが右端へ自動で置かれ、noticeが出て、めくりが終わる
//       続けて、切断者あり・締切前のオープン・制限なし・設定の不正値 (socketで直接送る) を確かめる
// 使い方: node ito-time-check.mjs <base URL> <screenshot dir>
import { launchChrome } from './lib.mjs';
import { mkdirSync } from 'node:fs';
import { io } from 'socket.io-client';

const base = process.argv[2] ?? 'http://localhost:47213';
const out = process.argv[3] ?? './shots-ito-time';
mkdirSync(out, { recursive: true });

const browser = await launchChrome();
const results = [];
const check = (name, ok, detail = '') => {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}: ${name}${detail ? `  (${detail})` : ''}`);
};
const until = (p) =>
  p.then(
    () => true,
    () => false,
  );

async function newClient(name) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  page.on('dialog', (d) => void d.accept());
  return Object.assign(page, { name_: name });
}
async function enter(page, code) {
  await page.goto(base);
  await page.getByLabel('ニックネーム').fill(page.name_);
  if (code) {
    await page.getByPlaceholder('ルームコード').fill(code);
    await page.getByRole('button', { name: '入室' }).click();
  } else {
    await page.getByRole('button', { name: 'ルームを作る' }).click();
  }
}
const limitSelect = (p) => p.locator('.field-row', { hasText: '制限時間' }).locator('select');

const host = await newClient('ホスト');
const guest = await newClient('ゲスト');
await enter(host);
await host.locator('.code').waitFor();
const code = ((await host.locator('.code').textContent()) ?? '').trim();
await enter(guest, code);
await guest.getByText('ホストが開始するのを待っています').waitFor();

// 制限1分 (= 6秒) を選ぶ
await limitSelect(host).selectOption('1');
check('ゲストの画面にも制限時間が出る', await until(guest.getByText('制限時間 1 分').waitFor({ timeout: 5000 })));
await host.screenshot({ path: `${out}/01-lobby-host.png`, fullPage: true });
await guest.screenshot({ path: `${out}/01-lobby-guest.png`, fullPage: true });
check('ゲストには制限時間の選択が出ない', (await limitSelect(guest).count()) === 0);

await host.getByRole('button', { name: /配って開始/ }).click();
const hostTimer = await until(host.locator('[role="timer"]').waitFor({ timeout: 5000 }));
const guestTimer = await until(guest.locator('[role="timer"]').waitFor({ timeout: 5000 }));
check('playing中は全員に残り時間が出る', hostTimer && guestTimer);
await host.screenshot({ path: `${out}/02-playing-host.png`, fullPage: true });

// 前提の検査: 1分を6秒に縮めて起動していないと、時間切れを待つ所で原因の分からないタイムアウトになる
const timerText = hostTimer ? ((await host.locator('[role="timer"]').textContent()) ?? '') : '';
const mmss = timerText.match(/(\d+):(\d{2})/);
if (!mmss || Number(mmss[1]) * 60 + Number(mmss[2]) > 10) {
  console.log(`FAIL: 前提: サーバを DOORS_MINUTE_MS=6000 で起動していない (残り時間の表示: "${timerText}")`);
  await browser.close();
  process.exit(1);
}

// ホストだけ置く
await host.getByRole('button', { name: '列の右端に置く' }).first().click();

// 時間切れ
const hasNotice = await until(host.getByText('時間切れです').waitFor({ timeout: 12000 }));
check('時間切れのnoticeが出る', hasNotice);
await host.screenshot({ path: `${out}/03-timeup-host.png`, fullPage: true });
if (hasNotice) {
  const text = (await host.locator('.notice').first().textContent()) ?? '';
  check('noticeに自動で置いたゲストの名前が出る', text.includes('ゲスト'), text);
}
// ホストが先に置いたので、自動で置かれたゲストのカードは列の右端にある
const owners = (await host.locator('.slot[data-slot] .card-owner').allTextContents()).map((s) => s.trim());
check('自動で置かれたゲストのカードが列の右端にある', owners.length >= 2 && owners.at(-1) === 'ゲスト', owners.join(' / '));
check('残り時間の表示が消える', await until(host.locator('[role="timer"]').waitFor({ state: 'detached', timeout: 5000 })));
// めくり (1.2秒 x 2枚) が終わるのを待つ
await host.waitForTimeout(4000);
await host.screenshot({ path: `${out}/04-result-host.png`, fullPage: true });
const phaseText = (await host.locator('body').textContent()) ?? '';
check('めくり中の表示が消えている', !phaseText.includes('めくっています'));

/** 別のルームを2人で作り、制限時間を選んで開始する (limit が null なら既定のまま) */
async function startRoom(hostName, guestName, limit) {
  const h = await newClient(hostName);
  const g = await newClient(guestName);
  await enter(h);
  await h.locator('.code').waitFor();
  const c = ((await h.locator('.code').textContent()) ?? '').trim();
  await enter(g, c);
  await g.getByText('ホストが開始するのを待っています').waitFor();
  if (limit !== null) {
    await limitSelect(h).selectOption(String(limit));
    await g.getByText(`制限時間 ${limit} 分`).waitFor({ timeout: 5000 });
  }
  await h.getByRole('button', { name: /配って開始/ }).click();
  await h.getByRole('button', { name: '列の右端に置く' }).first().waitFor({ timeout: 5000 });
  return { h, g };
}
const placeMine = (p) => p.getByRole('button', { name: '列の右端に置く' }).first().click();

// 切断者あり: ゲストが置かずに抜けたまま時間切れ → ゲストの手札は外され、noticeに不在が出る
{
  const { h, g } = await startRoom('ホストB', 'ゲストB', 1);
  await placeMine(h);
  await g.context().close();
  const ok = await until(h.getByText('時間切れです').waitFor({ timeout: 12000 }));
  const text = ok ? ((await h.locator('.notice').first().textContent()) ?? '') : '';
  check('切断者あり: noticeに不在が出て自動配置は出ない', text.includes('ゲストB さんが不在') && !text.includes('自動で置きました'), text);
  const owners = (await h.locator('.slot[data-slot] .card-owner').allTextContents()).map((s) => s.trim());
  check('切断者あり: 列には置いた人のカードだけが並ぶ', owners.length === 1 && owners[0] === 'ホストB', owners.join(' / '));
  await h.screenshot({ path: `${out}/05-absent-host.png`, fullPage: true });
}

// 締切前のオープン: 全員置いてすぐオープンし、締切 (6秒) を過ぎても時間切れが出ない
{
  const { h, g } = await startRoom('ホストC', 'ゲストC', 1);
  await placeMine(h);
  await placeMine(g);
  await h.getByRole('button', { name: /^オープン/ }).click();
  check('締切前のオープン: 結果画面へ進む', await until(h.locator('.result').waitFor({ timeout: 6000 })));
  // 結果画面に着いてからさらに6秒待つ。開始からは締切 (6秒) を必ず過ぎるので、その後も結果画面のままかを見る
  await h.waitForTimeout(6000);
  const body = (await h.locator('body').textContent()) ?? '';
  check('締切前のオープン: 締切を過ぎても時間切れが出ない', !body.includes('時間切れ'));
  check('締切前のオープン: 結果画面のまま', (await h.locator('.result').count()) > 0);
  check('締切前のオープン: めくりが終わっている', !body.includes('めくっています'));
}

// 制限なし (既定): 残り時間が出ず、締切相当の時間を過ぎても playing のまま
{
  const { h } = await startRoom('ホストD', 'ゲストD', null);
  await h.waitForTimeout(8000);
  check('制限なし: 残り時間が出ない', (await h.locator('[role="timer"]').count()) === 0);
  const body = (await h.locator('body').textContent()) ?? '';
  check('制限なし: 時間が過ぎても置くのを待ったまま', body.includes('全員が置くまで待つ') && !body.includes('時間切れ'));
}

// 設定の不正値: 画面を通さずにsettingsイベントを直接送り、数値以外・範囲外・未送信を無視して前の値を保つかを見る
{
  const s = io(base, { transports: ['websocket'] });
  let view = null;
  s.on('state', (v) => {
    view = v;
  });
  const send = (ev, payload) => new Promise((resolve) => s.emit(ev, payload, resolve));
  const created = await send('create', { name: 'ホストE' });
  check('設定の不正値: ルームを作れる', created?.ok === true, created?.error ?? '');
  const valid = await send('settings', { cardsPerPlayer: 2, timeLimitMin: 3 });
  check(
    '設定の不正値: 正しい値は反映される',
    valid?.ok === true && view?.cardsPerPlayer === 2 && view?.itoTimeLimitMin === 3,
    `${view?.cardsPerPlayer} / ${view?.itoTimeLimitMin}`,
  );
  const invalids = [
    {},
    { cardsPerPlayer: null, timeLimitMin: null },
    { cardsPerPlayer: '', timeLimitMin: '' },
    { cardsPerPlayer: '1', timeLimitMin: '5' },
    { cardsPerPlayer: true, timeLimitMin: true },
    { cardsPerPlayer: 0, timeLimitMin: -1 },
    { cardsPerPlayer: 1.5, timeLimitMin: 2.5 },
    { cardsPerPlayer: 999, timeLimitMin: 61 },
  ];
  for (const p of invalids) {
    const ack = await send('settings', p);
    check(
      `設定の不正値: ${JSON.stringify(p)} を無視する`,
      ack?.ok === true && view?.cardsPerPlayer === 2 && view?.itoTimeLimitMin === 3,
      `${view?.cardsPerPlayer} / ${view?.itoTimeLimitMin}`,
    );
  }
  s.close();
}

await browser.close();
const failed = results.filter((r) => !r).length;
console.log(failed === 0 ? 'ALL PASS' : `${failed} FAILED`);
process.exit(failed === 0 ? 0 : 1);
