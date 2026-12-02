import { io, type Socket } from 'socket.io-client';
import type { AckResult, ClientEventName, ClientEventPayloads, ClientToServerEvents, ServerToClientEvents } from '../../shared/types';

export const socket: Socket<ServerToClientEvents, ClientToServerEvents> = io();

export function send<E extends ClientEventName>(
  event: E,
  payload: ClientEventPayloads[E] = {} as ClientEventPayloads[E],
): Promise<AckResult> {
  return new Promise((resolve) => {
    (socket.timeout(10_000) as unknown as { emit: (e: string, p: unknown, cb: (err: Error | null, res: AckResult) => void) => void }).emit(
      event,
      payload,
      (err: Error | null, res: AckResult) => {
        resolve(err ? { ok: false, error: '通信がタイムアウトしました', retry: true } : res);
      },
    );
  });
}

export interface Session {
  code: string;
  /** 再入室用の秘密トークン */
  token: string;
  name: string;
}

const SESSION_KEY = 'ito:session';
/** このタブで退室した印 (sessionStorage) */
const LEFT_KEY = 'ito:session-left';

// 席はタブごとに sessionStorage で持つ。localStorage は、タブを閉じて開き直したときに最後の席へ戻るための控え。
// localStorage だけだと全タブが1つの席を共有し、別の席に入ったタブの token で他のタブが再接続して席を取り違える
function parseSession(raw: string | null): Session | null {
  if (!raw) return null;
  const s = JSON.parse(raw) as Partial<Session>;
  return s.code && s.token && s.name ? { code: s.code, token: s.token, name: s.name } : null;
}

export function loadSession(): Session | null {
  try {
    const own = parseSession(sessionStorage.getItem(SESSION_KEY));
    if (own) return own;
    // 退室したタブは、別のタブの席の控えへ入り直さない
    if (sessionStorage.getItem(LEFT_KEY)) return null;
    // 控えから戻ったら、このタブの席として固定する (後で別のタブが控えを書き換えても、このタブの席は変わらない)
    const fallback = parseSession(localStorage.getItem(SESSION_KEY));
    if (fallback) sessionStorage.setItem(SESSION_KEY, JSON.stringify(fallback));
    return fallback;
  } catch {
    return null;
  }
}

export function saveSession(s: Session): void {
  try {
    const raw = JSON.stringify(s);
    sessionStorage.setItem(SESSION_KEY, raw);
    sessionStorage.removeItem(LEFT_KEY);
    localStorage.setItem(SESSION_KEY, raw);
  } catch {
    // 保存できなくても入室は続ける (自動再入室ができないだけ)
  }
}

export function clearSession(): void {
  try {
    const mine = loadSession();
    sessionStorage.removeItem(SESSION_KEY);
    sessionStorage.setItem(LEFT_KEY, '1');
    // 控えは、このタブの席のものだけ消す (別のタブが後から入った席の控えは残す)
    if (mine && parseSession(localStorage.getItem(SESSION_KEY))?.token === mine.token) localStorage.removeItem(SESSION_KEY);
  } catch {
    // 読めない・消せないときは何もしない
  }
}
