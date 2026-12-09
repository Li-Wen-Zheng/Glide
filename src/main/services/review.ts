import type {
  CardBatchResult,
  CardCatalogCard,
  CardCatalogGroupBy,
  CardCatalogKindFilter,
  CardCatalogQuery,
  CardCatalogResult,
  CardCatalogStatusFilter,
  CardContextItem,
  CardContextPatch,
  CardCreateInput,
  CardCreateResult,
  CardEditInput,
  CardEditResult,
  CardGroupRemoveInput,
  CardGroupSessionQuery,
  CardGroupSessionResult,
  CardKind,
  CardQueue,
  CardTranslationResult,
  EncounterResult,
  ReviewCard,
  ReviewExportFormat,
  ReviewExportInput,
  ReviewGradeInput,
  ReviewGradeResult,
  ReviewOrder,
  ReviewQueueItem,
  ReviewQueueSnapshot,
  ReviewStats
} from '@core/types'
import { effectiveDailyScore, localDateKey, resolveGrade, resolveSentenceStep } from '@core/srs/grade'
import type { RawGrade, RevealStage, SentenceGrade } from '@core/srs/grade'
import { classifyMainCardKind } from '@core/text/cardKind'
import {
  DEFAULT_BUDGET_MINUTES,
  DEFAULT_REVIEW_ORDER,
  assembleMainQueue,
  assembleSentenceQueue,
  isReviewOrder,
  sortQueueRows
} from '@core/srs/queue'
import type { QueueRow } from '@core/srs/queue'
import {
  initialSrs,
  previewIntervals,
  scheduleMainReview,
  shouldMaster,
  snapshotOf
} from '@core/srs/schedule'
import {
  applyReview,
  catalogCards,
  catalogGroupStatusCounts,
  catalogGroups,
  catalogTotals,
  createCard,
  deleteCards,
  deleteCatalogGroup,
  editCard,
  findContextOrigin,
  findEncounterByLemmas,
  getCard,
  getCardsWithSrsByIds,
  listDueQueueRows,
  listDynamicContextsForQueue,
  listExportCards,
  listGroupSessionCards,
  recentGrades,
  resetCardsProgress,
  setMasteredBatch as setMasteredBatchRepo,
  stats as readStats,
  undoLastReview,
  updateCardContent,
  updateCardContext,
  writeSrs
} from '../db/repositories/cards'
import type { CardContentPatch, CardWithContexts } from '../db/repositories/cards'
import { dedupeCardContexts, selectDisplayContext } from '@core/srs/context'
import { formatReviewCardsExport } from '@core/export/reviewCards'
import { withTx } from '../db/tx'
import { readSetting, writeSetting } from '../db/repositories/settings'
import { dictGloss, generateCardContent } from './cardContent'
import { resolveInflectionBase } from './dict'
import log from '../logger'

/**
 * 复习系统编排层（docs/15 P3–P5，docs/18 §3.2）。
 *
 * 所有业务口径收在这里，`ipc/review.ts` 只做入参清洗与转调：
 *   - createFromSelection：建卡 + 词库兜底（0 次 AI）+ 异步 AI 补第 1/3 行；
 *   - grade：主队列 resolveGrade → scheduleReview → applyReview（带整行快照供撤销），
 *     再用 recentGrades(3) + shouldMaster 判毕业；句子卡走精读阶梯 writeSrs，绝不进 FSRS；
 *   - getQueue：两条队列按预算 / 每日上限组装，附三键间隔预览与多语境轮换；
 *   - undoGrade / setMastered / getStats / encounter。
 */

const DAY_MS = 86_400_000
const MAX_BUDGET_MINUTES = 180
/** 建卡时命中区间的偏移上限：防御坏数据，正常书里远到不了 */
const MAX_OFFSET = 100_000
const KEY_REVIEW_ORDER = 'review_order'

export function getReviewOrder(): ReviewOrder {
  const saved = readSetting(KEY_REVIEW_ORDER)
  return isReviewOrder(saved) ? saved : DEFAULT_REVIEW_ORDER
}

