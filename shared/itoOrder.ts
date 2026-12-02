import type { RoomView } from './types';

// itoの並び判定。クライアントの表示・BGM・結果の一覧が同じ判定を使うため1か所に置く

/** めくった位置 i の正誤。左隣より大きければ正しい */
export function verdictAt(row: readonly { value: number | null }[], i: number): boolean {
  if (i === 0) return true;
  return (row[i]!.value ?? 0) > (row[i - 1]!.value ?? 0);
}

/** itoで全カードが昇順に並んだか */
export function isPerfectOrder(view: RoomView): boolean {
  // 1枚も置かれずに時間切れになった列は、全問正解として扱わない
  if (view.order.length === 0) return false;
  const values = new Map(view.cards.map((c) => [c.id, c.value ?? 0]));
  return view.order.every((id, i) => i === 0 || values.get(id)! > values.get(view.order[i - 1]!)!);
}

export interface Miss {
  /** ずれたカードの row での添字 */
  card: number;
  /** 逆になった相手の row での添字 (昇順) */
  partners: number[];
}

/**
 * 正しく並んだ最長の並びから外れたカードと、そのカードと左右・大小が逆の相手を返す (表示用)。
 * 最長の並びが複数あるときは、左にあるカードを優先して残す。
 * 両方がずれたカードの組は、左のカードの行にだけ出す。value が null のカードは数えない。
 */
export function findMisses(row: readonly { id: string; value: number | null }[]): Miss[] {
  const idx: number[] = [];
  row.forEach((c, i) => {
    if (c.value !== null) idx.push(i);
  });
  const v = (k: number) => row[idx[k]!]!.value!;
  const n = idx.length;
  // from[k]: k から始まる狭義増加列の最長長
  const from: number[] = new Array(n).fill(1);
  for (let k = n - 1; k >= 0; k--) {
    for (let j = k + 1; j < n; j++) if (v(j) > v(k)) from[k] = Math.max(from[k]!, from[j]! + 1);
  }
  const longest = Math.max(0, ...from);
  const kept = new Set<number>();
  let need = longest;
  let last = -1;
  for (let k = 0; k < n && need > 0; k++) {
    if (from[k] === need && (last < 0 || v(k) > v(last))) {
      kept.add(k);
      last = k;
      need--;
    }
  }
  const missed = new Set<number>();
  for (let k = 0; k < n; k++) if (!kept.has(k)) missed.add(k);
  const result: Miss[] = [];
  for (let k = 0; k < n; k++) {
    if (!missed.has(k)) continue;
    const partners: number[] = [];
    for (let j = 0; j < n; j++) {
      if (j === k) continue;
      const isReversed = j < k ? v(j) >= v(k) : v(j) <= v(k);
      if (!isReversed) continue;
      if (j < k && missed.has(j)) continue;
      partners.push(idx[j]!);
    }
    result.push({ card: idx[k]!, partners });
  }
  return result;
}
