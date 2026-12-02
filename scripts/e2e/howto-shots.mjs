// 遊び方 (client/src/HowTo*.tsx) に載せる画面の写真を撮り、webpに変換して出力dirへ置く
// ito (3枚) と10の扉 (4枚) を複数クライアントで進めて、各手順の画面を要素単位で撮る
// 使い方: node howto-shots.mjs <base URL> [出力dir (既定: ../../client/public/howto)]
// 必要: ffmpeg (libwebp)。環境変数CHROME_PATHでChromeの場所を上書きできる
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchChrome, placeAll } from './lib.mjs';

const base = process.argv[2] ?? 'http://localhost:47213';
const out = process.argv[3] ?? new URL('../../client/public/howto', import.meta.url).pathname;
try {
  const encoders = execFileSync('ffmpeg', ['-hide_banner', '-encoders'], { encoding: 'utf8' });
  if (!encoders.includes('libwebp')) throw new Error('libwebp が無い');
} catch {
  console.error('ffmpeg (libwebp対応) が必要です。インストールしてから実行してください');
  process.exit(1);
}
const tmp = mkdtempSync(join(tmpdir(), 'howto-'));
// 撮影やffmpegが途中で失敗しても、一時ディレクトリを残さない
process.on('exit', () => rmSync(tmp, { recursive: true, force: true }));
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => process.exit(130));

const ANSWER = 'ペンギン';
const WEBP_QUALITY = '80';
const browser = await launchChrome();

async function newClient() {
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    reducedMotion: 'reduce',
  });
  const page = await ctx.newPage();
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
// ルーム全体 (.room、ヘッダ込み) を要素単位で撮る
const shot = async (page, file) => {
  await page.waitForTimeout(600);
  await page.locator('.room').screenshot({ path: join(tmp, `${file}.png`) });
};

// 3人でルームを作り、ロビーまで進める
async function makeRoom() {
  const host = await newClient();
  const a = await newClient();
  const b = await newClient();
  await enter(host, 'ホスト');
  await host.locator('.code').waitFor();
  const code = ((await host.locator('.code').textContent()) ?? '').trim();
  await enter(a, 'ゲストA', code);
  await enter(b, 'ゲストB', code);
  await a.getByText('ホストが開始するのを待っています').waitFor();
  await b.getByText('ホストが開始するのを待っています').waitFor();
  return { host, a, b };
}

try {
  // ito
  {
    const { host, a, b } = await makeRoom();
    await host.getByRole('button', { name: /^配って開始/ }).click();
    const players = [host, a, b];
    for (const p of players) await p.getByPlaceholder('例えを書く').first().waitFor({ timeout: 10000 });
    await players[1].getByPlaceholder('例えを書く').first().fill('朝ごはんの量');
    await shot(a, 'ito-1-clue');
    for (const p of players) await p.getByPlaceholder('例えを書く').first().fill('例え');
    await host.waitForTimeout(800); // 例えは入力が止まって400ms後に送られる
    // 数字の大きい順に置き、結果画面にずれたカードの一覧が必ず写るようにする
    await placeAll(players, 'desc');
    await shot(host, 'ito-2-place');
    await host.getByRole('button', { name: /^オープン/ }).click();
    // めくり途中を撮らないよう、全員ぶんのOK/NGが付くまで待つ
    await host.waitForFunction((n) => document.querySelectorAll('.card-verdict').length >= n, players.length, {
      timeout: 15000,
    });
    await shot(host, 'ito-3-open');
    for (const p of players) await p.context().close();
  }

  // 10の扉 (GMはホスト)
  {
    const { host, a, b } = await makeRoom();
    await host.getByRole('radio', { name: '10の扉' }).click();
    const gmRow = host.locator('.field-row', { hasText: 'GMの決め方' });
    await gmRow.locator('select').first().selectOption('named');
    await gmRow.locator('select').nth(1).selectOption({ label: 'ホスト' });
    await host.getByRole('button', { name: /^開始/ }).click();
    const answerInput = host.locator('input[placeholder^="答え"]');
    await answerInput.waitFor({ timeout: 10000 });
    await answerInput.fill(ANSWER);
    await shot(host, 'doors-1-answer');
    // 解答の「正解」は押す前に window.confirm が出る
    host.on('dialog', (d) => void d.accept());
    await host.getByRole('button', { name: '確定' }).click();

    await a.locator('input[placeholder^="例"]').fill('生き物ですか?');
    await a.getByRole('button', { name: '提案' }).click();
    await b.getByRole('button', { name: 'OK', exact: true }).waitFor({ timeout: 10000 });
    await shot(b, 'doors-2-propose');
    await b.getByRole('button', { name: 'OK', exact: true }).click();
    await host.locator('.reply-button.tone-ok').first().waitFor({ timeout: 10000 });
    await shot(host, 'doors-3-reply');
    await host.locator('.reply-button.tone-ok').first().click();

    await a.getByRole('radio', { name: '解答' }).click();
    await a.locator('input[placeholder^="答え"]').fill(ANSWER);
    await a.getByRole('button', { name: '提案' }).click();
    await b.getByRole('button', { name: 'OK', exact: true }).click();
    await host.locator('.reply-button.tone-ok').first().waitFor({ timeout: 10000 });
    await host.getByRole('button', { name: /正解/ }).filter({ hasNotText: '不正解' }).first().click();
    // 遊び方の見出しにも「結果」があるので、結果画面だけにある要素で待つ
    await a.locator('.result-actions').waitFor({ timeout: 10000 });
    await shot(a, 'doors-4-result');
    for (const p of [host, a, b]) await p.context().close();
  }
} finally {
  await browser.close();
}

// png -> webp
// 全部変換できてから出力dirへ移す (途中で失敗しても、新旧の画像が混ざらない)。tmpはexitフックが消す
for (const f of readdirSync(tmp).filter((n) => n.endsWith('.png'))) {
  const dest = join(tmp, f.replace(/\.png$/, '.webp'));
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', join(tmp, f), '-quality', WEBP_QUALITY, dest]);
}
// 出力dir内の作業dirへ全部コピーしてから、1枚ずつrenameで置き換える。
// コピー中に失敗しても、出力dirの既存の画像には触れない (renameは同じdir内なので一瞬で済む)
mkdirSync(out, { recursive: true });
const stage = mkdtempSync(join(out, '.stage-'));
try {
  const webps = readdirSync(tmp).filter((n) => n.endsWith('.webp'));
  for (const f of webps) copyFileSync(join(tmp, f), join(stage, f));
  for (const f of webps) {
    renameSync(join(stage, f), join(out, f));
    console.log(`wrote ${join(out, f)}`);
  }
} finally {
  rmSync(stage, { recursive: true, force: true });
}
