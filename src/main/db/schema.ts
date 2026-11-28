/**
 * 建表语句与迁移。
 *
 * 用 PRAGMA user_version 做版本标记，按顺序补迁移，不引入迁移框架。
 * 新增表 = 追加一条迁移 + 把 SCHEMA_VERSION 加一，**不要改动已发布的迁移**，
 * 否则老用户的库不会被更新（他们的 user_version 已经越过了那一版）。
 */

export const SCHEMA_VERSION = 2

/** v1：书、进度、设置 */
const V1 = `
CREATE TABLE IF NOT EXISTS books (
  id             TEXT PRIMARY KEY,
  title          TEXT NOT NULL,
  author         TEXT,
  language       TEXT,
  format         TEXT NOT NULL,
  file_hash      TEXT NOT NULL UNIQUE,
  file_path      TEXT NOT NULL,
  file_size      INTEGER NOT NULL DEFAULT 0,
  cover_path     TEXT,
  publisher      TEXT,
  description    TEXT,
  added_at       INTEGER NOT NULL,
  last_opened_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_books_added ON books(added_at DESC);

CREATE TABLE IF NOT EXISTS reading_progress (
  book_id     TEXT PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
  cfi         TEXT,
  fraction    REAL NOT NULL DEFAULT 0,
  updated_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
`

/** v2：AI 回答缓存与用量 */
const V2 = `
CREATE TABLE IF NOT EXISTS ai_requests (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  prompt_hash   TEXT NOT NULL UNIQUE,
  book_id       TEXT,
  cfi           TEXT,
  template_id   TEXT,
  model         TEXT NOT NULL,
  response_text TEXT,
  input_tokens  INTEGER,
  output_tokens INTEGER,
  latency_ms    INTEGER,
  created_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ai_book ON ai_requests(book_id, cfi);
`

export interface Migration {
  version: number
  sql: string
}

export const MIGRATIONS: Migration[] = [
  { version: 1, sql: V1 },
  { version: 2, sql: V2 }
]
