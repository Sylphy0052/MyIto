// itoの制限時間を2クライアント (ホスト + ゲスト) で通す
// サーバは `DOORS_MINUTE_MS=6000` で起動する (1分を6秒に縮める)
// 流れ: ホストが制限1分を選ぶ → ゲストは変えられない → 開始 → 残り時間が全員に出る
//       → ホストだけ置く → 時間切れでゲストのカードが右端へ自動で置かれ、noticeが出て、めくりが終わる
// 使い方: node ito-time-check.mjs <base URL> <screenshot dir>
import { launchChrome } from './lib.mjs';
import { mkdirSync } from 'node:fs';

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
check('残り時間の表示が消える', await until(host.locator('[role="timer"]').waitFor({ state: 'detached', timeout: 5000 })));
// めくり (1.2秒 x 2枚) が終わるのを待つ
await host.waitForTimeout(4000);
await host.screenshot({ path: `${out}/04-result-host.png`, fullPage: true });
const phaseText = (await host.locator('body').textContent()) ?? '';
check('めくり中の表示が消えている', !phaseText.includes('めくっています'));

await browser.close();
const failed = results.filter((r) => !r).length;
console.log(failed === 0 ? 'ALL PASS' : `${failed} FAILED`);
process.exit(failed === 0 ? 0 : 1);
