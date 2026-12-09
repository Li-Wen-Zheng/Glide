import type {
  CardContextItem,
  CardQueue,
  ReviewCard,
  ReviewSrs
} from '@core/types'
import type { QueueRow } from '@core/srs/queue'
import {
  createEncounterMatcher,
  inflectionLemmaCandidates,
  matchEncounterPhrasesInText,
  normalizeEncounterWord,
  parseEncounterPhrase,
  type EncounterMatcher
} from '@core/text/encounter'
import { getDb } from '../../connection'
import { withTx } from '../../tx'
import { getTodayTotalReadingSeconds } from '../readingTime'
import { getWordKnowledgeRevision, invalidateWordKnowledgeCache } from '../wordKnowledge'
import { getCard, listContexts } from './crud'
import {
  SRS_JOINED_COLUMNS,
  startOfLocalDayMs,
  toDueCardWithContexts,
  toSrs,
  type CardWithContexts,
  type DueJoinRow,
  type ReviewStatsRow,
  type SrsRow
} from './shared'

/**
 * 轻量拉取某队列到期卡的调度行：只读取入队预算筛选/排序所需字段，
 * 避免在大量顺延卡上提前反序列化 context / translation / 前后文大文本。
 */
export function listDueQueueRows(queue: CardQueue, now: number): QueueRow[] {
  const rows = getDb()
    .prepare(
      `SELECT c.id AS card_id, c.kind, c.surface, c.created_at, c.rowid AS card_seq,
              s.state, s.due, s.stability
         FROM cards c
         JOIN cards_srs s ON s.card_id = c.id
        WHERE s.queue = ? AND s.mastered = 0 AND s.due <= ?
        ORDER BY s.stability ASC, s.due ASC`
    )
    .all(queue, now) as unknown as Array<{
    card_id: string
    kind: string
    surface: string
    created_at: number
    card_seq: number
    state: number
    due: number
    stability: number | null
  }>
  return rows.map((row) => ({
    cardId: row.card_id,
    kind: row.kind === 'phrase' || row.kind === 'sentence' ? row.kind : 'word',
    state: row.state,
    due: row.due,
    stability: row.stability,
    createdAt: row.created_at,
    surface: row.surface,
    seq: Number(row.card_seq) || 0
  }))
}

/** 仅按最终入选的卡片 ID 批量回查完整卡片内容与调度字段（分批 400 防超 SQLite 绑定上限） */
export function getCardsWithSrsByIds(cardIds: string[]): Map<string, CardWithContexts> {
  const out = new Map<string, CardWithContexts>()
  const unique = [...new Set(cardIds.filter(Boolean))]
  if (!unique.length) return out
  const db = getDb()
  for (let i = 0; i < unique.length; i += 400) {
    const batch = unique.slice(i, i + 400)
    const placeholders = batch.map(() => '?').join(',')
    const rows = db
      .prepare(
        `SELECT c.*, c.rowid AS card_seq, b.title AS book_title, ${SRS_JOINED_COLUMNS}
           FROM cards c
           JOIN cards_srs s ON s.card_id = c.id
           LEFT JOIN books b ON b.id = c.book_id
          WHERE c.id IN (${placeholders})`
      )
      .all(...batch) as unknown as DueJoinRow[]
    for (const row of rows) {
      out.set(row.id, toDueCardWithContexts(row))
    }
  }
  return out
}

export function listDue(queue: CardQueue, now: number): CardWithContexts[] {
  const rows = getDb()
    .prepare(
      `SELECT c.*, c.rowid AS card_seq, b.title AS book_title, ${SRS_JOINED_COLUMNS}
         FROM cards c
         JOIN cards_srs s ON s.card_id = c.id
         LEFT JOIN books b ON b.id = c.book_id
        WHERE s.queue = ? AND s.mastered = 0 AND s.due <= ?
        ORDER BY s.stability ASC, s.due ASC`
    )
    .all(queue, now) as unknown as DueJoinRow[]
  return rows.map(toDueCardWithContexts)
}

