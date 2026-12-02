import type { ReactNode } from 'react';

interface StepProps {
  title: string;
  /** `client/public/howto/` 配下のファイル名。画像が無い手順では省く */
  shot?: string;
  alt?: string;
  children: ReactNode;
}

const SHOT_WIDTH = 390;
const SHOT_HEIGHT = 520;

/** 手順1つぶん。見出し・説明・画面の写真を縦に並べる */
export function Step({ title, shot, alt = '', children }: StepProps) {
  return (
    <section className="howto-step">
      <h4>{title}</h4>
      {children}
      {shot && <img src={`/howto/${shot}`} alt={alt} width={SHOT_WIDTH} height={SHOT_HEIGHT} loading="lazy" />}
    </section>
  );
}

interface FigureProps {
  /** `client/public/howto/` 配下のファイル名 */
  src: string;
  alt: string;
  width: number;
  height: number;
}

/** ルールの流れを1枚で示す図解。width/heightは画像の実寸で、表示幅はCSSで親に合わせる */
export function Figure({ src, alt, width, height }: FigureProps) {
  return <img className="howto-figure" src={`/howto/${src}`} alt={alt} width={width} height={height} loading="lazy" />;
}

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="howto-section">
      <h3>{title}</h3>
      {children}
    </section>
  );
}
