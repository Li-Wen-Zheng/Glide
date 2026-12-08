import type { CardContextItem, ReviewCard } from '../types'

function normalizeContextKey(text: string): string {
  return text.trim().replace(/\s+/g, ' ')
}

function scoreCandidateCompleteness(item: CardContextItem, primaryCardId: string): number {
  let score = 0
  if (item.contextTranslation.trim()) score += 4
  if (item.cfi) score += 2
  if (item.chapterLabel.trim()) score += 1
  if (item.sourceCardId === primaryCardId) score += 1
  return score
}

/**
 * 合并同一张卡的 `card_contexts` 与跨书兄弟语境并按原句文本去重，
 * 保留最完整的一份元信息（译文、cfi、章节名与所属书最近阅读时间）。
 */
export function dedupeCardContexts(
  card: Pick<
    ReviewCard,
    | 'id'
    | 'context'
    | 'contextTranslation'
    | 'cfi'
    | 'chapterLabel'
    | 'hitStart'
    | 'hitEnd'
    | 'createdAt'
    | 'bookId'
    | 'bookTitle'
  >,
  contexts: ReadonlyArray<CardContextItem>
): CardContextItem[] {
  const bySentence = new Map<string, CardContextItem>()
  const primaryKey = normalizeContextKey(card.context)

  const upsert = (raw: CardContextItem): void => {
    const key = normalizeContextKey(raw.context)
    if (!key) return
    const normalized: CardContextItem = {
      ...raw,
      bookId: raw.bookId !== undefined ? raw.bookId : card.bookId,
      bookTitle: raw.bookTitle !== undefined ? raw.bookTitle : card.bookTitle,
      sourceCardId: raw.sourceCardId ?? card.id,
      bookLastOpenedAt: raw.bookLastOpenedAt ?? null
    }
    const existing = bySentence.get(key)
    if (!existing) {
      bySentence.set(key, normalized)
      return
    }
    const existingScore = scoreCandidateCompleteness(existing, card.id)
    const nextScore = scoreCandidateCompleteness(normalized, card.id)
    const best = nextScore > existingScore ? normalized : existing
    const other = best === normalized ? existing : normalized
    const maxOpenedAt =
      Math.max(existing.bookLastOpenedAt ?? 0, normalized.bookLastOpenedAt ?? 0) || null
    bySentence.set(key, {
      ...best,
      contextTranslation: best.contextTranslation.trim()
        ? best.contextTranslation
        : other.contextTranslation,
      cfi: best.cfi ?? other.cfi,
      chapterLabel: best.chapterLabel.trim() ? best.chapterLabel : other.chapterLabel,
      bookId: best.bookId ?? other.bookId,
      bookTitle: best.bookTitle ?? other.bookTitle,
      bookLastOpenedAt: maxOpenedAt
    })
  }

  for (const item of contexts) {
    upsert(item)
  }
  if (primaryKey) {
    upsert({
      id: 0,
      context: card.context,
      contextTranslation: card.contextTranslation,
      cfi: card.cfi,
      chapterLabel: card.chapterLabel,
      hitStart: card.hitStart,
      hitEnd: card.hitEnd,
      createdAt: card.createdAt,
      bookId: card.bookId,
      bookTitle: card.bookTitle,
      sourceCardId: card.id,
      bookLastOpenedAt: null
    })
  }

  return [...bySentence.values()]
}

/**
 * 动态语境选择（跨书 / 多例句轮换，可优化项 #11）。
 *
 * 规则：
 *   1. 去重所有有效语境（含本卡 `card_contexts` 与同词根跨书语境）；若只有 0 或 1 条则保持原卡；
 *   2. 首次复习（reps <= 0）固定使用建卡原句，保护初次阅读锚点；
 *   3. 第 2、3、... 次复习（reps >= 1）时，优先轮换「用户近期打开/阅读过的书」中更新的原句
 *      （按 `bookLastOpenedAt DESC -> createdAt DESC -> id DESC` 排序），依次走完其余语境再回到原句，
 *      避免每次复习都看到同一句固定例句造成位置过拟合。
 */
export function selectDisplayContext(
  card: ReviewCard,
  contexts: ReadonlyArray<CardContextItem>,
  reps: number
): ReviewCard {
  const unique = dedupeCardContexts(card, contexts)
  if (unique.length <= 1 || reps <= 0) {
    return card
  }

  const primaryKey = normalizeContextKey(card.context)
  const primaryEntry = primaryKey
    ? unique.find((entry) => normalizeContextKey(entry.context) === primaryKey) ?? null
    : null
  const alternates = unique.filter((entry) => normalizeContextKey(entry.context) !== primaryKey)
  if (alternates.length === 0) return card

  alternates.sort((a, b) => {
    const aOpened = a.bookLastOpenedAt ?? 0
    const bOpened = b.bookLastOpenedAt ?? 0
    if (bOpened !== aOpened) return bOpened - aOpened
    if (b.createdAt !== a.createdAt) return b.createdAt - a.createdAt
    return b.id - a.id
  })

  const ring: CardContextItem[] = primaryEntry ? [...alternates, primaryEntry] : alternates
  const safeReps = Math.max(1, Math.floor(reps))
  const picked = ring[(safeReps - 1) % ring.length]
  if (!picked) return card

  const pickedKey = normalizeContextKey(picked.context)
  if (pickedKey === primaryKey) return card

  return {
    ...card,
    context: picked.context,
    contextTranslation: picked.contextTranslation,
    // 前后句辅助字段归属主句，切到别的语境时必须清空，避免书/章节错配
    contextBefore: null,
    contextAfter: null,
    cfi: picked.cfi,
    chapterLabel: picked.chapterLabel,
    hitStart: picked.hitStart,
    hitEnd: picked.hitEnd,
    bookId: picked.bookId !== undefined ? picked.bookId : card.bookId,
    bookTitle: picked.bookTitle !== undefined ? picked.bookTitle : card.bookTitle,
    contextSourceCardId: picked.sourceCardId ?? card.id
  }
}
