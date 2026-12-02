import { chromium } from 'playwright-core';

// Chromeの場所は環境変数CHROME_PATHで上書きできる
export const CHROME_PATH = process.env.CHROME_PATH || '/usr/bin/google-chrome';

export function launchChrome() {
  return chromium.launch({ executablePath: CHROME_PATH, args: ['--no-sandbox'] });
}

// 自分の数字 (「あなたの数字」の欄) を数値の配列で読む
export async function readMyValues(page) {
  const texts = await page.locator('section', { hasText: 'あなたの数字' }).locator('strong').allTextContents();
  return texts.map(Number);
}

// 全員の手札を数字の順に、列の右端へ1枚ずつ置く。列の枚数が増えるのを待ってから次へ進む
// order: 'desc' は大きい順 (全部ずれる)、'asc' は小さい順 (ずれなし)。置いた数字の並びを返す
export async function placeAll(pages, order) {
  const cards = [];
  for (const page of pages) for (const value of await readMyValues(page)) cards.push({ page, value });
  if (cards.length === 0) throw new Error('placeAll: 手札の数字を読めなかった');
  cards.sort((x, y) => (order === 'desc' ? y.value - x.value : x.value - y.value));
  for (const [i, { page, value }] of cards.entries()) {
    await page
      .locator('.hand .slot')
      .filter({ has: page.locator('.card-value', { hasText: new RegExp(`^${value}$`) }) })
      .getByRole('button', { name: '列の右端に置く' })
      .click();
    await pages[0].waitForFunction((n) => document.querySelectorAll('[data-slot]').length >= n, i + 1, {
      timeout: 5000,
    });
  }
  return cards.map((c) => c.value);
}
