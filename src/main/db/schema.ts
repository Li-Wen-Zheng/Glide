import type { DatabaseSync } from 'node:sqlite'
import { classifyMainCardKind } from '@core/text/cardKind'

/**
 * 建表语句与迁移。
 *
 * 用 PRAGMA user_version 做版本标记，按顺序补迁移，不引入迁移框架。
 * 新增表 = 追加一条迁移 + 把 SCHEMA_VERSION 加一，**不要改动已发布的迁移**，
 * 否则老用户的库不会被更新（他们的 user_version 已经越过了那一版）。
 */

export const SCHEMA_VERSION = 16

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
  sql?: string
  run?: (db: DatabaseSync) => void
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

/**
 * v9：欧路笔记的历史版本。
 *
 * 只在这里留"被覆盖掉的那一版"：欧路侧没有版本、没有撤销，而我们已经能改
 * 别人写过的笔记了，一次误覆盖就是不可逆的。每词只留最近 20 版（写入时顺手裁剪），
 * 不做 UI 列表——弹窗只提供"撤销上一次覆盖"。
 *
 * D88 删掉欧路整合后这张表不再写入；迁移原样保留（已发布的迁移不改），
 * 老库继续留着那几行历史，新库建了也是空表。
 */
const V9 = `
CREATE TABLE IF NOT EXISTS eudic_note_history (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  word     TEXT NOT NULL,
  note     TEXT NOT NULL,
  saved_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_eudic_note_history
  ON eudic_note_history(word, saved_at DESC);
`

/**
 * v10：复习系统（docs/15 P0–P5）。
 *
 * cards = 卡片内容（三行），cards_srs = 调度状态（与内容解耦，换算法不迁业务数据），
 * card_reviews = 复习流水（可回滚），card_contexts = 同词多语境（docs/15 §8.4 轮换）。
 *
 * 两处对 docs/15 §9.2 的补充，理由见 docs/11 对应 ADR：
 *   1. card_reviews 多一列 before_state（JSON）——§6 的「← 撤销」要求误按可救，
 *      §9.2 的 interval_before/after 不够还原 difficulty/reps/step，存整行快照最稳；
 *   2. card_contexts 是 §9.2 未画出的第 4 张表（§8.4 多语境轮换需要 ≥2 个 context；
 *      §8.1「更新语境」是往这里追加，旧语境不清掉）。
 *
 * **注意 idx_cards_dedupe 的语义**：SQLite 唯一索引里 NULL 互不相等，
 * 早期从欧路导入的卡（book_id IS NULL）靠它挡不住重复，仓库仍走「先查后插」（findDuplicate）。
 * 导入器本身已删除（docs/11 D79），这里保留口径只是为了不让历史数据出错。
 */
const V10 = `
CREATE TABLE IF NOT EXISTS cards (
  id                   TEXT PRIMARY KEY,
  kind                 TEXT NOT NULL,
  surface              TEXT NOT NULL,
  lemma                TEXT,
  gloss                TEXT NOT NULL DEFAULT '',
  context              TEXT NOT NULL,
  context_translation  TEXT NOT NULL DEFAULT '',
  context_before       TEXT,
  context_after        TEXT,
  hit_start            INTEGER NOT NULL DEFAULT 0,
  hit_end              INTEGER NOT NULL DEFAULT 0,
  book_id              TEXT REFERENCES books(id) ON DELETE SET NULL,
  cfi                  TEXT,
  chapter_label        TEXT NOT NULL DEFAULT '',
  gloss_source         TEXT NOT NULL DEFAULT 'ai',
  created_at           INTEGER NOT NULL,
  updated_at           INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_cards_dedupe
  ON cards(book_id, kind, lemma) WHERE kind IN ('word','phrase');
CREATE INDEX IF NOT EXISTS idx_cards_book ON cards(book_id, created_at);
CREATE INDEX IF NOT EXISTS idx_cards_lemma ON cards(lemma) WHERE kind IN ('word','phrase');

CREATE TABLE IF NOT EXISTS cards_srs (
  card_id         TEXT PRIMARY KEY REFERENCES cards(id) ON DELETE CASCADE,
  queue           TEXT NOT NULL DEFAULT 'main',
  state           INTEGER NOT NULL DEFAULT 0,
  due             INTEGER NOT NULL,
  stability       REAL,
  stability_fast  REAL,
  difficulty      REAL,
  reps            INTEGER NOT NULL DEFAULT 0,
  lapses          INTEGER NOT NULL DEFAULT 0,
  step            INTEGER NOT NULL DEFAULT 0,
  mastered        INTEGER NOT NULL DEFAULT 0,
  last_review     INTEGER,
  updated_at      INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_srs_due ON cards_srs(queue, mastered, due);

CREATE TABLE IF NOT EXISTS card_reviews (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  card_id           TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  reviewed_at       INTEGER NOT NULL,
  raw_grade         INTEGER NOT NULL,
  grade             INTEGER NOT NULL,
  reveal_stage      INTEGER NOT NULL DEFAULT 1,
  elapsed_ms        INTEGER,
  interval_before   INTEGER,
  interval_after    INTEGER,
  stability_before  REAL,
  stability_after   REAL,
  before_state      TEXT
);
CREATE INDEX IF NOT EXISTS idx_reviews_card ON card_reviews(card_id, reviewed_at);
CREATE INDEX IF NOT EXISTS idx_reviews_time ON card_reviews(reviewed_at);

CREATE TABLE IF NOT EXISTS card_contexts (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  card_id             TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  context             TEXT NOT NULL,
  context_translation TEXT NOT NULL DEFAULT '',
  cfi                 TEXT,
  chapter_label       TEXT NOT NULL DEFAULT '',
  hit_start           INTEGER NOT NULL DEFAULT 0,
  hit_end             INTEGER NOT NULL DEFAULT 0,
  created_at          INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_card_contexts ON card_contexts(card_id, id);
`

