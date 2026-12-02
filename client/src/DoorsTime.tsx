import { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, m } from 'motion/react';
import type { DoorsView } from '../../shared/types';
import { playChime, useSoundSetting } from './sound';

const TICK_MS = 250;
const WARN_MS = 60_000;
const URGENT_MS = 10_000;
const TIME_UP_NOTICE_MS = 8000;

/** 残りに応じた色。残り1分で色を変え、残り10秒で脈打たせる */
function toneOf(left: number): string {
  if (left <= URGENT_MS) return 'is-urgent';
  return left <= WARN_MS ? 'is-warn' : '';
}

function formatLeft(ms: number): string {
  const total = Math.ceil(ms / 1000);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

/**
 * サーバが送る残りミリ秒を、受け取った時点から手元の時計で数え直す (端末の時計のずれに左右されない)。
 * received が null か止まっている間は数えず、受け取った値のまま返す
 */
export function useCountdown(received: number | null, isPaused: boolean): number | null {
  // 受け取った値と、そのとき手元で測った時刻。新しい値が届いたその描画で基準を替える (古い基準で1回描かない)
  // 止まっている間は受け取った値のまま。再開したときに基準の時刻を取り直すため、isPaused も依存に入れる
  const base = useMemo(() => ({ left: received, at: performance.now() }), [received, isPaused]);
  const [now, setNow] = useState(() => performance.now());
  const isTicking = received !== null && !isPaused;
  useEffect(() => {
    if (!isTicking) return;
    const timer = window.setInterval(() => setNow(performance.now()), TICK_MS);
    return () => window.clearInterval(timer);
  }, [isTicking]);
  if (received === null) return null;
  return isPaused ? received : Math.max(0, (base.left ?? received) - (Math.max(now, base.at) - base.at));
}

/** itoの残り時間 (playing の間だけ)。制限時間が無いか playing でないときは何も出さない。10の扉と同じ色分け */
export function ItoTimeLeft({ timeLeftMs }: { timeLeftMs: number | null }) {
  const left = useCountdown(timeLeftMs, false);
  if (left === null) return null;
  return (
    <span className={`time-left ${toneOf(left)}`} role="timer" aria-label={`残り時間 ${formatLeft(left)}`}>
      残り <strong>{formatLeft(left)}</strong>
    </span>
  );
}

/**
 * 合計の残り時間 (質問・最終解答の段階)。GMの回答待ちの間は止める。残り1分で色を変え、残り10秒で脈打たせる (reduced-motionでは色だけ)
 */
export function TimeLeft({ doors }: { doors: DoorsView }) {
  const received = doors.timeLeftMs;
  const isPaused = doors.isTimePaused;
  const counted = useCountdown(received, isPaused);

  if (doors.timeLimitMin === 0) return null;
  // 残りを数えない段階。質問の段階の時間切れ中だけ「時間切れ」と出し、それ以外 (答えの確定前・終了後) は何も出さない
  if (received === null) return doors.isTimeUp ? <span className="time-left is-up">時間切れ</span> : null;
  const left = counted ?? received;
  const tone = isPaused ? '' : toneOf(left);
  return (
    <span className={`time-left ${tone}`} role="timer" aria-label={`残り時間 ${formatLeft(left)}`}>
      残り <strong>{formatLeft(left)}</strong>
      {isPaused && ' (GMの回答待ち)'}
    </span>
  );
}

/** 時間切れを知らせる。再接続・リロード直後は出さない。通知音をオンにしている人だけ鳴らす */
export function TimeUpNotice({ doors }: { doors: DoorsView }) {
  const [isSoundOn] = useSoundSetting();
  // 音の設定は鳴らす瞬間に読むだけ。依存に入れると、切り替えたときに消すタイマーが外れて通知が出たままになる
  const isSoundOnRef = useRef(isSoundOn);
  isSoundOnRef.current = isSoundOn;
  const wasUp = useRef(doors.isTimeUp);
  const [shown, setShown] = useState(0);
  useEffect(() => {
    if (doors.isTimeUp === wasUp.current) return;
    wasUp.current = doors.isTimeUp;
    if (!doors.isTimeUp) {
      setShown(0);
      return;
    }
    setShown((n) => n + 1);
    if (isSoundOnRef.current) playChime();
  }, [doors.isTimeUp]);
  // 出してから一定時間で消す。出し直したら数え直す
  useEffect(() => {
    if (shown === 0) return;
    const timer = window.setTimeout(() => setShown(0), TIME_UP_NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [shown]);
  return (
    <AnimatePresence>
      {shown > 0 && (
        <m.div
          key={shown}
          className="notice time-up-notice"
          role="status"
          initial={{ opacity: 0, x: -20 }}
          animate={{ opacity: 1, x: 0 }}
          exit={{ opacity: 0 }}
        >
          時間切れ。最終解答へ進みます
        </m.div>
      )}
    </AnimatePresence>
  );
}

/** 手番の残り。進行中だけ手元の時計で数え直し、止まっている間 (GMの回答待ち) は止める。残り10秒で脈打たせる */
export function TurnLeft({ doors }: { doors: DoorsView }) {
  const received = doors.turnLeftMs;
  const isPaused = doors.isTurnPaused;
  const base = useMemo(() => ({ left: received, at: performance.now() }), [received, isPaused, doors.turnTimeoutCount]);
  const [now, setNow] = useState(() => performance.now());
  const isTicking = received !== null && !isPaused;
  useEffect(() => {
    if (!isTicking) return;
    const timer = window.setInterval(() => setNow(performance.now()), TICK_MS);
    return () => window.clearInterval(timer);
  }, [isTicking]);

  if (received === null || doors.turnLimitSec === 0) return null;
  const left = isPaused ? received : Math.max(0, (base.left ?? received) - (Math.max(now, base.at) - base.at));
  const tone = !isPaused && left <= URGENT_MS ? 'is-urgent' : '';
  return (
    <span className={`time-left turn-left ${tone}`} role="timer" aria-label={`手番の残り時間 ${formatLeft(left)}`}>
      手番 <strong>{formatLeft(left)}</strong>
      {isPaused && ' (GMの回答待ち)'}
    </span>
  );
}

/** 手番の時間切れを知らせる。回数が増えたときだけ出す。再接続・リロード直後は出さない。通知音をオンにしている人だけ鳴らす */
export function TurnTimeoutNotice({ doors }: { doors: DoorsView }) {
  const [isSoundOn] = useSoundSetting();
  const isSoundOnRef = useRef(isSoundOn);
  isSoundOnRef.current = isSoundOn;
  const seen = useRef(doors.turnTimeoutCount);
  const [shown, setShown] = useState(0);
  useEffect(() => {
    if (doors.turnTimeoutCount <= seen.current) {
      seen.current = doors.turnTimeoutCount;
      return;
    }
    seen.current = doors.turnTimeoutCount;
    setShown((n) => n + 1);
    if (isSoundOnRef.current) playChime();
  }, [doors.turnTimeoutCount]);
  useEffect(() => {
    if (shown === 0) return;
    const timer = window.setTimeout(() => setShown(0), TIME_UP_NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [shown]);
  return (
    <AnimatePresence>
      {shown > 0 && (
        <m.div
          key={shown}
          className="notice time-up-notice"
          role="status"
          initial={{ opacity: 0, x: -20 }}
          animate={{ opacity: 1, x: 0 }}
          exit={{ opacity: 0 }}
        >
          手番の時間切れ。質問回数を1つ使いました
        </m.div>
      )}
    </AnimatePresence>
  );
}