/** 批量读取指定卡片的语境列表，避免队列组装阶段 N+1 查询 */
export function listContextsForCards(cardIds: string[]): Map<string, CardContextItem[]> {
  const result = new Map<string, CardContextItem[]>()
  if (!cardIds.length) return result
  const db = getDb()
  for (let i = 0; i < cardIds.length; i += 400) {
    const batch = cardIds.slice(i, i + 400)
    const placeholders = batch.map(() => '?').join(',')
    const rows = db
      .prepare(
        `SELECT cc.id, cc.card_id, cc.context, cc.context_translation, cc.cfi,
                cc.chapter_label, cc.hit_start, cc.hit_end, cc.created_at,
                c.book_id, b.title AS book_title, b.last_opened_at
           FROM card_contexts cc
           JOIN cards c ON c.id = cc.card_id
           LEFT JOIN books b ON b.id = c.book_id
          WHERE cc.card_id IN (${placeholders})
          ORDER BY cc.card_id ASC, cc.id ASC`
      )
      .all(...batch) as unknown as Array<{
      id: number
      card_id: string
      context: string
      context_translation: string
      cfi: string | null
      chapter_label: string
      hit_start: number
      hit_end: number
      created_at: number
      book_id: string | null
      book_title: string | null
      last_opened_at: number | null
    }>
    for (const r of rows) {
      let list = result.get(r.card_id)
      if (!list) {
        list = []
        result.set(r.card_id, list)
      }
      list.push({
        id: r.id,
        context: r.context,
        contextTranslation: r.context_translation,
        cfi: r.cfi,
        chapterLabel: r.chapter_label,
        hitStart: r.hit_start,
        hitEnd: r.hit_end,
        createdAt: r.created_at,
        bookId: r.book_id ?? null,
        bookTitle: r.book_title ?? null,
        sourceCardId: r.card_id,
        bookLastOpenedAt: r.last_opened_at ?? null
      })
    }
  }
  return result
}

