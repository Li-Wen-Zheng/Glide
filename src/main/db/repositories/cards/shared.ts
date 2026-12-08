import type {
  CardCatalogCard,
  CardCatalogGroupBy,
  CardCatalogKindFilter,
  CardCatalogStatusFilter,
  CardContextItem,
  CardQueue,
  ReviewCard,
  ReviewSrs
} from '@core/types'
import { DAILY_PASS_SCORE, localDateKey } from '@core/srs/grade'

export interface CardRow {
  id: string
  kind: string
  surface: string
  lemma: string | null
  gloss: string
  context: string
  context_translation: string
  context_before: string | null
  context_after: string | null
  hit_start: number
  hit_end: number
  book_id: string | null
  book_title?: string | null
  cfi: string | null
  chapter_label: string
  gloss_source: string
  created_at: number
  updated_at: number
}

export interface SrsRow {
  card_id: string
  queue: string
  state: number
  due: number
  stability: number | null
  stability_fast: number | null
  difficulty: number | null
  reps: number
  lapses: number
  step: number
  mastered: number
  last_review: number | null
  daily_score?: number
  daily_date?: string | null
  updated_at: number
}

export interface DueJoinRow extends CardRow {
  card_seq: number
  srs_queue: string
  srs_state: number
  srs_due: number
  srs_stability: number | null
  srs_difficulty: number | null
  srs_reps: number
  srs_lapses: number
  srs_step: number
  srs_mastered: number
  srs_last_review: number | null
  srs_daily_score: number
  srs_daily_date: string | null
}

export interface CardWithContexts {
  card: ReviewCard
  srs: ReviewSrs & { queue: CardQueue }
  contexts: CardContextItem[]
  /** SQLite rowid，用于在 created_at 相同时稳定判断插入先后 */
  seq?: number
}

export interface ReviewStatsRow {
  dueMain: number
  dueSentence: number
  total: number
  mastered: number
  untouched: number
  todayNew: number
  todayReviewed: number
  todayReadingSeconds: number
}

/** 建卡后异步回写的卡片内容（docs/15 §10.1 / §10.2：AI 只补第 1、3 行，不碰调度） */
export interface CardContentPatch {
  gloss?: string
  glossSource?: string
  contextTranslation?: string
  /** 若提供，只在该卡片主语境仍等于它时更新 cards 主行，并顺带补齐匹配的 card_contexts 空译文 */
  forContext?: string
}

/**
 * 总览的筛选条件。
 * `query` 已经在服务层 trim + 截断；这里只负责拼 SQL 与转义 LIKE 通配符。
 */
export interface CardCatalogFilter {
  query: string
  status: CardCatalogStatusFilter
  kind: CardCatalogKindFilter
  now: number
}

export interface CatalogRow {
  id: string
  surface: string
  gloss: string
  kind: string
  queue: string
  context: string
  context_translation: string
  hit_start: number
  hit_end: number
  book_id: string | null
  book_title: string | null
  cfi: string | null
  chapter_label: string
  due: number
  created_at: number
  reps: number
  stability: number | null
  mastered: number
  gloss_source: string
}

export const CARD_SELECT = `
  SELECT c.*, b.title AS book_title
    FROM cards c LEFT JOIN books b ON b.id = c.book_id`

/** cards_srs 的列带 srs_ 前缀，供「卡 + 调度」一次查齐的 JOIN 用 */
export const SRS_JOINED_COLUMNS = `
  s.card_id AS srs_card_id, s.queue AS srs_queue, s.state AS srs_state, s.due AS srs_due,
  s.stability AS srs_stability, s.stability_fast AS srs_stability_fast,
  s.difficulty AS srs_difficulty, s.reps AS srs_reps, s.lapses AS srs_lapses,
  s.step AS srs_step, s.mastered AS srs_mastered, s.last_review AS srs_last_review,
  s.daily_score AS srs_daily_score, s.daily_date AS srs_daily_date,
  s.updated_at AS srs_updated_at`

export const CATALOG_CARD_SELECT = `
  SELECT c.id, c.surface, c.gloss, c.kind, c.context, c.context_translation,
         c.hit_start, c.hit_end, c.book_id, c.cfi, c.chapter_label, c.created_at, c.gloss_source,
         s.queue, s.due, s.reps, s.stability, s.mastered, b.title AS book_title
    FROM cards c
    JOIN cards_srs s ON s.card_id = c.id
    LEFT JOIN books b ON b.id = c.book_id`

export const toCard = (row: CardRow): ReviewCard => ({
  id: row.id,
  kind: row.kind === 'phrase' || row.kind === 'sentence' ? row.kind : 'word',
  surface: row.surface,
  lemma: row.lemma,
  gloss: row.gloss,
  context: row.context,
  contextTranslation: row.context_translation,
  contextBefore: row.context_before,
  contextAfter: row.context_after,
  hitStart: row.hit_start,
  hitEnd: row.hit_end,
  bookId: row.book_id,
  bookTitle: row.book_title ?? null,
  cfi: row.cfi,
  chapterLabel: row.chapter_label,
  glossSource: row.gloss_source,
  createdAt: row.created_at,
  updatedAt: row.updated_at
})

