import { useMemo, useState } from 'react';
import { findMisses } from '../../shared/itoOrder';
import type { CardView } from '../../shared/types';

const FIRST_ROWS = 10;

interface Props {
  /** めくり終わった列 (左から順) */
  row: CardView[];
  nameOf: (id: string) => string;
}

/** 答え合わせの後に、順番がずれたカードと逆になった相手を並べる */
export function ItoMisses({ row, nameOf }: Props) {
  const [isAll, setIsAll] = useState(false);
  const misses = useMemo(() => findMisses(row), [row]);
  if (misses.length === 0) return null;

  const shown = isAll ? misses : misses.slice(0, FIRST_ROWS);
  const describe = (card: CardView) => (
    <>
      {nameOf(card.ownerId)} {card.value}「{card.hint || '(例えなし)'}」
    </>
  );

  return (
    <div className="ito-misses">
      <h3>順番がずれたカード</h3>
      <ul>
        {shown.map((miss) => (
          <li key={row[miss.card]!.id}>
            {describe(row[miss.card]!)}と逆:{' '}
            {miss.partners.map((p, i) => (
              <span key={row[p]!.id}>
                {i > 0 && '、'}
                {describe(row[p]!)}
              </span>
            ))}
          </li>
        ))}
      </ul>
      {!isAll && misses.length > FIRST_ROWS && (
        <button className="small" onClick={() => setIsAll(true)}>
          残り{misses.length - FIRST_ROWS}枚も表示
        </button>
      )}
    </div>
  );
}
