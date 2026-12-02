// #149 の画面確認: itoの結果画面に、ずれたカードと逆になった相手の一覧が出るか (3クライアント、390x844)
// 使い方: node ito-miss-check.mjs <base URL> <screenshot dir>
// 1人1枚を大きい順に置く → 2行 / 1人5枚を大きい順 → 先頭10行と「残り4枚も表示」 / 小さい順 → 一覧なし
import { mkdirSync } from 'node:fs';
import { launchChrome, placeAll } from './lib.mjs';

const base = process.argv[2] ?? 'http://localhost:47213';
const out = process.argv[3] ?? './shots-miss';
mkdirSync(out, { recursive: true });

const browser = await launchChrome();
const results = [];
const check = (name, ok) => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}: ${name}`);
};

const names = ['ホスト', 'ゲストA', 'ゲストB'];
const FIRST_ROWS = 10; // client/src/ItoMisses.tsx の FIRST_ROWS と同じ
const CARDS = 5 * names.length; // 1人5枚 × 3人。大きい順に置くと、左端の1枚を除く全部がずれる
const MISS_ROWS = CARDS - 1;
async function newClient() {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  // 例えの送信 (socketの'hint'イベント) を数える。送信完了の待ちに使う
  page.hintsSent = 0;
  page.on('websocket', (ws) =>
    ws.on('framesent', (f) => {
      if (typeof f.payload === 'string' && f.payload.includes('"hint"')) page.hintsSent++;
    }),
  );
  return page;
}
async function enter(page, name, code) {
  await page.goto(base);
  await page.getByLabel('ニックネーム').fill(name);
  if (code) {
    await page.getByPlaceholder('ルームコード').fill(code);
    await page.getByRole('button', { name: '入室' }).click();
  } else {
    await page.getByRole('button', { name: 'ルームを作る' }).click();
  }
}

// 1ラウンド進めて結果画面まで行く。置き方は 'desc' (全部ずれる) か 'asc' (ずれなし)
async function playRound(host, players, perPlayer, order) {
  await host.locator('.field-row', { hasText: '1人あたりの枚数' }).locator('select').selectOption(String(perPlayer));
  await host.getByRole('button', { name: /^配って開始/ }).click();
  for (const p of players) await p.getByPlaceholder('例えを書く').first().waitFor({ timeout: 10000 });
  for (const p of players) {
    const boxes = p.getByPlaceholder('例えを書く');
    const n = await boxes.count();
    const before = p.hintsSent;
    for (let i = 0; i < n; i++) await boxes.nth(i).fill(`例え${i + 1}`);
    // 例えは入力が止まって400ms後にサーバへ送られる。n枚分の送信を観測するまで待つ
    const deadline = Date.now() + 10000;
    while (p.hintsSent - before < n) {
      if (Date.now() > deadline) throw new Error(`例えの送信を観測できなかった (${p.hintsSent - before}/${n})`);
      await p.waitForTimeout(50);
    }
  }
  await placeAll(players, order);
  await host.getByRole('button', { name: /^オープン/ }).click();
  await host.locator('.result').waitFor({ timeout: 30000 });
}

try {
  const players = await Promise.all(names.map(newClient));
  const [host, a, b] = players;
  await enter(host, names[0]);
  await host.locator('.code').waitFor();
  const code = ((await host.locator('.code').textContent()) ?? '').trim();
  await enter(a, names[1], code);
  await enter(b, names[2], code);
  await a.getByText('ホストが開始するのを待っています').waitFor();
  await b.getByText('ホストが開始するのを待っています').waitFor();
  const backToLobby = async () => {
    await host.getByRole('button', { name: /次のラウンドへ/ }).click();
    await host.getByRole('button', { name: /^配って開始/ }).waitFor();
  };
  const overflow = (page) => page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);

  // 1) 1人1枚、大きい順 → 左端の1枚だけが残り、残り2枚が行になる
  await playRound(host, players, 1, 'desc');
  for (const [i, p] of players.entries()) {
    await p.locator('.ito-misses').waitFor({ timeout: 5000 });
    check(`1枚ずつ・大きい順: ${names[i]}に2行出る`, (await p.locator('.ito-misses li').count()) === 2);
  }
  check('1枚ずつ・大きい順: 「残り」ボタンが出ない', (await host.getByRole('button', { name: /^残り/ }).count()) === 0);
  check(
    '一覧が「次のラウンドへ」ボタンの後ろにある',
    await host.evaluate(() => {
      const btn = document.querySelector('.result .primary');
      const list = document.querySelector('.ito-misses');
      return !!btn && !!list && !!(btn.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING);
    }),
  );
  check(
    '1行目に「と逆:」と名前・数字・例えが入る',
    /と逆: .*「例え1」/.test((await host.locator('.ito-misses li').first().textContent()) ?? ''),
  );
  check('390pxで横あふれしない', !(await overflow(host)));
  await host.locator('.result').screenshot({ path: `${out}/miss-1card.png` });
  await backToLobby();

  // 2) 1人5枚、大きい順 → 14行のうち先頭10行と「残り4枚も表示」
  await playRound(host, players, 5, 'desc');
  await host.locator('.ito-misses').waitFor({ timeout: 5000 });
  check('5枚ずつ・大きい順: 先頭10行', (await host.locator('.ito-misses li').count()) === FIRST_ROWS);
  const more = host.getByRole('button', { name: `残り${MISS_ROWS - FIRST_ROWS}枚も表示` });
  check('「残り4枚も表示」が出る', (await more.count()) === 1);
  await host.locator('.result').screenshot({ path: `${out}/miss-5cards-head.png` });
  await more.click();
  check(`押すと全${MISS_ROWS}行になる`, (await host.locator('.ito-misses li').count()) === MISS_ROWS);
  check('全件表示後はボタンが消える', (await host.getByRole('button', { name: /^残り/ }).count()) === 0);
  check('5枚ずつ・390pxで横あふれしない', !(await overflow(host)));
  await host.locator('.result').screenshot({ path: `${out}/miss-5cards-all.png` });
  await backToLobby();

  // 3) 小さい順 → 一覧を出さない
  await playRound(host, players, 1, 'asc');
  await host.getByText('全部正しい順番でした!').waitFor({ timeout: 5000 });
  check('小さい順: 一覧が出ない', (await host.locator('.ito-misses').count()) === 0);
  await host.locator('.result').screenshot({ path: `${out}/miss-none.png` });

  for (const p of players) await p.context().close();
} finally {
  await browser.close();
}
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} PASS`);
process.exit(failed ? 1 : 0);
