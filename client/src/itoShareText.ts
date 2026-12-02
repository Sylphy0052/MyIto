import { findMisses, verdictAt } from '../../shared/itoOrder';
import type { CardView, RoomView } from '../../shared/types';

/** 通話で共有する用のテキスト。画面の答え合わせと同じ内容 (お題・設定・並び・OK/NG・ずれたカード) */
export function itoShareText(view: RoomView, row: readonly CardView[], isPerfect: boolean, nameOf: (id: string) => string): string {
  const hintOf = (card: CardView) => `「${card.hint || '(例えなし)'}」`;
  const describe = (card: CardView) => `${nameOf(card.ownerId)} ${card.value}${hintOf(card)}`;
  const limit = view.itoTimeLimitMin > 0 ? [`制限時間: ${view.itoTimeLimitMin}分`] : [];
  const lines = row.map((card, i) => {
    const verdict = verdictAt(row, i) ? 'OK' : 'NG';
    return `${i + 1}. ${card.value} ${nameOf(card.ownerId)}${hintOf(card)} ${verdict}`;
  });
  const misses = findMisses(row).map(
    (miss) => `- ${describe(row[miss.card]!)}と逆: ${miss.partners.map((p) => describe(row[p]!)).join('、')}`,
  );
  return [
    `ito お題: ${view.topic}`,
    `枚数: 1人${view.cardsPerPlayer}枚`,
    ...limit,
    `結果: ${isPerfect ? '全部正しい順番でした!' : '答え合わせ完了'}`,
    '',
    ...lines,
    ...(misses.length > 0 ? ['', '順番がずれたカード:', ...misses] : []),
  ].join('\n');
}