export function setReviewOrder(order: unknown): ReviewOrder {
  const next = isReviewOrder(order) ? order : DEFAULT_REVIEW_ORDER
  writeSetting(KEY_REVIEW_ORDER, next)
  return next
}

const clampInt = (value: number | undefined, min: number, max: number): number => {
  if (value === undefined || !Number.isFinite(value)) return min
  return Math.min(max, Math.max(min, Math.floor(value)))
}

/** 预算兜底：界面不传 / 传坏值时退回每天 15 分钟（§7），永不加班 */
function normalizeBudget(raw: number | undefined): number {
  if (raw === undefined || !Number.isFinite(raw) || raw <= 0) return DEFAULT_BUDGET_MINUTES
  return Math.min(MAX_BUDGET_MINUTES, Math.round(raw))
}

function toQueueRow(item: CardWithContexts): QueueRow {
  return {
    cardId: item.card.id,
    kind: item.card.kind,
    state: item.srs.state,
    due: item.srs.due,
    stability: item.srs.stability,
    createdAt: item.card.createdAt,
    surface: item.card.surface,
    seq: item.seq
  }
}

function toQueueItem(item: CardWithContexts, now: number): ReviewQueueItem {
  const dailyScore = effectiveDailyScore(item.srs.dailyScore, item.srs.dailyDate, now)
  const srs = {
    ...item.srs,
    dailyScore,
    dailyDate: dailyScore > 0 ? localDateKey(now) : null
  }
  const uniqueContexts = dedupeCardContexts(item.card, item.contexts)
  return {
    card: selectDisplayContext(item.card, uniqueContexts, srs.reps),
    srs,
    // 三键上的「认识 · N 天」（§6）；未过今日分数线前显示今天
    preview: previewIntervals(srs, now),
    contexts: uniqueContexts
  }
}

/** 同卡同语境的并发生成去重表，避免建卡异步补全与复习页自动触发重复发包 */
const inflightTranslations = new Map<string, Promise<CardTranslationResult>>()

