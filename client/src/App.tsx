import { useCallback, useEffect, useRef, useState } from 'react';
import type { ClientEventName, ClientEventPayloads, IdleCloseNotice, RoomView, ShutdownNotice } from '../../shared/types';
import { AnimatePresence, m, useIsPresent, type HTMLMotionProps } from 'motion/react';
import { clearSession, loadSession, saveSession, send, socket } from './socket';
import { Entry } from './Entry';
import { RoomScreen } from './RoomScreen';
import { BGM_VOLUMES, BGM_VOLUME_LABEL, bgmCategoryFor, useBgm, useBgmVolume, type BgmVolume } from './bgm';

// 背景にゆっくり漂うカードの影。位置・大きさ・周期は固定値で、描画ごとに変わらないようにする
const BACKDROP_CARDS = [
  { left: '6%', size: 64, duration: 26, delay: 0 },
  { left: '22%', size: 44, duration: 32, delay: -8 },
  { left: '41%', size: 72, duration: 38, delay: -20 },
  { left: '63%', size: 52, duration: 29, delay: -4 },
  { left: '80%', size: 68, duration: 35, delay: -15 },
  { left: '92%', size: 40, duration: 24, delay: -11 },
];
// トランプに近いカードの縦横比
const CARD_ASPECT = 1.4;
// 再接続ボタンを押してから、join を人の操作として数えてもらえる時間
const MANUAL_REJOIN_WINDOW_MS = 60_000;

function Backdrop() {
  return (
    <div className="backdrop" aria-hidden="true">
      {/* BACKDROP_CARDSは固定配列で、leftはカードごとに重ならないのでkeyに使う */}
      {BACKDROP_CARDS.map((c) => (
        <span
          key={c.left}
          className="backdrop-card"
          style={{
            left: c.left,
            width: c.size,
            height: c.size * CARD_ASPECT,
            animationDuration: `${c.duration}s`,
            animationDelay: `${c.delay}s`,
          }}
        />
      ))}
    </div>
  );
}

// 画面の切り替えで退場中の画面は、見えている間も操作できないようにする (二重の入室や離席後の操作を防ぐ)
function ScreenPanel(props: HTMLMotionProps<'div'>) {
  const isPresent = useIsPresent();
  return <m.div {...props} inert={!isPresent} />;
}

