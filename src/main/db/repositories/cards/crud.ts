import { randomUUID } from 'node:crypto'
import type {
  CardBatchResult,
  CardCatalogCard,
  CardCatalogGroupBy,
  CardContextItem,
  CardContextPatch,
  CardCreateInput,
  CardCreateResult,
  CardEditInput,
  CardEditResult,
  CardQueue,
  ReviewCard
} from '@core/types'
import { findTermSpansInSentence } from '@core/ai/terms'
import { initialSrs } from '@core/srs/schedule'
import { classifyMainCardKind } from '@core/text/cardKind'
import { getDb } from '../../connection'
import { withTx } from '../../tx'
import { invalidateWordKnowledgeCache } from '../wordKnowledge'
import {
  CARD_SELECT,
  CATALOG_CARD_SELECT,
  catalogGroupClause,
  catalogWhere,
  toCard,
  toCatalogCard,
  toSrs,
  type CardCatalogFilter,
  type CardContentPatch,
  type CardRow,
  type CardWithContexts,
  type CatalogRow,
  type SrsRow
} from './shared'

export function getCard(id: string): CardWithContexts | null {
  const row = getDb().prepare(`${CARD_SELECT} WHERE c.id = ?`).get(id) as CardRow | undefined
  if (!row) return null
  const srsRow = getDb().prepare('SELECT * FROM cards_srs WHERE card_id = ?').get(id) as
    | SrsRow
    | undefined
  if (!srsRow) return null
  return { card: toCard(row), srs: toSrs(srsRow), contexts: listContexts(id) }
}

export function listContexts(cardId: string): CardContextItem[] {
  const rows = getDb()
    .prepare('SELECT * FROM card_contexts WHERE card_id = ? ORDER BY id ASC')
    .all(cardId) as unknown as Array<{
    id: number
    context: string
    context_translation: string
    cfi: string | null
    chapter_label: string
    hit_start: number
    hit_end: number
    created_at: number
  }>
  return rows.map((r) => ({
    id: r.id,
    context: r.context,
    contextTranslation: r.context_translation,
    cfi: r.cfi,
    chapterLabel: r.chapter_label,
    hitStart: r.hit_start,
    hitEnd: r.hit_end,
    createdAt: r.created_at
  }))
}

/**
 * 找「同书同词」的已有卡（idx_cards_dedupe 口径）。
 * 导入卡（book_id IS NULL）也走这里去重——SQLite 唯一索引对 NULL 不生效。
 */
export function findDuplicate(
  bookId: string | null,
  kind: 'word' | 'phrase',
  lemma: string
): CardWithContexts | null {
  const row = getDb()
    .prepare(
      `${CARD_SELECT} WHERE c.kind = ? AND c.lemma = ? AND c.book_id IS ?
        LIMIT 1`
    )
    .get(kind, lemma, bookId) as CardRow | undefined
  if (!row) return null
  const srsRow = getDb().prepare('SELECT * FROM cards_srs WHERE card_id = ?').get(row.id) as
    | SrsRow
    | undefined
  if (!srsRow) return null
  return { card: toCard(row), srs: toSrs(srsRow), contexts: listContexts(row.id) }
}

/**
 * 建卡（内容 + 调度 + 首条语境）。
 * word / phrase 按同书去重，sentence 每次都是新卡。
 */
