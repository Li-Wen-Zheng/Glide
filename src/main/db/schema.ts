/**
 * 建表语句与迁移。
 *
 * 用 PRAGMA user_version 做版本标记，按顺序补迁移，不引入迁移框架。
 * 新增表 = 追加一条迁移 + 把 SCHEMA_VERSION 加一，**不要改动已发布的迁移**，
 * 否则老用户的库不会被更新（他们的 user_version 已经越过了那一版）。
 */

export const SCHEMA_VERSION = 8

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

/**
 * v7：书签。
 *
 * 和高亮的区别：一个位置只有一条书签，位置用进度那套 CFI（`relocate` 里拿到的），
 * 不需要 quote/prefix 做模糊校验；`fraction` 存一份是为了排序和显示百分比。
 */
const V7 = `
CREATE TABLE IF NOT EXISTS bookmarks (
  id            TEXT PRIMARY KEY,
  book_id       TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  cfi           TEXT NOT NULL,
  fraction      REAL NOT NULL DEFAULT 0,
  chapter_index INTEGER NOT NULL DEFAULT 0,
  chapter_label TEXT NOT NULL DEFAULT '',
  excerpt       TEXT NOT NULL DEFAULT '',
  note          TEXT NOT NULL DEFAULT '',
  color         TEXT NOT NULL DEFAULT 'amber',
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_bookmarks_book ON bookmarks(book_id, fraction);
`

/**
 * v8：笔记的显示样式 + 锚点去重。
 *
 * 三件事按顺序做：
 *   1. 加 style 列：老数据一律 'underline'（和界面/契约里的默认样式一致）；
 *   2. 按 (book_id, cfi_start, cfi_end) 去重：同一个位置只留一条，
 *      保留优先级是「有笔记文本 > updated_at 新 > created_at 新」——
 *      即先保 kind='note' 且 note 非空的（用户写过字的那条），同类里再保最新的。
 *      窗口函数 ROW_NUMBER() 按锚点分组编号，只删编号 > 1 的；
 *   3. 建唯一索引，把「一个位置只有一条」变成库层约束。
 *
 * **去重必须放在建唯一索引之前**：老库里同一锚点可能已经存在多条（旧版
 * insertHighlight 不是幂等的），直接 CREATE UNIQUE INDEX 会因 UNIQUE constraint
 * failed 抛错；迁移跑在 connection.ts 的单个事务里，这里抛错会 ROLLBACK 并让
 * getDb() 失败，整个 App 起不来。反过来，去重 SQL 本身不依赖索引，先跑没有代价。
 */
const V8 = `
ALTER TABLE highlights ADD COLUMN style TEXT NOT NULL DEFAULT 'underline';

DELETE FROM highlights
 WHERE id IN (
   SELECT id FROM (
     SELECT id,
            ROW_NUMBER() OVER (
              PARTITION BY book_id, cfi_start, cfi_end
              ORDER BY CASE WHEN kind = 'note' AND note <> '' THEN 0 ELSE 1 END,
                       updated_at DESC,
                       created_at DESC
            ) AS rn
       FROM highlights
   )
   WHERE rn > 1
 );

CREATE UNIQUE INDEX IF NOT EXISTS idx_highlights_anchor
  ON highlights(book_id, cfi_start, cfi_end);
`

export const MIGRATIONS: Migration[] = [
  { version: 1, sql: V1 },
  { version: 2, sql: V2 },
  { version: 3, sql: V3 },
  { version: 4, sql: V4 },
  { version: 5, sql: V5 },
  { version: 6, sql: V6 },
  { version: 7, sql: V7 },
  { version: 8, sql: V8 }
]
