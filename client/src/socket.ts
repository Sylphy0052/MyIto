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
// storage の操作は1回ずつ例外を受ける。片方 (設定で sessionStorage だけ塞がれた環境など) が使えなくても、もう片方は使う。
// 保存できなくても入室は続ける (自動再入室ができないだけ)
type StorageKind = 'session' | 'local';
function storageOf(kind: StorageKind): Storage {
  return kind === 'session' ? sessionStorage : localStorage;
}
function readItem(kind: StorageKind, key: string): string | null {
  try {
    return storageOf(kind).getItem(key);
  } catch {
    return null;
  }
}
function writeItem(kind: StorageKind, key: string, value: string): void {
  try {
    storageOf(kind).setItem(key, value);
  } catch {
    // 書けないときは何もしない
  }
}
function removeItem(kind: StorageKind, key: string): void {
  try {
    storageOf(kind).removeItem(key);
  } catch {
    // 消せないときは何もしない
  }
}

function parseSession(raw: string | null): Session | null {
  if (!raw) return null;
  try {
    const s = JSON.parse(raw) as Partial<Session>;
    return s.code && s.token && s.name ? { code: s.code, token: s.token, name: s.name } : null;
  } catch {
    return null;
  }
}

export function loadSession(): Session | null {
  const own = parseSession(readItem('session', SESSION_KEY));
  if (own) return own;
  // 退室したタブは、別のタブの席の控えへ入り直さない
  if (readItem('session', LEFT_KEY)) return null;
  // 控えから戻ったら、このタブの席として固定する (後で別のタブが控えを書き換えても、このタブの席は変わらない)
  const fallback = parseSession(readItem('local', SESSION_KEY));
  if (fallback) writeItem('session', SESSION_KEY, JSON.stringify(fallback));
  return fallback;
}

export function saveSession(s: Session): void {
  const raw = JSON.stringify(s);
  writeItem('session', SESSION_KEY, raw);
  removeItem('session', LEFT_KEY);
  writeItem('local', SESSION_KEY, raw);
}

export function clearSession(): void {
  const mine = loadSession();
  removeItem('session', SESSION_KEY);
  writeItem('session', LEFT_KEY, '1');
  // 控えは、このタブの席のものだけ消す (別のタブが後から入った席の控えは残す)
  if (mine && parseSession(readItem('local', SESSION_KEY))?.token === mine.token) removeItem('local', SESSION_KEY);
}
