/**
 * 建表语句与版本号。
 *
 * 用 PRAGMA user_version 做版本标记，而不是引入迁移框架：
 * M1 只有一次建表，等真的需要改结构时再按 001 → 002 的顺序补。
 */
export const SCHEMA_VERSION = 1

export const SCHEMA_SQL = `
-- 书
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

-- 阅读进度：一本书一行
CREATE TABLE IF NOT EXISTS reading_progress (
  book_id     TEXT PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
  cfi         TEXT,
  fraction    REAL NOT NULL DEFAULT 0,
  updated_at  INTEGER NOT NULL
);

-- 非敏感设置（JSON 字符串）
CREATE TABLE IF NOT EXISTS settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
`
