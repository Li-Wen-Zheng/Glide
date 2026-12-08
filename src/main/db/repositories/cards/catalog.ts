import type {
  CardCatalogCard,
  CardCatalogGroup,
  CardCatalogGroupBy,
  CardCatalogKindFilter,
  CardGroupSessionCounts
} from '@core/types'
import type { ReviewExportCardRow } from '@core/export/reviewCards'
import { getDb } from '../../connection'
import {
  CATALOG_CARD_SELECT,
  catalogGroupClause,
  catalogWhere,
  reviewedTodayClause,
  toCatalogCard,
  toDueCardWithContexts,
  type CardCatalogFilter,
  type CardWithContexts,
  type CatalogRow,
  type DueJoinRow
} from './shared'

/**
 * 分组列表：书 / 加入日期 / 到期日期。
 */
export function catalogGroups(
  groupBy: CardCatalogGroupBy,
  filter: CardCatalogFilter
): CardCatalogGroup[] {
  const where = catalogWhere(filter)
  const params: Array<string | number> = [filter.now, ...where.params]
  const dueExpr = 'sum(CASE WHEN s.mastered = 0 AND s.due <= ? THEN 1 ELSE 0 END) AS due_count'
  const masteredExpr = 'sum(CASE WHEN s.mastered = 1 THEN 1 ELSE 0 END) AS mastered_count'
  const base = `FROM cards c
    JOIN cards_srs s ON s.card_id = c.id
    LEFT JOIN books b ON b.id = c.book_id
   WHERE 1 = 1${where.sql}`

  let sql: string
  if (groupBy === 'added') {
    sql = `SELECT date(c.created_at / 1000, 'unixepoch', 'localtime') AS key,
                  date(c.created_at / 1000, 'unixepoch', 'localtime') AS label,
                  count(*) AS count, ${dueExpr}, ${masteredExpr}
             ${base}
            GROUP BY key
            ORDER BY key DESC`
  } else if (groupBy === 'due') {
    sql = `SELECT CASE WHEN s.mastered = 1 THEN 'mastered' ELSE date(s.due / 1000, 'unixepoch', 'localtime') END AS key,
                  CASE WHEN s.mastered = 1 THEN '已掌握（已毕业）' ELSE date(s.due / 1000, 'unixepoch', 'localtime') END AS label,
                  count(*) AS count, ${dueExpr}, ${masteredExpr}
             ${base}
            GROUP BY key
            ORDER BY CASE WHEN key = 'mastered' THEN 1 ELSE 0 END ASC, key ASC`
  } else {
    sql = `SELECT coalesce(c.book_id, '') AS key,
                  coalesce(nullif(b.title, ''), '导入卡片（无出处）') AS label,
                  count(*) AS count, ${dueExpr}, ${masteredExpr}
             ${base}
            GROUP BY c.book_id
            ORDER BY count DESC, label ASC`
  }

  const rows = getDb()
    .prepare(sql)
    .all(...params) as unknown as Array<{
    key: string
    label: string
    count: number
    due_count: number | null
    mastered_count: number | null
  }>
  return rows.map((row) => ({
    key: row.key,
    label: row.label,
    count: Number(row.count) || 0,
    dueCount: Number(row.due_count) || 0,
    masteredCount: Number(row.mastered_count) || 0
  }))
}

/** 一页卡片：按未掌握优先、到期日、词形自然序排列 */
export function catalogCards(
  groupBy: CardCatalogGroupBy,
  groupKey: string | null,
  filter: CardCatalogFilter,
  limit: number,
  offset: number
): CardCatalogCard[] {
  const group = catalogGroupClause(groupBy, groupKey)
  const where = catalogWhere(filter)

  const rows = getDb()
    .prepare(
      `${CATALOG_CARD_SELECT}
        WHERE 1 = 1${group.sql}${where.sql}
        ORDER BY s.mastered ASC, s.due ASC, c.surface COLLATE NOCASE ASC
        LIMIT ? OFFSET ?`
    )
    .all(...group.params, ...where.params, limit, offset) as unknown as CatalogRow[]

  return rows.map(toCatalogCard)
}

/** 当前筛选条件下的总数、到期数与已掌握数（顶部摘要） */
export function catalogTotals(filter: CardCatalogFilter): {
  total: number
  dueTotal: number
  masteredTotal: number
} {
  const where = catalogWhere(filter)
  const row = getDb()
    .prepare(
      `SELECT count(*) AS total,
              sum(CASE WHEN s.mastered = 0 AND s.due <= ? THEN 1 ELSE 0 END) AS due_total,
              sum(CASE WHEN s.mastered = 1 THEN 1 ELSE 0 END) AS mastered_total
         FROM cards c
         JOIN cards_srs s ON s.card_id = c.id
        WHERE 1 = 1${where.sql}`
    )
    .get(filter.now, ...where.params) as
    | { total: number; due_total: number | null; mastered_total: number | null }
    | undefined
  return {
    total: Number(row?.total) || 0,
    dueTotal: Number(row?.due_total) || 0,
    masteredTotal: Number(row?.mastered_total) || 0
  }
}