export function createCard(input: CardCreateInput, queue: CardQueue, due: number): CardCreateResult {
  const now = Date.now()
  const id = randomUUID()
  const lemma = input.lemma ?? null

  if ((input.kind === 'word' || input.kind === 'phrase') && lemma) {
    const dup = findDuplicate(input.bookId ?? null, input.kind, lemma)
    if (dup) return { created: false, card: dup.card, existingId: dup.card.id }
  }

  try {
    withTx(() => {
      const db = getDb()
      db.prepare(
        `INSERT INTO cards (id, kind, surface, lemma, gloss, context, context_translation,
           context_before, context_after, hit_start, hit_end, book_id, cfi, chapter_label,
           gloss_source, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        id,
        input.kind,
        input.surface,
        lemma,
        input.gloss ?? '',
        input.context,
        input.contextTranslation ?? '',
        input.contextBefore ?? null,
        input.contextAfter ?? null,
        input.hitStart ?? 0,
        input.hitEnd ?? 0,
        input.bookId ?? null,
        input.cfi ?? null,
        input.chapterLabel ?? '',
        input.glossSource ?? 'ai',
        now,
        now
      )
      db.prepare(
        `INSERT INTO cards_srs (card_id, queue, state, due, reps, lapses, step, mastered, updated_at)
         VALUES (?, ?, 0, ?, 0, 0, 0, 0, ?)`
      ).run(id, queue, due, now)
      db.prepare(
        `INSERT INTO card_contexts (card_id, context, context_translation, cfi, chapter_label,
           hit_start, hit_end, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        id,
        input.context,
        input.contextTranslation ?? '',
        input.cfi ?? null,
        input.chapterLabel ?? '',
        input.hitStart ?? 0,
        input.hitEnd ?? 0,
        now
      )
    })
  } catch (error) {
    // 并发插入撞上唯一索引：按「已收过」处理，不抛给界面
    if (input.kind !== 'sentence' && lemma) {
      const dup = findDuplicate(input.bookId ?? null, input.kind, lemma)
      if (dup) return { created: false, card: dup.card, existingId: dup.card.id }
    }
    throw error
  }

  invalidateWordKnowledgeCache()
  const created = getCard(id)
  return { created: true, card: created?.card ?? null }
}

/**
 * 同书同词重复加入后的「更新语境」（§8.1）：
 * cards 主字段换成新语境，card_contexts 追加一条，cards_srs 保留进度。
 */
export function updateCardContext(cardId: string, patch: CardContextPatch): ReviewCard | null {
  const now = Date.now()
  withTx(() => {
    const db = getDb()
    db.prepare(
      `UPDATE cards SET context = ?, context_translation = ?, context_before = ?,
         context_after = ?, hit_start = ?, hit_end = ?, cfi = ?, chapter_label = ?, updated_at = ?
       WHERE id = ?`
    ).run(
      patch.context,
      patch.contextTranslation ?? '',
      patch.contextBefore ?? null,
      patch.contextAfter ?? null,
      patch.hitStart ?? 0,
      patch.hitEnd ?? 0,
      patch.cfi ?? null,
      patch.chapterLabel ?? '',
      now,
      cardId
    )
    db.prepare(
      `INSERT INTO card_contexts (card_id, context, context_translation, cfi, chapter_label,
         hit_start, hit_end, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      cardId,
      patch.context,
      patch.contextTranslation ?? '',
      patch.cfi ?? null,
      patch.chapterLabel ?? '',
      patch.hitStart ?? 0,
      patch.hitEnd ?? 0,
      now
    )
  })
  invalidateWordKnowledgeCache()
  return getCard(cardId)?.card ?? null
}

/**
 * AI 生成完成后的回写：只动 gloss / gloss_source / context_translation，顺带 updated_at。
 * 空 patch 直接返回，避免无意义刷新 updated_at。
 */
export function updateCardContent(cardId: string, patch: CardContentPatch): void {
  const db = getDb()
  const sets: string[] = []
  const values: Array<string | number> = []
  if (patch.gloss !== undefined) {
    sets.push('gloss = ?')
    values.push(patch.gloss)
  }
  if (patch.glossSource !== undefined) {
    sets.push('gloss_source = ?')
    values.push(patch.glossSource)
  }
  if (patch.contextTranslation !== undefined) {
    sets.push('context_translation = ?')
    values.push(patch.contextTranslation)
  }
  let changed = false
  if (sets.length) {
    sets.push('updated_at = ?')
    values.push(Date.now(), cardId)
    const contextGuard = patch.forContext !== undefined ? ' AND context = ?' : ''
    if (patch.forContext !== undefined) values.push(patch.forContext)
    db.prepare(`UPDATE cards SET ${sets.join(', ')} WHERE id = ?${contextGuard}`).run(...values)
    changed = true
  }
  if (patch.contextTranslation && patch.forContext !== undefined) {
    db.prepare(
      `UPDATE card_contexts
          SET context_translation = ?
        WHERE card_id = ? AND context = ? AND trim(context_translation) = ''`
    ).run(patch.contextTranslation, cardId, patch.forContext)
    changed = true
  }
  if (changed && (patch.gloss !== undefined || patch.contextTranslation !== undefined)) {
    invalidateWordKnowledgeCache()
  }
}

/** 根据 surface 在 context 中的位置重新定位 hit_start / hit_end（词/词组支持变形与间隔固定搭配） */
function locateHit(
  context: string,
  surface: string,
  kind: 'word' | 'phrase' | 'sentence'
): { hitStart: number; hitEnd: number } {
  const target = surface.trim()
  if (!context || !target) return { hitStart: 0, hitEnd: 0 }
  if (kind !== 'sentence') {
    const spans = findTermSpansInSentence(target, context)
    if (spans.length > 0) {
      return { hitStart: spans[0].start, hitEnd: spans[spans.length - 1].end }
    }
  }
  const index = context.toLowerCase().indexOf(target.toLowerCase())
  if (index < 0) return { hitStart: 0, hitEnd: 0 }
  return { hitStart: index, hitEnd: index + target.length }
}

export function getCatalogCard(cardId: string): CardCatalogCard | null {
  const row = getDb()
    .prepare(`${CATALOG_CARD_SELECT} WHERE c.id = ?`)
    .get(cardId) as CatalogRow | undefined
  return row ? toCatalogCard(row) : null
}

/**
 * 编辑卡片内容（词条 / 句中释义 / 原句 / 整句翻译 / 章节标签），保留 cards_srs 进度。
 */
export function editCard(cardId: string, patch: CardEditInput): CardEditResult {
  const existing = getCard(cardId)
  if (!existing) return { ok: false, message: '这张卡片不存在或已被删除' }

  const prev = existing.card
  const nextSurface =
    patch.surface !== undefined ? patch.surface.trim() : prev.surface
  if (!nextSurface) return { ok: false, message: '词条或句子内容不能为空' }

  const nextKind =
    prev.kind === 'sentence' ? 'sentence' : classifyMainCardKind(nextSurface)
  const nextLemma =
    nextKind === 'sentence' ? null : nextSurface.toLowerCase()

  if (
    (nextKind === 'word' || nextKind === 'phrase') &&
    nextLemma &&
    (nextLemma !== prev.lemma || nextKind !== prev.kind)
  ) {
    const dup = findDuplicate(prev.bookId, nextKind, nextLemma)
    if (dup && dup.card.id !== cardId) {
      return { ok: false, message: '同本书里已存在这个词的卡片' }
    }
  }

  const nextGloss =
    nextKind === 'sentence'
      ? ''
      : patch.gloss !== undefined
        ? patch.gloss.trim()
        : prev.gloss
  const nextGlossSource =
    patch.gloss !== undefined && nextKind !== 'sentence' ? 'user' : prev.glossSource
  const nextContext =
    patch.context !== undefined ? patch.context.trim() : prev.context
  const nextTranslation =
    patch.contextTranslation !== undefined
      ? patch.contextTranslation.trim()
      : prev.contextTranslation
  const nextChapter =
    patch.chapterLabel !== undefined ? patch.chapterLabel.trim() : prev.chapterLabel

  const hitChanged = nextContext !== prev.context || nextSurface !== prev.surface
  const hit = hitChanged
    ? locateHit(nextContext, nextSurface, nextKind)
    : { hitStart: prev.hitStart, hitEnd: prev.hitEnd }

  const now = Date.now()
  withTx(() => {
    const db = getDb()
    db.prepare(
      `UPDATE cards
          SET kind = ?, surface = ?, lemma = ?, gloss = ?, gloss_source = ?,
              context = ?, context_translation = ?, chapter_label = ?,
              hit_start = ?, hit_end = ?, updated_at = ?
        WHERE id = ?`
    ).run(
      nextKind,
      nextSurface,
      nextLemma,
      nextGloss,
      nextGlossSource,
      nextContext,
      nextTranslation,
      nextChapter,
      hit.hitStart,
      hit.hitEnd,
      now,
      cardId
    )

    const ctxRows = db
      .prepare('SELECT id, context FROM card_contexts WHERE card_id = ? ORDER BY id ASC')
      .all(cardId) as unknown as Array<{ id: number; context: string }>
    if (ctxRows.length === 1) {
      db.prepare(
        `UPDATE card_contexts
            SET context = ?, context_translation = ?, chapter_label = ?, hit_start = ?, hit_end = ?
          WHERE id = ?`
      ).run(nextContext, nextTranslation, nextChapter, hit.hitStart, hit.hitEnd, ctxRows[0].id)
    } else if (ctxRows.length > 1) {
      const matched = ctxRows.find((r) => r.context === prev.context)
      if (matched) {
        db.prepare(
          `UPDATE card_contexts
              SET context = ?, context_translation = ?, chapter_label = ?, hit_start = ?, hit_end = ?
            WHERE id = ?`
        ).run(nextContext, nextTranslation, nextChapter, hit.hitStart, hit.hitEnd, matched.id)
      }
    }
  })

  invalidateWordKnowledgeCache()
  const updated = getCatalogCard(cardId)
  return updated ? { ok: true, card: updated } : { ok: false, message: '读取更新后的卡片失败' }
}

/** 批量删除卡片（外键 CASCADE 自动清理关联表） */
export function deleteCards(cardIds: string[]): CardBatchResult {
  const unique = [...new Set(cardIds.map((id) => id.trim()).filter(Boolean))]
  if (!unique.length) return { ok: true, count: 0 }
  const deleted = withTx(() => {
    let total = 0
    const stmt = getDb().prepare('DELETE FROM cards WHERE id = ?')
    for (const id of unique) {
      total += Number(stmt.run(id).changes) || 0
    }
    return total
  })
  if (deleted > 0) invalidateWordKnowledgeCache()
  return { ok: true, count: deleted }
}

/** 删除指定分组下符合当前筛选条件的全部卡片 */
export function deleteCatalogGroup(
  groupBy: CardCatalogGroupBy,
  groupKey: string,
  filter: CardCatalogFilter
): CardBatchResult {
  const group = catalogGroupClause(groupBy, groupKey)
  const where = catalogWhere(filter)
  const res = getDb()
    .prepare(
      `DELETE FROM cards
        WHERE id IN (
          SELECT c.id
            FROM cards c
            JOIN cards_srs s ON s.card_id = c.id
           WHERE 1 = 1${group.sql}${where.sql}
        )`
    )
    .run(...group.params, ...where.params)
  const count = Number(res.changes) || 0
  if (count > 0) invalidateWordKnowledgeCache()
  return { ok: true, count }
}

/** 批量标记已掌握 / 恢复复习 */
export function setMasteredBatch(cardIds: string[], mastered: boolean): CardBatchResult {
  const unique = [...new Set(cardIds.map((id) => id.trim()).filter(Boolean))]
  if (!unique.length) return { ok: true, count: 0 }
  const now = Date.now()
  const flag = mastered ? 1 : 0
  const updated = withTx(() => {
    let total = 0
    const stmt = getDb().prepare('UPDATE cards_srs SET mastered = ?, updated_at = ? WHERE card_id = ?')
    for (const id of unique) {
      total += Number(stmt.run(flag, now, id).changes) || 0
    }
    return total
  })
  if (updated > 0) invalidateWordKnowledgeCache()
  return { ok: true, count: updated }
}

/** 重置指定卡片的复习进度（回到新卡状态，清掉流水） */
export function resetCardsProgress(cardIds: string[], now: number): CardBatchResult {
  const unique = [...new Set(cardIds.map((id) => id.trim()).filter(Boolean))]
  if (!unique.length) return { ok: true, count: 0 }
  const mainDue = initialSrs('main', now).due
  const sentenceDue = initialSrs('sentence', now).due
  const updated = withTx(() => {
    const db = getDb()
    let total = 0
    const delReviews = db.prepare('DELETE FROM card_reviews WHERE card_id = ?')
    const getQueueStmt = db.prepare('SELECT queue FROM cards_srs WHERE card_id = ?')
    const resetStmt = db.prepare(
      `UPDATE cards_srs
          SET state = 0, due = ?, stability = NULL, stability_fast = NULL,
              difficulty = NULL, reps = 0, lapses = 0, step = 0,
              mastered = 0, last_review = NULL, daily_score = 0, daily_date = NULL, updated_at = ?
        WHERE card_id = ?`
    )
    for (const id of unique) {
      const row = getQueueStmt.get(id) as { queue: string } | undefined
      if (!row) continue
      const due = row.queue === 'sentence' ? sentenceDue : mainDue
      delReviews.run(id)
      total += Number(resetStmt.run(due, now, id).changes) || 0
    }
    return total
  })
  if (updated > 0) invalidateWordKnowledgeCache()
  return { ok: true, count: updated }
}
