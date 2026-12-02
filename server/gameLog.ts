import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * 遊んだ内容を JSONL (1行1イベント) で追記する記録係。
 * 環境変数 GAME_LOG_DIR が空のときは何もしない。書けなくてもゲームは止めない (同じ警告は1分に1回まで)
 */

const WARN_INTERVAL_MS = 60_000;
const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

export type LogFields = Record<string, unknown>;

let lastWarnAt = 0;
let preparedDir: string | null = null;

/** 記録先。呼出のたびに読む (loadEnv より先に import されても取り違えない) */
function logDir(): string {
  return (process.env.GAME_LOG_DIR ?? '').trim();
}

export function isGameLogEnabled(): boolean {
  return logDir() !== '';
}

/** JST の日付 (YYYY-MM-DD)。日をまたいだら次のファイルへ書く */
function jstDate(now: number): string {
  return new Date(now + JST_OFFSET_MS).toISOString().slice(0, 10);
}

function warn(e: unknown): void {
  const now = Date.now();
  if (now - lastWarnAt < WARN_INTERVAL_MS) return;
  lastWarnAt = now;
  console.error('[gameLog] 記録を書けませんでした:', e instanceof Error ? e.message : String(e));
}

/**
 * 1イベントを1行で追記する。room はルームコード (部屋に属さないイベントは undefined)。
 * fields の undefined は JSON に出ない。共通項目 (t, room, ev) は fields で上書きできない
 */
export function gameLog(ev: string, room: string | undefined, fields: LogFields = {}): void {
  const dir = logDir();
  if (!dir) return;
  try {
    const now = Date.now();
    if (preparedDir !== dir) {
      mkdirSync(dir, { recursive: true });
      preparedDir = dir;
    }
    // t, room, ev を行の先頭に並べ、fields に同名の項目があっても共通項目を優先する
    const head = { t: new Date(now).toISOString(), room, ev };
    const line = `${JSON.stringify(Object.assign({ ...head }, fields, head))}\n`;
    appendFileSync(join(dir, `game-${jstDate(now)}.jsonl`), line);
  } catch (e) {
    preparedDir = null;
    warn(e);
  }
}