export function App() {
  const [view, setView] = useState<RoomView | null>(null);
  const [error, setError] = useState('');
  // 同じ文言のエラーが続いてもトーストを出し直すための連番
  const [errorSeq, setErrorSeq] = useState(0);
  const [connected, setConnected] = useState(socket.connected);
  // サーバの終了告知を受けたか。再接続しても消さず、次に入室したときに消す
  const [shutdownNotified, setShutdownNotified] = useState(false);
  // 放置でサーバに切られたときの告知。自動再接続しないので再接続ボタンを出す。接続し直したら消す
  const [idleClosed, setIdleClosed] = useState<IdleCloseNotice | null>(null);
  // 再接続ボタンを押した時刻。押してから一定時間内の join だけ manual を付け、サーバに人の操作として数えてもらう
  // (接続に失敗し続けた後の、ずっと後の自動再接続まで操作として数えないように期限を付ける)
  const manualRejoinAt = useRef(0);
  const errorTimer = useRef<number | undefined>(undefined);
  const [bgmVolume, setBgmVolume] = useBgmVolume();
  useBgm(bgmCategoryFor(view), bgmVolume);

  useEffect(() => () => window.clearTimeout(errorTimer.current), []);

  const showError = useCallback((msg: string) => {
    setError(msg);
    setErrorSeq((n) => n + 1);
    window.clearTimeout(errorTimer.current);
    errorTimer.current = window.setTimeout(() => setError(''), 4000);
  }, []);

  useEffect(() => {
    // 新しい rejoin を始めたら、古い join の結果と再試行タイマーは捨てる
    let generation = 0;
    let retryTimer: number | undefined;
    const rejoin = async () => {
      setConnected(true);
      setIdleClosed(null);
      window.clearTimeout(retryTimer);
      const s = loadSession();
      if (!s) return;
      const current = ++generation;
      const manual = Date.now() - manualRejoinAt.current < MANUAL_REJOIN_WINDOW_MS;
      const res = await send('join', { code: s.code, name: s.name, token: s.token, manual });
      if (current !== generation) return;
      if (res.ok || !res.retry) manualRejoinAt.current = 0;
      if (res.ok) return;
      showError(res.error);
      // 一時的な失敗はセッションを残して再試行し、サーバが断ったとき (ルームや席が無い) だけ捨てる
      if (res.retry) {
        if (socket.connected) retryTimer = window.setTimeout(() => void rejoin(), 3000);
      } else {
        clearSession();
        setView(null);
      }
    };
    const onDisconnect = () => setConnected(false);
    const onShutdown = (_notice: ShutdownNotice) => setShutdownNotified(true);
    // 告知を受けたら自分から切る。サーバが切るまでの1秒の間に操作したり、まだつながっているソケットで再接続ボタンを押したりできないようにする
    const onIdleClose = (notice: IdleCloseNotice) => {
      // 進行中の join の結果と再試行は捨てる (切った後に告知を消して「接続中」に戻さないように)
      generation += 1;
      window.clearTimeout(retryTimer);
      setIdleClosed(notice);
      socket.disconnect();
    };
    // 同じ席へ別のソケットが入ったときの生存確認。すぐ応答して、サーバに閉じられないようにする
    const onSeatProbe = (ack: () => void) => ack();
    socket.on('connect', rejoin);
    socket.on('disconnect', onDisconnect);
    socket.on('state', setView);
    socket.on('shutdown', onShutdown);
    socket.on('idle-close', onIdleClose);
    socket.on('seat:probe', onSeatProbe);
    if (socket.connected) void rejoin();
    return () => {
      generation += 1;
      window.clearTimeout(retryTimer);
      socket.off('connect', rejoin);
      socket.off('disconnect', onDisconnect);
      socket.off('state', setView);
      socket.off('shutdown', onShutdown);
      socket.off('idle-close', onIdleClose);
      socket.off('seat:probe', onSeatProbe);
    };
  }, [showError]);

  const enterRoom = async (name: string, code: string | null, key?: string) => {
    const res = code ? await send('join', { code, name, key }) : await send('create', { name });
    if (!res.ok) return showError(res.error);
    saveSession({ code: res.code!, token: res.token!, name });
    setShutdownNotified(false);
  };

  /** 放置で切られた後の再接続。告知を消して「再接続しています」のバナーへ切り替え、つながったら rejoin が同じ席へ戻す */
  const reconnect = () => {
    manualRejoinAt.current = Date.now();
    setIdleClosed(null);
    socket.connect();
  };

  const leave = async () => {
    await send('leave');
    clearSession();
    setView(null);
  };

  /** ゲーム操作を送り、失敗したらエラーを表示する */
  const act = useCallback(
    async <E extends ClientEventName>(event: E, payload: ClientEventPayloads[E] = {} as ClientEventPayloads[E]) => {
      const res = await send(event, payload);
      if (!res.ok) showError(res.error);
      return res.ok;
    },
    [showError],
  );

  return (
    <div className="app">
      <Backdrop />
      <label className="bgm-volume">
        BGM
        <select value={bgmVolume} onChange={(e) => setBgmVolume(e.target.value as BgmVolume)}>
          {BGM_VOLUMES.map((v) => (
            <option key={v} value={v}>
              {BGM_VOLUME_LABEL[v]}
            </option>
          ))}
        </select>
      </label>
      {idleClosed && (
        <div className="shutdown-notice idle-notice" role="alert">
          {idleClosed.idleMin}分のあいだ操作が無かったため、接続を切りました。
          <button className="small" onClick={reconnect}>
            再接続
          </button>
        </div>
      )}
      {shutdownNotified && (
        <div className="shutdown-notice" role="alert">
          サーバが再起動します。まもなく切断され、ルームは消えます。数分後にもう一度入室してください。
        </div>
      )}
      <AnimatePresence>
        {!connected && !idleClosed && (
          <m.div
            key="banner"
            className="banner"
            role="status"
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={{ opacity: 0, height: 0 }}
          >
            サーバに再接続しています...
          </m.div>
        )}
      </AnimatePresence>
      <AnimatePresence>
        {error && (
          <m.div
            key={errorSeq}
            className="toast"
            role="alert"
            // .toastはCSSのtranslateX(-50%)で中央に置いている。motionがtransformを上書きするので、xに同じ-50%を渡し、その周りで左右に揺らす
            initial={{ opacity: 0, y: -24, x: '-50%', scale: 0.9 }}
            animate={{ opacity: 1, y: 0, x: ['-50%', '-52%', '-48%', '-50%'], scale: 1 }}
            exit={{ opacity: 0, y: -24, x: '-50%' }}
            transition={{ type: 'spring', stiffness: 400, damping: 24, x: { duration: 0.3, delay: 0.15 } }}
          >
            {error}
          </m.div>
        )}
      </AnimatePresence>
      <AnimatePresence mode="wait">
        {view ? (
          <ScreenPanel key="room" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
            <RoomScreen view={view} act={act} onLeave={leave} connected={connected} />
          </ScreenPanel>
        ) : (
          <ScreenPanel key="entry" exit={{ opacity: 0, scale: 0.96, transition: { duration: 0.2 } }}>
            <Entry onEnter={enterRoom} />
          </ScreenPanel>
        )}
      </AnimatePresence>
    </div>
  );
}