async function ensureCardContentForContext(
  cardId: string,
  targetContext: string,
  options: { overwriteDictGloss: boolean }
): Promise<CardTranslationResult> {
  const cleanContext = targetContext
  if (!cleanContext.trim()) {
    return { ok: false, translation: '', message: '卡片没有原句语境' }
  }

  const existing = getCard(cardId)
  if (!existing) {
    return { ok: false, translation: '', message: '卡片不存在' }
  }

  if (existing.card.context === cleanContext && existing.card.contextTranslation.trim()) {
    return {
      ok: true,
      translation: existing.card.contextTranslation.trim(),
      gloss: existing.card.gloss
    }
  }
  const origin = findContextOrigin(cardId, cleanContext, existing)
  if (origin && origin.contextTranslation.trim()) {
    const cachedTranslation = origin.contextTranslation.trim()
    if (existing.card.context === cleanContext && !existing.card.contextTranslation.trim()) {
      updateCardContent(cardId, { contextTranslation: cachedTranslation, forContext: cleanContext })
    }
    return { ok: true, translation: cachedTranslation, gloss: existing.card.gloss }
  }

  const dedupeKey = `${origin?.targetCardId ?? cardId}\u0000${cleanContext}`
  const running = inflightTranslations.get(dedupeKey)
  if (running) return running

  const task = (async (): Promise<CardTranslationResult> => {
    try {
      // 句子卡：只有整句翻译有意义，不给候选义项
      const senses = existing.card.kind === 'sentence' ? [] : dictGloss(existing.card.surface).senses
      const result = await generateCardContent({
        surface: existing.card.surface,
        sentence: cleanContext,
        senses,
        bookId: origin?.bookId ?? existing.card.bookId,
        cfi: origin?.cfi ?? existing.card.cfi
      })
      if (!result.ok) {
        log.info('[review] 卡片内容未生成', cardId, result.message ?? '')
        return {
          ok: false,
          translation: '',
          message: result.message ?? '翻译未生成'
        }
      }

      const fresh = getCard(cardId)?.card
      if (!fresh) {
        return { ok: false, translation: '', message: '卡片不存在' }
      }

      const saveTargetId = origin?.targetCardId ?? fresh.id
      const isPrimaryCard = saveTargetId === fresh.id
      const patch: CardContentPatch = { forContext: cleanContext }
      const isPrimaryContext = fresh.context === cleanContext
      let nextGloss = fresh.gloss
      if (
        isPrimaryCard &&
        isPrimaryContext &&
        fresh.kind !== 'sentence' &&
        result.gloss &&
        fresh.glossSource !== 'user' &&
        (options.overwriteDictGloss || !fresh.gloss.trim())
      ) {
        patch.gloss = result.gloss
        patch.glossSource = 'ai'
        nextGloss = result.gloss
      }
      if (result.translation && (!isPrimaryCard || !isPrimaryContext || !fresh.contextTranslation.trim())) {
        patch.contextTranslation = result.translation
      }
      if (patch.gloss !== undefined || patch.contextTranslation !== undefined) {
        updateCardContent(saveTargetId, patch)
        log.info('[review] 卡片内容已生成', saveTargetId)
      }

      const finalTranslation =
        isPrimaryCard && isPrimaryContext && fresh.contextTranslation.trim()
          ? fresh.contextTranslation.trim()
          : result.translation
      return {
        ok: Boolean(finalTranslation),
        translation: finalTranslation,
        gloss: nextGloss,
        cached: result.cached,
        message: finalTranslation ? undefined : 'AI 未返回整句翻译'
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      log.warn('[review] 卡片内容生成失败', msg)
      return { ok: false, translation: '', message: 'AI 请求失败，可以重试' }
    } finally {
      inflightTranslations.delete(dedupeKey)
    }
  })()

  inflightTranslations.set(dedupeKey, task)
  return task
}

/**
 * 建卡后异步补内容：不 await、不阻塞建卡（§8.1「AI 翻译失败照常入队」）。
 */
function fillCardContent(card: ReviewCard): void {
  void ensureCardContentForContext(card.id, card.context, { overwriteDictGloss: true })
}

/**
 * 复习页展示缺少「整句翻译」的卡片时，自动调用 API 大模型补全并落库。
 */
export async function generateTranslation(
  cardId: string,
  context?: string
): Promise<CardTranslationResult> {
  const id = (cardId ?? '').trim()
  if (!id) return { ok: false, translation: '', message: '没有指定卡片' }
  const found = getCard(id)
  if (!found) return { ok: false, translation: '', message: '这张卡片不存在或已被删除' }
  const targetContext =
    typeof context === 'string' && context.trim().length > 0 ? context : found.card.context
  if (!targetContext.trim()) {
    return { ok: false, translation: '', message: '卡片没有原句语境' }
  }
  return ensureCardContentForContext(id, targetContext, { overwriteDictGloss: false })
}

/**
 * 划词「加入复习」（§8.1）：
 *   1. word/phrase 先用本地词库补第 1 行（0 次 AI 调用，gloss_source='dict'），查不到留空；
 *   2. createCard(input, queue, initialSrs(queue, now).due)：单词/词组与句子卡均设为 due = now，加入后当天立刻进入对应队列；
 *   3. 只有**新卡**才异步调 AI 补第 1/3 行——重复卡走 update-context，不动既有进度；
 *   4. sentence 只进精读队列（§7），lemma 为 NULL（sentence 不做去重）。
 */
export function createFromSelection(input: CardCreateInput): CardCreateResult {
  const surface = (input.surface ?? '').trim()
  if (!surface) return { created: false, card: null }
  const kind: CardKind =
    input.kind === 'sentence' ? 'sentence' : classifyMainCardKind(surface)
  const queue: CardQueue = kind === 'sentence' ? 'sentence' : 'main'
  // 去重键：word/phrase 必须有 lemma（导入卡与划词卡都走同一套）；sentence 卡不参与去重
  const lemma =
    kind === 'sentence' ? null : input.lemma?.trim().toLowerCase() || surface.toLowerCase()

  // 第 1 行兜底：词库第 1 个义项（§10.1）。只对 word/phrase 做，句子卡没有第 1 行。
  const providedGloss = kind === 'sentence' ? '' : (input.gloss ?? '').trim()
  const fallback: { gloss: string; senses: string[] } =
    queue === 'main' ? dictGloss(surface) : { gloss: '', senses: [] }
  const gloss = providedGloss || fallback.gloss
  // 调用方直接给的 gloss 视为手填（user），否则词库来的标 dict、没有就等 AI
  const glossSource =
    input.glossSource ?? (providedGloss ? 'user' : fallback.gloss ? 'dict' : 'ai')

  // 语境保持原样（不 trim）：hit_start/hit_end 是原句里的偏移，trim 会整体错位
  const context = typeof input.context === 'string' ? input.context : ''
  const hitStart = clampInt(input.hitStart, 0, MAX_OFFSET)
  const hitEnd = clampInt(input.hitEnd, 0, MAX_OFFSET)
  // 偏移对不上（缺失或越界）就归零，渲染层会在 context 里重新找 surface
  const hitValid = context.length > 0 && hitEnd > hitStart && hitEnd <= context.length

  const created = createCard(
    {
      kind,
      surface,
      lemma,
      gloss,
      glossSource,
      context,
      contextTranslation: input.contextTranslation ?? '',
      contextBefore: input.contextBefore ?? null,
      contextAfter: input.contextAfter ?? null,
      hitStart: hitValid ? hitStart : 0,
      hitEnd: hitValid ? hitEnd : 0,
      bookId: input.bookId ?? null,
      cfi: input.cfi ?? null,
      chapterLabel: input.chapterLabel ?? ''
    },
    queue,
    initialSrs(queue, Date.now()).due
  )

  // 裸词卡（context 为空）没有翻译可生成；重复卡不重新生成
  if (created.created && created.card && context.trim()) fillCardContent(created.card)
  return created
}

/** 主队列评分：三键 + 两个客观信号 → FSRS 四档 + 每日分数线 → 落流水/调度 → 毕业判定（§6/§8.3） */
function gradeMain(
  found: CardWithContexts,
  raw: RawGrade,
  revealStage: RevealStage,
  elapsedMs: number,
  now: number
): ReviewGradeResult {
  const grade = resolveGrade(raw, revealStage, elapsedMs)
  const scheduled = scheduleMainReview(found.srs, grade, now)
  const intervalBefore = found.srs.lastReview
    ? Math.max(0, Math.round((found.srs.due - found.srs.lastReview) / DAY_MS))
    : null
  // beforeState 必须是**评分前**的整行快照：撤销时直接恢复它（§6；ADR D74 整行快照）
  const beforeState = snapshotOf(found.srs)
  applyReview({
    cardId: found.card.id,
    rawGrade: raw,
    grade,
    revealStage,
    elapsedMs,
    intervalBefore,
    intervalAfter: scheduled.intervalDays,
    stabilityBefore: scheduled.stabilityBefore,
    stabilityAfter: scheduled.stabilityAfter,
    beforeState,
    nextSrs: scheduled.next
  })
  // 过今日分数线后再取最近 3 个复习日（含这一次）判毕业：连续 3 天 Good+ 且 stability > 60
  const mastered =
    scheduled.passedToday && shouldMaster(scheduled.next.stability, recentGrades(found.card.id, 3))
  if (mastered) writeSrs(found.card.id, { mastered: 1 })
  return {
    ok: true,
    mastered,
    passedToday: scheduled.passedToday,
    srs: {
      ...scheduled.next,
      mastered: mastered ? 1 : scheduled.next.mastered
    },
    preview: previewIntervals(scheduled.next, now)
  }
}

/**
 * 评分（§6 / §8.3）。
 * 主队列：resolveGrade → scheduleReview → applyReview（beforeState 整行快照）；
 * 句子卡：resolveSentenceStep → writeSrs，due = now + days×86400000，**绝不进 FSRS**。
 */
export function grade(input: ReviewGradeInput): ReviewGradeResult {
  const cardId = (input.cardId ?? '').trim()
  if (!cardId) return { ok: false, message: '没有指定卡片' }
  const rawGrade = Number(input.rawGrade)
  if (!Number.isFinite(rawGrade) || rawGrade < 1 || rawGrade > 3) {
    return { ok: false, message: '评分无效' }
  }
  const revealStage: RevealStage = input.revealStage === 2 ? 2 : 1
  const elapsedMs = Number.isFinite(input.elapsedMs) ? Math.max(0, Math.floor(input.elapsedMs)) : 0
  const now = Date.now()

  const found = getCard(cardId)
  if (!found) return { ok: false, message: '这张卡不在库里' }

  try {
    if (found.srs.queue === 'sentence') {
      // 句子卡两键：1 没懂 / 2（及以上）懂了；走 D+1 → D+7 → D+30 阶梯
      const sentenceGrade: SentenceGrade = rawGrade >= 2 ? 2 : 1
      const step = resolveSentenceStep(found.srs.step, sentenceGrade)
      writeSrs(cardId, {
        step: step.step,
        due: now + step.days * DAY_MS,
        mastered: step.mastered ? 1 : 0,
        reps: found.srs.reps + 1,
        lastReview: now
      })
      return { ok: true, mastered: step.mastered, passedToday: true }
    }
    return gradeMain(found, Math.round(rawGrade) as RawGrade, revealStage, elapsedMs, now)
  } catch (error) {
    log.error('[review] 评分落库失败', error instanceof Error ? error.message : String(error))
    return { ok: false, message: '评分保存失败，请重试' }
  }
}

/**
 * 今日队列（§8.2）：主队列按预算截断，精读队列独立且每天最多 3 句。
 * 预算装不下的顺延明天（永不加班），返回顺延张数给界面提示。
 */
export function getQueue(budgetMinutes?: number): ReviewQueueSnapshot {
  const now = Date.now()
  const budget = normalizeBudget(budgetMinutes)
  const order = getReviewOrder()
  // 先用轻量调度行跑预算截断，避开对大量顺延卡反序列化 context / 前后文大文本
  const mainDueRows = listDueQueueRows('main', now)
  const sentenceDueRows = listDueQueueRows('sentence', now)

  const mainResult = assembleMainQueue(mainDueRows, { budgetMinutes: budget, now, order })
  const sentenceResult = assembleSentenceQueue(sentenceDueRows, { now, order })

  // 只给真正进今天队列的卡回查正文与多语境（含跨书同 lemma 语境）
  const keptIds = [
    ...mainResult.rows.map((r) => r.cardId),
    ...sentenceResult.rows.map((r) => r.cardId)
  ]
  const byId = getCardsWithSrsByIds(keptIds)
  const keptCards = keptIds
    .map((id) => byId.get(id)?.card)
    .filter((card): card is ReviewCard => card !== undefined)
  const contextsMap = listDynamicContextsForQueue(keptCards)

  const toItems = (rows: QueueRow[]): ReviewQueueItem[] =>
    rows
      .map((row) => byId.get(row.cardId))
      .filter((item): item is CardWithContexts => item !== undefined)
      .map((item) => toQueueItem({ ...item, contexts: contextsMap.get(item.card.id) ?? [] }, now))

  return {
    main: toItems(mainResult.rows),
    sentence: toItems(sentenceResult.rows),
    spilledMain: mainResult.spilled,
    spilledSentence: sentenceResult.spilled,
    budgetMinutes: budget,
    order
  }
}

/**
 * 同书同词重复加入后的「更新语境」（§8.1）：只更新语境，保留 cards_srs 进度。
 * 新语境通常没带翻译，和建卡一样异步补（不阻塞），失败不影响卡片继续复习。
 */
export function updateContext(cardId: string, patch: CardContextPatch): ReviewCard | null {
  const id = (cardId ?? '').trim()
  if (!id) return null
  // 空语境是坏数据（会把卡片的第 2 行清空），不落库
  if (!patch || typeof patch.context !== 'string' || !patch.context.trim()) return null
  const card = updateCardContext(id, patch)
  if (!card) return null
  if (!patch.contextTranslation && card.context.trim()) fillCardContent(card)
  return card
}

/** 撤销上一张（§6 ←）：走 card_reviews.before_state 整行快照回滚，主队列才支持 */
export function undoGrade(cardId: string): ReviewGradeResult {
  const id = (cardId ?? '').trim()
  if (!id) return { ok: false, message: '没有可撤销的卡片' }
  const ok = undoLastReview(id)
  return ok ? { ok: true } : { ok: false, message: '没有可撤销的评分' }
}

/** 手动「已掌握」（§8.3，必须有）：mastered=1 退出每日队列；传 false 可恢复 */
export function setMastered(cardId: string, mastered: boolean): void {
  const id = (cardId ?? '').trim()
  if (!id) return
  if (!getCard(id)) return
  writeSrs(id, { mastered: mastered ? 1 : 0 })
}

/** 复习页数字 + 漏卡提醒；桌面版恒为 available，浏览器版由 web-api 的空实现兜底 */
export function getStats(): ReviewStats {
  return { available: true, ...readStats(Date.now()) }
}

function resolveCatalogFilter(query: {
  query?: string
  onlyDue?: boolean
  status?: CardCatalogStatusFilter
  kind?: CardCatalogKindFilter
}): {
  query: string
  status: CardCatalogStatusFilter
  kind: CardCatalogKindFilter
  now: number
} {
  const validStatuses: CardCatalogStatusFilter[] = [
    'all',
    'due',
    'reviewed-today',
    'active',
    'mastered',
    'missing-gloss'
  ]
  const status: CardCatalogStatusFilter = query.status && validStatuses.includes(query.status)
    ? query.status
    : query.onlyDue === true
      ? 'due'
      : 'all'
  const kind: CardCatalogKindFilter =
    query.kind === 'word' || query.kind === 'phrase' || query.kind === 'sentence'
      ? query.kind
      : 'all'
  return {
    query: (query.query ?? '').trim().slice(0, 100),
    status,
    kind,
    now: Date.now()
  }
}

/**
 * 分组练习 / 组内复习队列：不走每日预算截断，允许按状态范围（今日已学/学习中/已掌握/全部/到期）
 * 与学习顺序抽取完整卡片和上下文，同时附带该组各范围的计数，供练习配置弹窗实时切换。
 */
export function getGroupSessionQueue(query: CardGroupSessionQuery): CardGroupSessionResult {
  const groupBy: CardCatalogGroupBy =
    query.groupBy === 'added' || query.groupBy === 'due' ? query.groupBy : 'book'
  const groupKey = typeof query.groupKey === 'string' ? query.groupKey.slice(0, 200) : null
  const limit = Math.min(500, Math.max(1, Math.floor(Number(query.limit) || 200)))
  const filter = resolveCatalogFilter(query)
  const counts = catalogGroupStatusCounts(groupBy, groupKey, filter)

  const rawRows = listGroupSessionCards(groupBy, groupKey, filter, limit)
  if (!rawRows.length) return { items: [], counts }

  let ordered: CardWithContexts[] = rawRows
  if (query.order && query.order !== 'catalog' && isReviewOrder(query.order)) {
    const byId = new Map<string, CardWithContexts>()
    for (const entry of rawRows) byId.set(entry.card.id, entry)
    const queueRows = rawRows.map(toQueueRow)
    sortQueueRows(queueRows, query.order)
    ordered = queueRows
      .map((row) => byId.get(row.cardId))
      .filter((entry): entry is CardWithContexts => entry !== undefined)
  }

  const contextsMap = listDynamicContextsForQueue(ordered.map((entry) => entry.card))
  const items = ordered.map((entry) =>
    toQueueItem({ ...entry, contexts: contextsMap.get(entry.card.id) ?? [] }, filter.now)
  )
  return { items, counts }
}

/**
 * 「全部卡片」总览（docs/15 §8.5 + 卡片编辑/管理）。
 *
 * 规则：
 *   - 不传 groupKey、不搜索 → 只回分组（书 / 加入日 / 到期日）与总数；
 *   - 传了 groupKey → 回该组的卡片（分页）；
 *   - 有搜索词 → 退化成平铺结果，不返回分组（分组对搜索结果没意义）。
 * 多取一条判断 hasMore，不让渲染层自己猜。
 */
export function getCardCatalog(query: CardCatalogQuery): CardCatalogResult {
  const groupBy: CardCatalogGroupBy =
    query.groupBy === 'added' || query.groupBy === 'due' ? query.groupBy : 'book'
  const limit = Math.min(500, Math.max(1, Math.floor(Number(query.limit) || 200)))
  const offset = Math.max(0, Math.floor(Number(query.offset) || 0))
  const groupKey =
    typeof query.groupKey === 'string' ? query.groupKey.slice(0, 200) : null
  const filter = resolveCatalogFilter(query)

  const listMode = Boolean(filter.query) || groupKey !== null
  const totals =
    query.skipTotals && listMode
      ? { total: 0, dueTotal: 0, masteredTotal: 0 }
      : catalogTotals(filter)
  const groups = listMode ? [] : catalogGroups(groupBy, filter)

  let activeGroupKey: string | null = groupKey
  let cards: CardCatalogCard[] = []
  if (listMode) {
    cards = catalogCards(groupBy, groupKey, filter, limit + 1, offset)
  } else if (query.includeFirstGroup && groups.length > 0) {
    const preferred =
      typeof query.preferredGroupKey === 'string' ? query.preferredGroupKey.slice(0, 200) : null
    activeGroupKey =
      preferred !== null && groups.some((g) => g.key === preferred) ? preferred : groups[0].key
    cards = catalogCards(groupBy, activeGroupKey, filter, limit + 1, 0)
  }

  const hasMore = cards.length > limit
  return {
    total: totals.total,
    dueTotal: totals.dueTotal,
    masteredTotal: totals.masteredTotal,
    groups,
    cards: hasMore ? cards.slice(0, limit) : cards,
    activeGroupKey,
    hasMore
  }
}

/** 编辑卡片内容（词条 / 句中释义 / 原句 / 整句翻译 / 章节标签），保留复习进度 */
export function updateCard(cardId: string, patch: CardEditInput): CardEditResult {
  const id = (cardId ?? '').trim()
  if (!id) return { ok: false, message: '没有指定卡片' }
  try {
    return editCard(id, patch ?? {})
  } catch (error) {
    log.error('[review] 编辑卡片失败', error instanceof Error ? error.message : String(error))
    return { ok: false, message: '保存修改失败，请重试' }
  }
}

/** 删除单张或批量卡片 */
export function removeCards(cardIds: string[]): CardBatchResult {
  const cleaned = (cardIds ?? []).filter((id): id is string => typeof id === 'string').slice(0, 500)
  if (!cleaned.length) return { ok: true, count: 0 }
  try {
    return deleteCards(cleaned)
  } catch (error) {
    log.error('[review] 删除卡片失败', error instanceof Error ? error.message : String(error))
    return { ok: false, count: 0, message: '删除卡片失败，请重试' }
  }
}

/** 删除某个分组下当前筛选条件的卡片 */
export function removeGroup(input: CardGroupRemoveInput): CardBatchResult {
  const groupBy: CardCatalogGroupBy =
    input.groupBy === 'added' || input.groupBy === 'due' ? input.groupBy : 'book'
  const groupKey = typeof input.groupKey === 'string' ? input.groupKey.slice(0, 200) : ''
  const filter = resolveCatalogFilter(input)
  try {
    return deleteCatalogGroup(groupBy, groupKey, filter)
  } catch (error) {
    log.error('[review] 删除分组失败', error instanceof Error ? error.message : String(error))
    return { ok: false, count: 0, message: '删除分组失败，请重试' }
  }
}

/** 批量设为已掌握 / 恢复复习 */
export function setMasteredBatch(cardIds: string[], mastered: boolean): CardBatchResult {
  const cleaned = (cardIds ?? []).filter((id): id is string => typeof id === 'string').slice(0, 500)
  if (!cleaned.length) return { ok: true, count: 0 }
  try {
    return setMasteredBatchRepo(cleaned, mastered)
  } catch (error) {
    log.error('[review] 批量标记已掌握失败', error instanceof Error ? error.message : String(error))
    return { ok: false, count: 0, message: '操作失败，请重试' }
  }
}

/** 批量重置学习进度 */
export function resetProgress(cardIds: string[]): CardBatchResult {
  const cleaned = (cardIds ?? []).filter((id): id is string => typeof id === 'string').slice(0, 500)
  if (!cleaned.length) return { ok: true, count: 0 }
  try {
    return resetCardsProgress(cleaned, Date.now())
  } catch (error) {
    log.error('[review] 重置进度失败', error instanceof Error ? error.message : String(error))
    return { ok: false, count: 0, message: '重置进度失败，请重试' }
  }
}

/**
 * §8.4 再遇见加成：翻到含该词的句子（哪怕没划）→ stability × 1.1。
 * 「每卡每天最多一次」由 findActiveByLemmas 的 updated_at 闸门挡掉；
 * stability 为空（还没复习过）的卡没有「稳定度」可加成，跳过。
 *
 * 返回 `{ added, lemmas }`：`added` 保留原来「本次实际加成几张卡」的语义，
 * `lemmas` 是这一页命中的在学/待复习词形（小写去重，最多 200），
 * 渲染层拿它给正文画极浅虚线下划线（可优化项 3）；没有可加成的卡时也照样返回词形。
 * 提示词形不受「每卡每天一次」闸门限制：今天刚收的词、今天复习过的词也要在书里认出来。
 */
export function encounter(lemmas: string[], pageText?: string): EncounterResult {
  const cleaned = [
    ...new Set(
      (lemmas ?? [])
        .filter((lemma): lemma is string => typeof lemma === 'string')
        .map((lemma) => lemma.trim().toLowerCase())
        .filter((lemma) => !!lemma)
    )
  ]
  const cleanPageText = typeof pageText === 'string' && pageText.trim() ? pageText : undefined
  if (!cleaned.length && !cleanPageText) return { added: 0, lemmas: [] }
  // 单次查询同时取出今日需提示的在学词形（含屈折变形与多词词组）与今日可加成的活卡
  const { activeCards: cards, learningLemmas: hitLemmas } = findEncounterByLemmas(
    cleaned,
    cleanPageText,
    resolveInflectionBase
  )
  if (!cards.length) return { added: 0, lemmas: hitLemmas }

  const pending = cards.filter(
    (item) => item.srs.stability !== null && item.srs.stability > 0
  )
  if (!pending.length) return { added: 0, lemmas: hitLemmas }
  // 一页里命中的卡可能有几十张：用单一事务避免逐条 WAL 落盘
  withTx(() => {
    for (const item of pending) {
      writeSrs(item.card.id, { stability: item.srs.stability! * 1.1 })
    }
  })
  return { added: pending.length, lemmas: hitLemmas }
}

/** 可优化项 #14：组装并格式化独立复习卡导出（CSV / TSV / Markdown） */
export function exportCards(input: ReviewExportInput): {
  content: string
  count: number
  format: ReviewExportFormat
} {
  const format: ReviewExportFormat =
    input.format === 'tsv' || input.format === 'markdown' ? input.format : 'csv'
  const groupBy: CardCatalogGroupBy =
    input.groupBy === 'added' || input.groupBy === 'due' ? input.groupBy : 'book'
  const scope = input.scope === 'filtered' ? 'filtered' : 'all'
  const filter =
    scope === 'filtered'
      ? resolveCatalogFilter({
          query: input.query,
          status: input.status,
          kind: input.kind
        })
      : resolveCatalogFilter({})
  const groupKey =
    scope === 'filtered' && typeof input.groupKey === 'string' ? input.groupKey.slice(0, 200) : null
  const cards = listExportCards(groupBy, groupKey, filter)
  const scopeParts: string[] = []
  if (scope === 'filtered') {
    if (filter.kind !== 'all') {
      scopeParts.push(filter.kind === 'word' ? '单词' : filter.kind === 'phrase' ? '词组' : '句子')
    }
    if (filter.status !== 'all') scopeParts.push(`筛选:${filter.status}`)
    if (filter.query) scopeParts.push(`搜索:${filter.query}`)
  }
  const content = formatReviewCardsExport(format, {
    title: scope === 'filtered' ? '复习卡片导出（当前筛选）' : '复习卡片导出（全部）',
    scopeLabel: scopeParts.join(' · ') || undefined,
    cards
  })
  return { content, count: cards.length, format }
}