/**
 * v11：书架自定义拖拽排序序号。
 *
 * 未排过序的书（含新导入）保持 NULL，自定义视图下新书置顶、其余按 sort_order 升序。
 */
const V11 = `
ALTER TABLE books ADD COLUMN sort_order INTEGER;
`

/**
 * v12：修正历史卡片的单词 / 词组分类。
 *
 * 早期导入或建卡时把包含 2 个及以上单词的短语（如 `a yard across`、`act as`）标成了 `word`；
 * 这里按与建卡相同的 `classifyMainCardKind` 规则统一归类（只调整主队列 word ↔ phrase，
 * 不动 sentence，也不触发 idx_cards_dedupe 唯一索引冲突）。
 */
function migrateCardKindsV12(db: DatabaseSync): void {
  const rows = db
    .prepare("SELECT id, kind, surface, lemma, book_id FROM cards WHERE kind IN ('word', 'phrase')")
    .all() as unknown as Array<{
    id: string
    kind: string
    surface: string
    lemma: string | null
    book_id: string | null
  }>
  if (!rows.length) return

  const checkDup = db.prepare(
    'SELECT 1 FROM cards WHERE book_id = ? AND kind = ? AND lemma = ? AND id <> ? LIMIT 1'
  )
  const updateKind = db.prepare('UPDATE cards SET kind = ? WHERE id = ?')

  for (const row of rows) {
    const expected = classifyMainCardKind(row.surface)
    if (expected === row.kind) continue
    if (row.book_id !== null && row.lemma) {
      const dup = checkDup.get(row.book_id, expected, row.lemma, row.id)
      if (dup) continue
    }
    updateKind.run(expected, row.id)
  }
}

/**
 * v13：主队列每日分数线状态（daily_score / daily_date）。
 *
 * 每张词卡每天累计分数（Again 清零，Hard +1 / Good +2 / Easy +3），
 * 达到阈值当天才彻底毕业离队，未过线前当天后续继续复习。
 */
const V13 = `
ALTER TABLE cards_srs ADD COLUMN daily_score INTEGER NOT NULL DEFAULT 0;
ALTER TABLE cards_srs ADD COLUMN daily_date TEXT;
`

/**
 * v14：按阅读分段记录的阅读时长（reading_sessions）。
 *
 * day 为开始阅读那一刻的本地日期（YYYY-MM-DD），跨零点整段算开始那天。
 * 通过 session id 幂等 upsert，心跳与卸载补写都不会重复叠加。
 */
const V14 = `
CREATE TABLE IF NOT EXISTS reading_sessions (
  id               TEXT PRIMARY KEY,
  book_id          TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  day              TEXT NOT NULL,
  started_at       INTEGER NOT NULL,
  ended_at         INTEGER NOT NULL,
  duration_seconds INTEGER NOT NULL DEFAULT 0,
  cross_midnight   INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_reading_sessions_book_day
  ON reading_sessions(book_id, day);
CREATE INDEX IF NOT EXISTS idx_reading_sessions_day
  ON reading_sessions(day);
`

/** v15：书架分组（book_groups 表 + books.group_id 外键，删除分组只解除关联不删书） */
const V15 = `
CREATE TABLE IF NOT EXISTS book_groups (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  sort_order INTEGER,
  created_at INTEGER NOT NULL
);
ALTER TABLE books ADD COLUMN group_id TEXT REFERENCES book_groups(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_books_group ON books(group_id);
`

/** v16：书签粒度（page 整页 / sentence 精确到句末；已有书签默认 page） */
const V16 = `
ALTER TABLE bookmarks ADD COLUMN scope TEXT NOT NULL DEFAULT 'page';
`

export const MIGRATIONS: Migration[] = [
  { version: 1, sql: V1 },
  { version: 2, sql: V2 },
  { version: 3, sql: V3 },
  { version: 4, sql: V4 },
  { version: 5, sql: V5 },
  { version: 6, sql: V6 },
  { version: 7, sql: V7 },
  { version: 8, sql: V8 },
  { version: 9, sql: V9 },
  { version: 10, sql: V10 },
  { version: 11, sql: V11 },
  { version: 12, run: migrateCardKindsV12 },
  { version: 13, sql: V13 },
  { version: 14, sql: V14 },
  { version: 15, sql: V15 },
  { version: 16, sql: V16 }
]
