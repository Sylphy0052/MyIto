// #140 の画面確認: 操作の無い部屋がサーバに切られたときの告知と、再接続ボタンで同じ部屋へ戻ることを見る
// サーバは ROOM_ACTION_IDLE_MS=60000 で起動する (掃除は1分ごとなので、切断まで最大約2分かかる)
// 使い方: node idle-close-check.mjs <base URL> <screenshot dir>
import { launchChrome } from './lib.mjs';
import { mkdirSync } from 'node:fs';

const base = process.argv[2] ?? 'http://localhost:47213';
const out = process.argv[3] ?? './shots-idle';
mkdirSync(out, { recursive: true });

const browser = await launchChrome();
const results = [];
const check = (name, ok) => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}: ${name}`);
};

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

const host = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
const guest = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
await enter(host, 'ホスト');
await host.locator('.code').waitFor();
const code = ((await host.locator('.code').textContent()) ?? '').trim();
await enter(guest, 'ゲスト', code);
await guest.getByText('ホストが開始するのを待っています').waitFor();
console.log('room code:', code, '— 何も操作せずに待つ');

for (const [label, page] of [
  ['ホスト', host],
  ['ゲスト', guest],
]) {
  const notice = page.locator('.idle-notice');
  const shown = await notice.waitFor({ timeout: 150_000 }).then(
    () => true,
    () => false,
  );
  check(`${label}: 放置の告知が出る`, shown);
  if (!shown) continue;
  check(`${label}: 告知の文言`, ((await notice.textContent()) ?? '').includes('操作が無かったため、接続を切りました'));
  await page.waitForTimeout(3000);
  check(`${label}: 切断後も「再接続しています」のバナーを出さない`, (await page.locator('.banner').count()) === 0);
  check(`${label}: 切断中は操作欄が無効`, await page.locator('fieldset.room-controls').evaluate((el) => el.disabled));
}
await host.screenshot({ path: `${out}/01-host-idle-closed.png` });

await host.getByRole('button', { name: '再接続' }).click();
const hidden = await host
  .locator('.idle-notice')
  .waitFor({ state: 'detached', timeout: 10_000 })
  .then(
    () => true,
    () => false,
  );
check('ホスト: 再接続ボタンで告知が消える', hidden);
await host.waitForTimeout(1000);
check('ホスト: 同じ部屋に戻る', ((await host.locator('.code').textContent()) ?? '').trim() === code);
check('ホスト: 操作欄が有効に戻る', !(await host.locator('fieldset.room-controls').evaluate((el) => el.disabled)));
await host.screenshot({ path: `${out}/02-host-reconnected.png` });

await browser.close();
const failed = results.filter((r) => !r.ok).length;
console.log(`${results.length - failed}/${results.length} PASS`);
process.exit(failed ? 1 : 0);
