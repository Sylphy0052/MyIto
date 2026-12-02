import { appendFileSync, mkdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

/**
 * 遊んだ内容を JSONL (1行1イベント) で追記する記録係。
 * 環境変数 GAME_LOG_DIR が空のときは何もしない。書けなくてもゲームは止めない (同じ警告は1分に1回まで)
 */

const WARN_INTERVAL_MS = 60_000;
const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
/** 1つの文字列の長さの上限。クライアントが送る任意の長文で1行が膨らまないように切る */
const MAX_STRING_CHARS = 4_000;
/** 1日分のファイルの大きさの上限。超えたらその日は書かない (荒らしでディスクを埋められないように) */
const MAX_FILE_BYTES = 256 * 1024 * 1024;

export type LogFields = Record<string, unknown>;

let lastWarnAt = 0;
/** 間引いて出さなかった警告の数。次に出す警告に添え、散発の失敗も数で分かるようにする */
let suppressedWarns = 0;
let preparedDir: string | null = null;
/** 書き込み中のファイルと、その大きさ (バイト) */
let currentFile = '';
let currentBytes = 0;

function clipLong(_key: string, value: unknown): unknown {
  return typeof value === 'string' && value.length > MAX_STRING_CHARS
    ? `${value.slice(0, MAX_STRING_CHARS)}…(省略 ${value.length - MAX_STRING_CHARS}字)`
    : value;
}

function sizeOf(file: string): number {
  try {
    return statSync(file).size;
  } catch (e) {
    // まだ無いファイルだけ 0 とし、読めない理由が他にあれば上限判定をすり抜けないよう投げる
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return 0;
    throw e;
  }
}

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

/** 記録まわりの失敗を出す。broadcast のたびに同じ失敗を連発しないよう、1分に1回に間引く */
export function warnGameLog(what: string, e: unknown): void {
  const now = Date.now();
  if (now - lastWarnAt < WARN_INTERVAL_MS) {
    suppressedWarns++;
    return;
  }
  lastWarnAt = now;
  const skipped = suppressedWarns > 0 ? ` (前の警告の後に${suppressedWarns}件を省略)` : '';
  suppressedWarns = 0;
  console.error(`[gameLog] ${what}${skipped}:`, e instanceof Error ? e.message : String(e));
}

function warn(e: unknown): void {
  warnGameLog('記録を書けませんでした', e);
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
    const line = `${JSON.stringify(Object.assign({ ...head }, fields, head), clipLong)}\n`;
    const file = join(dir, `game-${jstDate(now)}.jsonl`);
    if (file !== currentFile) {
      // sizeOf が投げたら currentFile を変えず、次の呼出で測り直す
      currentBytes = sizeOf(file);
      currentFile = file;
    }
    const bytes = Buffer.byteLength(line);
    if (currentBytes + bytes > MAX_FILE_BYTES) {
      warn(new Error(`1日分の上限 (${MAX_FILE_BYTES}バイト) に達したので、この日は書きません`));
      return;
    }
    // プレイヤー名と文章が入るので、所有者だけが読めるようにする
    appendFileSync(file, line, { mode: 0o600 });
    currentBytes += bytes;
  } catch (e) {
    // 置き場所が消えたときだけ作り直す。権限やディスク満杯では毎回 mkdir しても直らない
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') preparedDir = null;
    warn(e);
  }
}