/** 评分落库：先写流水（含撤销快照），再写调度状态 */
export function applyReview(params: {
  cardId: string
  rawGrade: number
  grade: number
  revealStage: number
  elapsedMs: number
  intervalBefore: number | null
  intervalAfter: number
  stabilityBefore: number | null
  stabilityAfter: number | null
  beforeState: unknown
  nextSrs: ReviewSrs
}): void {
  const now = Date.now()
  withTx(() => {
    const db = getDb()
    db.prepare(
      `INSERT INTO card_reviews (card_id, reviewed_at, raw_grade, grade, reveal_stage, elapsed_ms,
         interval_before, interval_after, stability_before, stability_after, before_state)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      params.cardId,
      now,
      params.rawGrade,
      params.grade,
      params.revealStage,
      params.elapsedMs,
      params.intervalBefore,
      params.intervalAfter,
      params.stabilityBefore,
      params.stabilityAfter,
      JSON.stringify(params.beforeState)
    )
    db.prepare(
      `UPDATE cards_srs SET state = ?, due = ?, stability = ?, difficulty = ?, reps = ?, lapses = ?,
         step = ?, mastered = ?, last_review = ?, daily_score = ?, daily_date = ?, updated_at = ?
       WHERE card_id = ?`
    ).run(
      params.nextSrs.state,
      params.nextSrs.due,
      params.nextSrs.stability,
      params.nextSrs.difficulty,
      params.nextSrs.reps,
      params.nextSrs.lapses,
      params.nextSrs.step,
      params.nextSrs.mastered,
      params.nextSrs.lastReview,
      params.nextSrs.dailyScore ?? 0,
      params.nextSrs.dailyDate ?? null,
      now,
      params.cardId
    )
  })
  invalidateWordKnowledgeCache()
}

/** 撤销：删掉这条流水并把 cards_srs 恢复成 before_state（§6） */
export function undoLastReview(cardId: string): boolean {
  const db = getDb()
  const row = db
    .prepare(
      `SELECT id, before_state FROM card_reviews WHERE card_id = ?
        ORDER BY reviewed_at DESC, id DESC LIMIT 1`
    )
    .get(cardId) as { id: number; before_state: string | null } | undefined
  if (!row?.before_state) return false
  let snapshot: ReviewSrs
  try {
    snapshot = JSON.parse(row.before_state) as ReviewSrs
  } catch {
    return false
  }
  withTx(() => {
    db.prepare('DELETE FROM card_reviews WHERE id = ?').run(row.id)
    db.prepare(
      `UPDATE cards_srs SET state = ?, due = ?, stability = ?, difficulty = ?, reps = ?, lapses = ?,
         step = ?, mastered = ?, last_review = ?, daily_score = ?, daily_date = ?, updated_at = ?
       WHERE card_id = ?`
    ).run(
      snapshot.state,
      snapshot.due,
      snapshot.stability,
      snapshot.difficulty,
      snapshot.reps,
      snapshot.lapses,
      snapshot.step,
      snapshot.mastered,
      snapshot.lastReview,
      snapshot.dailyScore ?? 0,
      snapshot.dailyDate ?? null,
      Date.now(),
      cardId
    )
  })
  invalidateWordKnowledgeCache()
  return true
}

/** 最近 n 个复习日的日内最低评分档位（毕业判定 §8.3 用） */
export function recentGrades(cardId: string, n: number): number[] {
  const rows = getDb()
    .prepare(
      `SELECT date(reviewed_at / 1000, 'unixepoch', 'localtime') AS d, min(grade) AS day_grade
         FROM card_reviews
        WHERE card_id = ?
        GROUP BY d
        ORDER BY d DESC
        LIMIT ?`
    )
    .all(cardId, n) as unknown as Array<{ d: string; day_grade: number }>
  return rows.map((r) => r.day_grade).reverse()
}

function patchToRow(patch: Partial<ReviewSrs>): Partial<SrsRow> {
  const row: Partial<SrsRow> = {}
  if (patch.state !== undefined) row.state = patch.state
  if (patch.due !== undefined) row.due = patch.due
  if (patch.stability !== undefined) row.stability = patch.stability
  if (patch.difficulty !== undefined) row.difficulty = patch.difficulty
  if (patch.reps !== undefined) row.reps = patch.reps
  if (patch.lapses !== undefined) row.lapses = patch.lapses
  if (patch.step !== undefined) row.step = patch.step
  if (patch.mastered !== undefined) row.mastered = patch.mastered
  if (patch.lastReview !== undefined) row.last_review = patch.lastReview
  if (patch.dailyScore !== undefined) row.daily_score = patch.dailyScore
  if (patch.dailyDate !== undefined) row.daily_date = patch.dailyDate
  return row
}

/** 写回调度状态（毕业 / 再遇见加成等轻量更新） */
export function writeSrs(cardId: string, patch: Partial<ReviewSrs>): void {
  const current = getDb().prepare('SELECT * FROM cards_srs WHERE card_id = ?').get(cardId) as
    | SrsRow
    | undefined
  if (!current) return
  const merged = toSrs({ ...current, ...patchToRow(patch) })
  getDb()
    .prepare(
      `UPDATE cards_srs SET state = ?, due = ?, stability = ?, difficulty = ?, reps = ?, lapses = ?,
         step = ?, mastered = ?, last_review = ?, daily_score = ?, daily_date = ?, updated_at = ?
       WHERE card_id = ?`
    )
    .run(
      merged.state,
      merged.due,
      merged.stability,
      merged.difficulty,
      merged.reps,
      merged.lapses,
      merged.step,
      merged.mastered,
      merged.lastReview,
      merged.dailyScore ?? 0,
      merged.dailyDate ?? null,
      Date.now(),
      cardId
    )
  if (patch.mastered !== undefined) {
    invalidateWordKnowledgeCache()
  }
}

/** 复习页顶部的数字 + §8.4 漏卡提醒（建卡 >30 天且 reps=0） + #13 今日小复盘（合并为 2 条 SQL） */
export function stats(now: number): ReviewStatsRow {
  const db = getDb()
  const todayStart = startOfLocalDayMs(now)
  const countsRow = db
    .prepare(
      `SELECT count(*) AS total,
              sum(CASE WHEN s.queue = 'main' AND s.mastered = 0 AND s.due <= ? THEN 1 ELSE 0 END) AS due_main,
              sum(CASE WHEN s.queue = 'sentence' AND s.mastered = 0 AND s.due <= ? THEN 1 ELSE 0 END) AS due_sentence,
              sum(CASE WHEN s.mastered = 1 THEN 1 ELSE 0 END) AS mastered,
              sum(CASE WHEN s.card_id IS NOT NULL AND s.reps = 0 AND c.created_at <= ? THEN 1 ELSE 0 END) AS untouched,
              sum(CASE WHEN c.created_at >= ? THEN 1 ELSE 0 END) AS today_new
         FROM cards c
         LEFT JOIN cards_srs s ON s.card_id = c.id`
    )
    .get(now, now, now - 30 * 86400000, todayStart) as
    | {
        total: number
        due_main: number | null
        due_sentence: number | null
        mastered: number | null
        untouched: number | null
        today_new: number | null
      }
    | undefined

  const todayReviewed = (
    db
      .prepare(
        `SELECT count(*) AS c FROM (
           SELECT DISTINCT card_id FROM card_reviews WHERE reviewed_at >= ?
           UNION
           SELECT card_id FROM cards_srs WHERE queue = 'sentence' AND last_review IS NOT NULL AND last_review >= ?
         )`
      )
      .get(todayStart, todayStart) as { c: number }
  ).c
  const todayReadingSeconds = getTodayTotalReadingSeconds(now)
  return {
    dueMain: Number(countsRow?.due_main) || 0,
    dueSentence: Number(countsRow?.due_sentence) || 0,
    total: Number(countsRow?.total) || 0,
    mastered: Number(countsRow?.mastered) || 0,
    untouched: Number(countsRow?.untouched) || 0,
    todayNew: Number(countsRow?.today_new) || 0,
    todayReviewed,
    todayReadingSeconds
  }
}

let phraseCacheDb: unknown = null
let phraseCacheRevision = -1
let phraseCacheMatcher: EncounterMatcher | null = null

export type EncounterInflectionResolver = (word: string) => string | null

interface ActiveWordIndex {
  /** 库内所有未毕业单词的原始 lemma（小写） */
  exact: Set<string>
  /** 归一后的词形 → 库内原始 lemma 列表（处理弯/直撇号变体） */
  byNorm: Map<string, string[]>
  /** 词形族原形（base）→ 库内属于该词形族的未毕业单词 lemma 集合 */
  byBase: Map<string, Set<string>>
}

let wordIndexCacheDb: unknown = null
let wordIndexCacheRevision = -1
let wordIndexCacheResolver: EncounterInflectionResolver | undefined = undefined
let wordIndexCache: ActiveWordIndex | null = null

function addToSetMap(map: Map<string, Set<string>>, key: string, value: string): void {
  if (!key) return
  let bucket = map.get(key)
  if (!bucket) {
    bucket = new Set()
    map.set(key, bucket)
  }
  bucket.add(value)
}

function collectWordBases(word: string, resolveBase?: EncounterInflectionResolver): string[] {
  const norm = normalizeEncounterWord(word)
  if (!norm) return []
  const bases = new Set<string>([norm])
  if (resolveBase) {
    const resolved = resolveBase(norm)
    if (resolved) bases.add(normalizeEncounterWord(resolved))
  } else {
    for (const cand of inflectionLemmaCandidates(norm)) {
      bases.add(cand.lemma)
    }
  }
  return [...bases]
}

/** 缓存当前库内所有未毕业单词及其屈折词形族索引，随 wordKnowledgeRevision 同步失效 */
function getActiveWordIndex(resolveBase?: EncounterInflectionResolver): ActiveWordIndex {
  const db = getDb()
  const rev = getWordKnowledgeRevision()
  if (
    wordIndexCache &&
    wordIndexCacheDb === db &&
    wordIndexCacheRevision === rev &&
    wordIndexCacheResolver === resolveBase
  ) {
    return wordIndexCache
  }
  const rows = db
    .prepare(
      `SELECT DISTINCT c.lemma
         FROM cards c
         JOIN cards_srs s ON s.card_id = c.id
        WHERE c.kind = 'word'
          AND c.lemma IS NOT NULL
          AND instr(c.lemma, ' ') = 0
          AND s.mastered = 0`
    )
    .all() as unknown as Array<{ lemma: string | null }>

  const exact = new Set<string>()
  const byNorm = new Map<string, string[]>()
  const byBase = new Map<string, Set<string>>()

  for (const row of rows) {
    if (typeof row.lemma !== 'string') continue
    const raw = row.lemma.trim().toLowerCase()
    if (!raw) continue
    exact.add(raw)
    const norm = normalizeEncounterWord(raw)
    if (norm) {
      let list = byNorm.get(norm)
      if (!list) {
        list = []
        byNorm.set(norm, list)
      }
      if (!list.includes(raw)) list.push(raw)
      for (const base of collectWordBases(norm, resolveBase)) {
        addToSetMap(byBase, base, raw)
      }
    }
  }

  wordIndexCache = { exact, byNorm, byBase }
  wordIndexCacheDb = db
  wordIndexCacheRevision = rev
  wordIndexCacheResolver = resolveBase
  return wordIndexCache
}

/** 缓存当前库内所有未毕业的多词词组匹配器，随 wordKnowledgeRevision 同步失效 */
function getActivePhraseMatcher(): EncounterMatcher {
  const db = getDb()
  const rev = getWordKnowledgeRevision()
  if (phraseCacheMatcher && phraseCacheDb === db && phraseCacheRevision === rev) {
    return phraseCacheMatcher
  }
  const rows = db
    .prepare(
      `SELECT DISTINCT c.lemma
         FROM cards c
         JOIN cards_srs s ON s.card_id = c.id
        WHERE c.kind IN ('word', 'phrase')
          AND c.lemma IS NOT NULL
          AND (c.kind = 'phrase' OR instr(c.lemma, ' ') > 0)
          AND s.mastered = 0`
    )
    .all() as unknown as Array<{ lemma: string | null }>
  const phraseLemmas: string[] = []
  for (const row of rows) {
    if (typeof row.lemma !== 'string') continue
    const parsed = parseEncounterPhrase(row.lemma)
    if (parsed) phraseLemmas.push(parsed.lemma)
  }
  phraseCacheMatcher = createEncounterMatcher(phraseLemmas)
  phraseCacheDb = db
  phraseCacheRevision = rev
  return phraseCacheMatcher
}

/**
 * 「再遇见」单次查询：合并取出所有在学卡片（含单词、屈折词形与多词词组，用于今日提示词形集合），
 * 并在内存中拆出今日尚未加成过的活卡集合（走 idx_cards_lemma 部分索引）。
 */
export function findEncounterByLemmas(
  lemmas: string[],
  pageText?: string,
  resolveBase?: EncounterInflectionResolver
): {
  activeCards: CardWithContexts[]
  learningLemmas: string[]
} {
  const lookupSet = new Set<string>()
  const learningLemmas: string[] = []
  const seenLearning = new Set<string>()
  const pushLearning = (entry: string): void => {
    if (!entry || seenLearning.has(entry) || learningLemmas.length >= 200) return
    seenLearning.add(entry)
    learningLemmas.push(entry)
  }

  const wordIndex = lemmas.length > 0 ? getActiveWordIndex(resolveBase) : null

  for (const raw of lemmas) {
    const word = raw.trim().toLowerCase()
    if (!word) continue
    const norm = normalizeEncounterWord(word)
    if (!norm) continue

    let matchedDirect = false
    if (wordIndex) {
      const directMatches = wordIndex.byNorm.get(norm)
      if (directMatches?.length) {
        matchedDirect = true
        for (const dbLemma of directMatches) {
          lookupSet.add(dbLemma)
          pushLearning(dbLemma)
        }
      }

      // 屈折词形族双向匹配：生词本里的 drench 命中正文 drenched，生词本里的 drenched 也命中正文 drench/drenching
      let matchedInflection = false
      for (const base of collectWordBases(norm, resolveBase)) {
        const family = wordIndex.byBase.get(base)
        if (!family) continue
        for (const dbLemma of family) {
          lookupSet.add(dbLemma)
          matchedInflection = true
        }
      }
      if (matchedInflection && !matchedDirect) {
        // 把正文实际出现的屈折词形返回给渲染层，使书页里的 drenched 直接画上虚线下划线
        pushLearning(norm)
      }
    }
  }

  if (pageText) {
    const phraseMatcher = getActivePhraseMatcher()
    if (phraseMatcher.hasPhrases) {
      for (const hit of matchEncounterPhrasesInText(pageText, phraseMatcher, 200)) {
        lookupSet.add(hit)
        pushLearning(hit)
      }
    }
  }
  if (!lookupSet.size) return { activeCards: [], learningLemmas: [] }
  const normalized = [...lookupSet]
  const placeholders = normalized.map(() => '?').join(',')
  const startOfDay = startOfLocalDayMs(Date.now())
  const rows = getDb()
    .prepare(
      `SELECT c.*, b.title AS book_title, ${SRS_JOINED_COLUMNS}
         FROM cards c
         LEFT JOIN books b ON b.id = c.book_id
         JOIN cards_srs s ON s.card_id = c.id
        WHERE c.lemma IN (${placeholders}) AND s.mastered = 0`
    )
    .all(...normalized) as unknown as Array<CardWithContexts['card'] extends never ? never : Record<string, unknown>>

  const activeCards: CardWithContexts[] = []
  for (const row of rows) {
    const joined = row as unknown as Record<string, unknown> & { lemma: string | null; srs_updated_at: number | null }
    const srsUpdatedAt = joined.srs_updated_at
    if (srsUpdatedAt === null || srsUpdatedAt === undefined || srsUpdatedAt < startOfDay) {
      const srs = toSrs({
        card_id: joined.srs_card_id as string,
        queue: joined.srs_queue as string,
        state: joined.srs_state as number,
        due: joined.srs_due as number,
        stability: (joined.srs_stability ?? null) as number | null,
        stability_fast: (joined.srs_stability_fast ?? null) as number | null,
        difficulty: (joined.srs_difficulty ?? null) as number | null,
        reps: joined.srs_reps as number,
        lapses: joined.srs_lapses as number,
        step: joined.srs_step as number,
        mastered: joined.srs_mastered as number,
        last_review: (joined.srs_last_review ?? null) as number | null,
        daily_score: joined.srs_daily_score as number | undefined,
        daily_date: joined.srs_daily_date as string | null | undefined,
        updated_at: (srsUpdatedAt ?? 0) as number
      })
      activeCards.push({
        card: {
          id: joined.id as string,
          kind: joined.kind === 'phrase' || joined.kind === 'sentence' ? joined.kind : 'word',
          surface: joined.surface as string,
          lemma: (joined.lemma ?? null) as string | null,
          gloss: joined.gloss as string,
          context: joined.context as string,
          contextTranslation: joined.context_translation as string,
          contextBefore: (joined.context_before ?? null) as string | null,
          contextAfter: (joined.context_after ?? null) as string | null,
          hitStart: joined.hit_start as number,
          hitEnd: joined.hit_end as number,
          bookId: (joined.book_id ?? null) as string | null,
          bookTitle: (joined.book_title ?? null) as string | null,
          cfi: (joined.cfi ?? null) as string | null,
          chapterLabel: joined.chapter_label as string,
          glossSource: joined.gloss_source as string,
          createdAt: joined.created_at as number,
          updatedAt: joined.updated_at as number
        },
        srs,
        contexts: []
      })
    }
  }
  return { activeCards, learningLemmas }
}

export function findActiveByLemmas(
  lemmas: string[],
  pageText?: string,
  resolveBase?: EncounterInflectionResolver
): CardWithContexts[] {
  return findEncounterByLemmas(lemmas, pageText, resolveBase).activeCards
}

export function findLearningLemmas(
  lemmas: string[],
  pageText?: string,
  resolveBase?: EncounterInflectionResolver
): string[] {
  return findEncounterByLemmas(lemmas, pageText, resolveBase).learningLemmas
}

/**
 * 可优化项 #11：跨书 / 多例句动态语境轮换。
 */
export function listDynamicContextsForQueue(
  entries: ReadonlyArray<Pick<ReviewCard, 'id' | 'kind' | 'lemma'>>
): Map<string, CardContextItem[]> {
  const result = listContextsForCards(entries.map((item) => item.id))
  const lemmas = Array.from(
    new Set(
      entries
        .filter((item) => item.kind !== 'sentence' && item.lemma && item.lemma.trim().length > 0)
        .map((item) => item.lemma!.trim().toLowerCase())
    )
  )
  if (!lemmas.length) return result

  const db = getDb()
  const byLemma = new Map<string, CardContextItem[]>()
  const pushLemmaItem = (lemmaRaw: string | null, item: CardContextItem): void => {
    const lemma = typeof lemmaRaw === 'string' ? lemmaRaw.trim().toLowerCase() : ''
    if (!lemma || !item.context.trim()) return
    const list = byLemma.get(lemma)
    if (list) list.push(item)
    else byLemma.set(lemma, [item])
  }

  for (let i = 0; i < lemmas.length; i += 400) {
    const batch = lemmas.slice(i, i + 400)
    const placeholders = batch.map(() => '?').join(',')

    const cardRows = db
      .prepare(
        `SELECT c.id, c.lemma, c.context, c.context_translation, c.cfi,
                c.chapter_label, c.hit_start, c.hit_end, c.created_at,
                c.book_id, b.title AS book_title, b.last_opened_at
           FROM cards c
           LEFT JOIN books b ON b.id = c.book_id
          WHERE c.kind IN ('word', 'phrase')
            AND c.lemma IN (${placeholders})
            AND trim(c.context) <> ''`
      )
      .all(...batch) as unknown as Array<{
      id: string
      lemma: string | null
      context: string
      context_translation: string
      cfi: string | null
      chapter_label: string
      hit_start: number
      hit_end: number
      created_at: number
      book_id: string | null
      book_title: string | null
      last_opened_at: number | null
    }>
    for (const r of cardRows) {
      pushLemmaItem(r.lemma, {
        id: 0,
        context: r.context,
        contextTranslation: r.context_translation,
        cfi: r.cfi,
        chapterLabel: r.chapter_label,
        hitStart: r.hit_start,
        hitEnd: r.hit_end,
        createdAt: r.created_at,
        bookId: r.book_id ?? null,
        bookTitle: r.book_title ?? null,
        sourceCardId: r.id,
        bookLastOpenedAt: r.last_opened_at ?? null
      })
    }

    const ctxRows = db
      .prepare(
        `SELECT cc.id, cc.card_id, c.lemma, cc.context, cc.context_translation, cc.cfi,
                cc.chapter_label, cc.hit_start, cc.hit_end, cc.created_at,
                c.book_id, b.title AS book_title, b.last_opened_at
           FROM card_contexts cc
           JOIN cards c ON c.id = cc.card_id
           LEFT JOIN books b ON b.id = c.book_id
          WHERE c.kind IN ('word', 'phrase')
            AND c.lemma IN (${placeholders})
            AND trim(cc.context) <> ''`
      )
      .all(...batch) as unknown as Array<{
      id: number
      card_id: string
      lemma: string | null
      context: string
      context_translation: string
      cfi: string | null
      chapter_label: string
      hit_start: number
      hit_end: number
      created_at: number
      book_id: string | null
      book_title: string | null
      last_opened_at: number | null
    }>
    for (const r of ctxRows) {
      pushLemmaItem(r.lemma, {
        id: r.id,
        context: r.context,
        contextTranslation: r.context_translation,
        cfi: r.cfi,
        chapterLabel: r.chapter_label,
        hitStart: r.hit_start,
        hitEnd: r.hit_end,
        createdAt: r.created_at,
        bookId: r.book_id ?? null,
        bookTitle: r.book_title ?? null,
        sourceCardId: r.card_id,
        bookLastOpenedAt: r.last_opened_at ?? null
      })
    }
  }

  for (const entry of entries) {
    if (entry.kind === 'sentence' || !entry.lemma) continue
    const shared = byLemma.get(entry.lemma.trim().toLowerCase())
    if (!shared?.length) continue
    const own = result.get(entry.id) ?? []
    result.set(entry.id, [...own, ...shared])
  }
  return result
}

/**
 * 当 AI 补全的是跨书轮换过来的原句时，定位该原句所属卡片及其现有翻译与出处。
 * 支持传入已查得的 `existing`，避免外层服务重复查一次 `getCard`。
 */
export function findContextOrigin(
  cardId: string,
  targetContext: string,
  preloadedExisting?: CardWithContexts | null
): {
  targetCardId: string
  bookId: string | null
  cfi: string | null
  contextTranslation: string
} | null {
  const existing = preloadedExisting !== undefined ? preloadedExisting : getCard(cardId)
  if (!existing) return null
  if (existing.card.context === targetContext) {
    return {
      targetCardId: existing.card.id,
      bookId: existing.card.bookId,
      cfi: existing.card.cfi,
      contextTranslation: existing.card.contextTranslation
    }
  }
  const ownCtx = existing.contexts.find((entry) => entry.context === targetContext)
  if (ownCtx) {
    return {
      targetCardId: existing.card.id,
      bookId: existing.card.bookId,
      cfi: ownCtx.cfi ?? existing.card.cfi,
      contextTranslation: ownCtx.contextTranslation
    }
  }
  const lemma = existing.card.lemma?.trim().toLowerCase()
  if (existing.card.kind === 'sentence' || !lemma) return null
  const db = getDb()
  const cardHit = db
    .prepare(
      `SELECT id, book_id, cfi, context_translation
         FROM cards
        WHERE kind IN ('word', 'phrase') AND lemma = ? AND context = ?
        ORDER BY length(trim(context_translation)) DESC, created_at DESC
        LIMIT 1`
    )
    .get(lemma, targetContext) as
    | { id: string; book_id: string | null; cfi: string | null; context_translation: string }
    | undefined
  if (cardHit) {
    return {
      targetCardId: cardHit.id,
      bookId: cardHit.book_id ?? null,
      cfi: cardHit.cfi ?? null,
      contextTranslation: cardHit.context_translation
    }
  }
  const ctxHit = db
    .prepare(
      `SELECT cc.card_id, c.book_id, cc.cfi, cc.context_translation
         FROM card_contexts cc
         JOIN cards c ON c.id = cc.card_id
        WHERE c.kind IN ('word', 'phrase') AND c.lemma = ? AND cc.context = ?
        ORDER BY length(trim(cc.context_translation)) DESC, cc.id DESC
        LIMIT 1`
    )
    .get(lemma, targetContext) as
    | { card_id: string; book_id: string | null; cfi: string | null; context_translation: string }
    | undefined
  if (ctxHit) {
    return {
      targetCardId: ctxHit.card_id,
      bookId: ctxHit.book_id ?? null,
      cfi: ctxHit.cfi ?? null,
      contextTranslation: ctxHit.context_translation
    }
  }
  return null
}

// 兼容少量引用 listContexts 但避免 unused warning
export { listContexts }
