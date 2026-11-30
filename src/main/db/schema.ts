/**
 * 建表语句与迁移。
 *
 * 用 PRAGMA user_version 做版本标记，按顺序补迁移，不引入迁移框架。
 * 新增表 = 追加一条迁移 + 把 SCHEMA_VERSION 加一，**不要改动已发布的迁移**，
 * 否则老用户的库不会被更新（他们的 user_version 已经越过了那一版）。
 */

export const SCHEMA_VERSION = 6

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

/** v3：生词本与复习（FSRS） */
const V3 = `
CREATE TABLE IF NOT EXISTS vocab_words (
  id             TEXT PRIMARY KEY,
  term           TEXT NOT NULL,
  term_hash      TEXT NOT NULL UNIQUE,
  definition     TEXT,
  sentence       TEXT,
  context_before TEXT,
  context_after  TEXT,
  book_id        TEXT,
  book_title     TEXT,
  cfi            TEXT,
  source         TEXT NOT NULL DEFAULT 'ai',
  note           TEXT,
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_vocab_created ON vocab_words(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_vocab_book ON vocab_words(book_id);

-- 与 ts-fsrs 的 Card 一一对应，字段名保持库风格
CREATE TABLE IF NOT EXISTS vocab_reviews (
  word_id         TEXT PRIMARY KEY REFERENCES vocab_words(id) ON DELETE CASCADE,
  due_at          INTEGER NOT NULL,
  stability       REAL NOT NULL DEFAULT 0,
  difficulty      REAL NOT NULL DEFAULT 0,
  scheduled_days  INTEGER NOT NULL DEFAULT 0,
  learning_steps  INTEGER NOT NULL DEFAULT 0,
  reps            INTEGER NOT NULL DEFAULT 0,
  lapses          INTEGER NOT NULL DEFAULT 0,
  state           INTEGER NOT NULL DEFAULT 0,
  last_review_at  INTEGER
);
CREATE INDEX IF NOT EXISTS idx_review_due ON vocab_reviews(due_at);

-- 复习流水，只增不改，用来算"今天复习了几次"
CREATE TABLE IF NOT EXISTS review_logs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  word_id     TEXT NOT NULL,
  rating      INTEGER NOT NULL,
  state       INTEGER NOT NULL,
  due_at      INTEGER NOT NULL,
  reviewed_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_logs_time ON review_logs(reviewed_at);
`

export interface Migration {
  version: number
  sql: string
}

/** v4：每本书各自的排版 */
const V4 = `
CREATE TABLE IF NOT EXISTS book_styles (
  book_id    TEXT PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
  style      TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
`

/**
 * v5：删除生词本与复习（FSRS）。
 * V3 保持原样不动——已发布迁移改不得；这里再往前推一版把三张表拆掉。
 * 顺序按外键依赖：先流水、再卡片、最后词条。
 */
const V5 = `
DROP TABLE IF EXISTS review_logs;
DROP TABLE IF EXISTS vocab_reviews;
DROP TABLE IF EXISTS vocab_words;
`

/**
 * v6：高亮 / 笔记。
 *
 * 锚点按 W3C Web Annotation 的思路存：CFI 定位 + quote 校验 + 前后文；
 * 重排后 CFI 若漂了，用章内模糊搜索找回并把新 CFI 回写这一行。
 */
const V6 = `
CREATE TABLE IF NOT EXISTS highlights (
  id            TEXT PRIMARY KEY,
  book_id       TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  kind          TEXT NOT NULL DEFAULT 'highlight',
  color         TEXT NOT NULL DEFAULT 'amber',
  cfi_start     TEXT NOT NULL,
  cfi_end       TEXT NOT NULL,
  quote         TEXT NOT NULL,
  prefix        TEXT NOT NULL DEFAULT '',
  suffix        TEXT NOT NULL DEFAULT '',
  note          TEXT NOT NULL DEFAULT '',
  chapter_index INTEGER NOT NULL DEFAULT 0,
  chapter_label TEXT NOT NULL DEFAULT '',
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_highlights_book ON highlights(book_id, chapter_index, created_at);
`

export const MIGRATIONS: Migration[] = [
  { version: 1, sql: V1 },
  { version: 2, sql: V2 },
  { version: 3, sql: V3 },
  { version: 4, sql: V4 },
  { version: 5, sql: V5 },
  { version: 6, sql: V6 }
]
