import { useEffect, useId, useRef, useState } from 'react';
import type { GameMode } from '../../shared/types';
import { HowToDoors } from './HowToDoors';
import { HowToIto } from './HowToIto';

const TABS: { mode: GameMode; label: string }[] = [
  { mode: 'ito', label: 'ito' },
  { mode: 'doors', label: '10の扉' },
];

interface DialogProps {
  open: boolean;
  initialMode: GameMode;
  onClose: () => void;
}

/** 遊び方のモーダル。開閉は表示状態だけで、サーバへは何も送らない */
function HowToDialog({ open, initialMode, onClose }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const [mode, setMode] = useState<GameMode>(initialMode);
  const tabsId = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      setMode(initialMode);
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open, initialMode]);

  // 開いている間は背景のスクロールを止める
  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, [open]);

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: パネル外クリックはマウス用の補助。キーボードはEscと閉じるボタンで閉じられる
    <dialog
      ref={ref}
      className="howto"
      aria-labelledby={`${tabsId}-title`}
      onClose={onClose}
      onClick={(e) => {
        // 本文は内側の要素で包んであるので、dialog自身へのクリック = パネルの外 (::backdrop)
        if (e.target === e.currentTarget) ref.current?.close();
      }}
    >
      <div className="howto-panel">
        <div className="howto-head">
          <h2 id={`${tabsId}-title`}>遊び方</h2>
          <button type="button" className="small howto-close" onClick={() => ref.current?.close()}>
            閉じる
          </button>
        </div>
        <p className="howto-note">開いている間もゲームは進みます</p>
        <div className="howto-tabs" role="tablist">
          {TABS.map((t) => (
            <button
              key={t.mode}
              type="button"
              role="tab"
              id={`${tabsId}-${t.mode}`}
              aria-selected={mode === t.mode}
              aria-controls={`${tabsId}-panel`}
              className={`howto-tab ${mode === t.mode ? 'active' : ''}`}
              onClick={() => setMode(t.mode)}
            >
              {t.label}
            </button>
          ))}
        </div>
        <div className="howto-body" role="tabpanel" id={`${tabsId}-panel`} aria-labelledby={`${tabsId}-${mode}`}>
          {mode === 'ito' ? <HowToIto /> : <HowToDoors />}
        </div>
      </div>
    </dialog>
  );
}

interface ButtonProps {
  /** 初めに出すタブ。ルーム内では今のゲーム種類、入室前はito */
  mode?: GameMode;
  className?: string;
}

/** 「遊び方」ボタンと、押すと開くモーダル。閉じたらボタンへフォーカスを戻す */
export function HowToButton({ mode = 'ito', className }: ButtonProps) {
  const [open, setOpen] = useState(false);
  const btnRef = useRef<HTMLButtonElement>(null);

  return (
    <>
      <button ref={btnRef} type="button" className={['small', className].filter(Boolean).join(' ')} onClick={() => setOpen(true)}>
        遊び方
      </button>
      <HowToDialog
        open={open}
        initialMode={mode}
        onClose={() => {
          setOpen(false);
          btnRef.current?.focus();
        }}
      />
    </>
  );
}