export const toSrs = (row: SrsRow): ReviewSrs & { queue: CardQueue } => ({
  state: row.state,
  due: row.due,
  stability: row.stability,
  difficulty: row.difficulty,
  reps: row.reps,
  lapses: row.lapses,
  step: row.step,
  mastered: row.mastered,
  lastReview: row.last_review,
  dailyScore: Number(row.daily_score) || 0,
  dailyDate: row.daily_date ?? null,
  queue: row.queue === 'sentence' ? 'sentence' : 'main'
})

export const toDueCardWithContexts = (row: DueJoinRow): CardWithContexts => ({
  card: toCard(row),
  srs: {
    state: row.srs_state,
    due: row.srs_due,
    stability: row.srs_stability,
    difficulty: row.srs_difficulty,
    reps: row.srs_reps,
    lapses: row.srs_lapses,
    step: row.srs_step,
    mastered: row.srs_mastered,
    lastReview: row.srs_last_review,
    dailyScore: Number(row.srs_daily_score) || 0,
    dailyDate: row.srs_daily_date ?? null,
    queue: row.srs_queue === 'sentence' ? 'sentence' : 'main'
  },
  contexts: [],
  seq: Number(row.card_seq) || 0
})

export const toCatalogCard = (row: CatalogRow): CardCatalogCard => ({
  id: row.id,
  surface: row.surface,
  gloss: row.gloss,
  kind: row.kind === 'phrase' || row.kind === 'sentence' ? row.kind : 'word',
  queue: row.queue === 'sentence' ? 'sentence' : 'main',
  context: row.context,
  contextTranslation: row.context_translation,
  hitStart: row.hit_start,
  hitEnd: row.hit_end,
  bookId: row.book_id ?? null,
  bookTitle: row.book_title ?? null,
  cfi: row.cfi ?? null,
  chapterLabel: row.chapter_label,
  due: row.due,
  createdAt: row.created_at,
  reps: row.reps,
  stability: row.stability ?? null,
  mastered: Number(row.mastered) === 1,
  glossSource: row.gloss_source
})

export function likePattern(query: string): string {
  // 用户输的 % 和 _ 是字面量，不是通配符
  return `%${query.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`
}

export function startOfLocalDayMs(now: number): number {
  const date = new Date(now)
  date.setHours(0, 0, 0, 0)
  return date.getTime()
}

/**
 * 「今日已学」判定：主队列今日累积分满过线，或今天完成过复习（含句子推进 / 当日手动毕业）。
 */
export function reviewedTodayClause(now: number): {
  sql: string
  params: Array<string | number>
} {
  const todayKey = localDateKey(now)
  const todayStart = startOfLocalDayMs(now)
  return {
    sql: '((s.daily_date = ? AND s.daily_score >= ?) OR (s.last_review IS NOT NULL AND s.last_review >= ? AND (s.due > ? OR s.mastered = 1)))',
    params: [todayKey, DAILY_PASS_SCORE, todayStart, now]
  }
}

/** 公共 WHERE：搜索 + 状态 + 类型。返回的片段以 ` AND ` 开头，参数按文本顺序排 */
export function catalogWhere(filter: CardCatalogFilter): {
  sql: string
  params: Array<string | number>
} {
  const clauses: string[] = []
  const params: Array<string | number> = []
  if (filter.query) {
    const like = likePattern(filter.query)
    clauses.push(
      "(c.surface LIKE ? ESCAPE '\\' OR c.gloss LIKE ? ESCAPE '\\' OR c.context LIKE ? ESCAPE '\\')"
    )
    params.push(like, like, like)
  }
  if (filter.status === 'due') {
    clauses.push('s.mastered = 0 AND s.due <= ?')
    params.push(filter.now)
  } else if (filter.status === 'reviewed-today') {
    const today = reviewedTodayClause(filter.now)
    clauses.push(today.sql)
    params.push(...today.params)
  } else if (filter.status === 'active') {
    clauses.push('s.mastered = 0')
  } else if (filter.status === 'mastered') {
    clauses.push('s.mastered = 1')
  } else if (filter.status === 'missing-gloss') {
    clauses.push("c.kind <> 'sentence' AND trim(c.gloss) = ''")
  }
  if (filter.kind !== 'all') {
    clauses.push('c.kind = ?')
    params.push(filter.kind)
  }
  return { sql: clauses.length ? ` AND ${clauses.join(' AND ')}` : '', params }
}

/** 分组条件 WHERE 片段（与 catalogCards / deleteCatalogGroup 共用） */
export function catalogGroupClause(
  groupBy: CardCatalogGroupBy,
  groupKey: string | null
): { sql: string; params: Array<string | number | null> } {
  if (groupKey === null) return { sql: '', params: [] }
  if (groupBy === 'added') {
    return {
      sql: " AND date(c.created_at / 1000, 'unixepoch', 'localtime') = ?",
      params: [groupKey]
    }
  }
  if (groupBy === 'due') {
    if (groupKey === 'mastered') {
      return { sql: ' AND s.mastered = 1', params: [] }
    }
    return {
      sql: " AND s.mastered = 0 AND date(s.due / 1000, 'unixepoch', 'localtime') = ?",
      params: [groupKey]
    }
  }
  // 空串 = 无书（早期导入卡）
  return {
    sql: ' AND c.book_id IS ?',
    params: [groupKey === '' ? null : groupKey]
  }
}