/** 分组内各学习范围的张数统计（用于「按组练习 / 复习」模式弹窗） */
export function catalogGroupStatusCounts(
  groupBy: CardCatalogGroupBy,
  groupKey: string | null,
  filter: { query: string; kind: CardCatalogKindFilter; now: number }
): CardGroupSessionCounts {
  const group = catalogGroupClause(groupBy, groupKey)
  const where = catalogWhere({ ...filter, status: 'all' })
  const today = reviewedTodayClause(filter.now)
  const row = getDb()
    .prepare(
      `SELECT count(*) AS total_count,
              sum(CASE WHEN s.mastered = 0 AND s.due <= ? THEN 1 ELSE 0 END) AS due_count,
              sum(CASE WHEN ${today.sql} THEN 1 ELSE 0 END) AS reviewed_today_count,
              sum(CASE WHEN s.mastered = 0 THEN 1 ELSE 0 END) AS active_count,
              sum(CASE WHEN s.mastered = 1 THEN 1 ELSE 0 END) AS mastered_count
         FROM cards c
         JOIN cards_srs s ON s.card_id = c.id
        WHERE 1 = 1${group.sql}${where.sql}`
    )
    .get(filter.now, ...today.params, ...group.params, ...where.params) as
    | {
        total_count: number
        due_count: number | null
        reviewed_today_count: number | null
        active_count: number | null
        mastered_count: number | null
      }
    | undefined
  return {
    all: Number(row?.total_count) || 0,
    due: Number(row?.due_count) || 0,
    reviewedToday: Number(row?.reviewed_today_count) || 0,
    active: Number(row?.active_count) || 0,
    mastered: Number(row?.mastered_count) || 0
  }
}

/** 拉取某个分组或检索结果里用于组内复习/练习的完整卡片行 */
export function listGroupSessionCards(
  groupBy: CardCatalogGroupBy,
  groupKey: string | null,
  filter: CardCatalogFilter,
  limit: number
): CardWithContexts[] {
  const group = catalogGroupClause(groupBy, groupKey)
  const where = catalogWhere(filter)
  const rows = getDb()
    .prepare(
      `SELECT c.*, c.rowid AS card_seq, b.title AS book_title,
              s.queue AS srs_queue, s.state AS srs_state, s.due AS srs_due,
              s.stability AS srs_stability, s.difficulty AS srs_difficulty,
              s.reps AS srs_reps, s.lapses AS srs_lapses, s.step AS srs_step,
              s.mastered AS srs_mastered, s.last_review AS srs_last_review,
              s.daily_score AS srs_daily_score, s.daily_date AS srs_daily_date
         FROM cards c
         JOIN cards_srs s ON s.card_id = c.id
         LEFT JOIN books b ON b.id = c.book_id
        WHERE 1 = 1${group.sql}${where.sql}
        ORDER BY s.mastered ASC, s.due ASC, c.surface COLLATE NOCASE ASC
        LIMIT ?`
    )
    .all(...group.params, ...where.params, limit) as unknown as DueJoinRow[]
  return rows.map(toDueCardWithContexts)
}

/** 导出全部卡片或当前总览筛选/分组结果 */
export function listExportCards(
  groupBy: CardCatalogGroupBy,
  groupKey: string | null,
  filter: CardCatalogFilter
): ReviewExportCardRow[] {
  const group = catalogGroupClause(groupBy, groupKey)
  const where = catalogWhere(filter)
  const rows = getDb()
    .prepare(
      `SELECT c.kind, c.surface, c.gloss, c.context, c.context_translation, c.chapter_label,
              b.title AS book_title
         FROM cards c
         JOIN cards_srs s ON s.card_id = c.id
         LEFT JOIN books b ON b.id = c.book_id
        WHERE 1 = 1${group.sql}${where.sql}
        ORDER BY s.mastered ASC, s.due ASC, c.surface COLLATE NOCASE ASC
        LIMIT 50000`
    )
    .all(...group.params, ...where.params) as unknown as Array<{
    kind: string
    surface: string
    gloss: string
    context: string
    context_translation: string
    chapter_label: string
    book_title: string | null
  }>

  return rows.map((row) => ({
    kind: row.kind === 'phrase' || row.kind === 'sentence' ? row.kind : 'word',
    surface: row.surface,
    gloss: row.gloss,
    context: row.context,
    contextTranslation: row.context_translation,
    bookTitle: row.book_title ?? null,
    chapterLabel: row.chapter_label
  }))
}
