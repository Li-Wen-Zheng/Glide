import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { app, BrowserWindow, dialog, ipcMain } from 'electron'
import type { SaveDialogOptions } from 'electron'
import type {
  CardBatchResult,
  CardCatalogGroupBy,
  CardCatalogKindFilter,
  CardCatalogQuery,
  CardCatalogStatusFilter,
  CardContextPatch,
  CardCreateInput,
  CardCreateResult,
  CardEditInput,
  CardEditResult,
  CardGroupRemoveInput,
  CardGroupSessionQuery,
  CardKind,
  CardTranslationResult,
  EncounterResult,
  GroupSessionOrder,
  ReviewCard,
  ReviewExportFormat,
  ReviewExportInput,
  ReviewExportResult,
  ReviewGradeInput,
  ReviewGradeResult,
  ReviewOrder,
  ReviewQueueSnapshot,
  ReviewStats
} from '@core/types'
import { defaultReviewExportFileName } from '@core/export/reviewCards'
import { isReviewOrder } from '@core/srs/queue'
import { MAX_ENCOUNTER_ENTRY_LENGTH } from '@core/text/encounter'
import { allowsExplicitPaths } from '../paths'
import log from '../logger'
import * as review from '../services/review'

/**
 * 复习系统的 IPC（docs/18 §3.3）。
 *
 * 只做两件事：**入参清洗** + **转调 services/review.ts**。
 * 所有业务口径（评分映射、预算截断、毕业判定、AI 生成）都在服务层，
 * 这里不写规则——否则将来网页版要复用同一套逻辑时会被 ipcMain 挡住。
 *
 * 八个频道与 preload 的 `window.api.review` 一一对应：
 *   review:create / update-context / queue / grade / undo / master / stats / encounter
 */

const MAX_SURFACE = 200
const MAX_CONTEXT = 4000
const MAX_TRANSLATION = 2000
const MAX_LABEL = 200
const MAX_LEMMAS = 400
const MAX_PAGE_TEXT = 24_000
const MAX_BUDGET_MINUTES = 180

const CARD_KINDS: CardKind[] = ['word', 'phrase', 'sentence']
const GLOSS_SOURCES = ['dict', 'ai', 'user']

function asString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function asOptionalString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function asOptionalNumber(value: unknown): number | undefined {
  const n = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(n) ? n : undefined
}

function asRecord(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
}

function clip(value: string, max: number): string {
  return value.length > max ? value.slice(0, max) : value
}

/** hit_start/hit_end：负数/非数字归 0，交给服务层做合法性判断 */
function asOffset(value: unknown): number {
  const n = asOptionalNumber(value)
  if (n === undefined || n < 0) return 0
  return Math.floor(n)
}

/** 建卡入参：只认 CardCreateInput 的字段，多余字段一律丢掉 */
function sanitizeCreateInput(raw: unknown): CardCreateInput {
  const record = asRecord(raw)
  const kindRaw = asString(record.kind)
  const kind = CARD_KINDS.includes(kindRaw as CardKind) ? (kindRaw as CardKind) : 'word'
  const lemma = asOptionalString(record.lemma)
  const glossSourceRaw = asString(record.glossSource)
  return {
    kind,
    surface: clip(asString(record.surface).trim(), MAX_SURFACE),
    lemma: lemma === undefined ? null : clip(lemma.trim().toLowerCase(), MAX_SURFACE) || null,
    gloss: clip(asString(record.gloss), MAX_SURFACE) || undefined,
    context: clip(asString(record.context), MAX_CONTEXT),
    contextTranslation: clip(asString(record.contextTranslation), MAX_TRANSLATION),
    contextBefore: asOptionalString(record.contextBefore) ?? null,
    contextAfter: asOptionalString(record.contextAfter) ?? null,
    hitStart: asOffset(record.hitStart),
    hitEnd: asOffset(record.hitEnd),
    bookId: asOptionalString(record.bookId) ?? null,
    cfi: asOptionalString(record.cfi) ?? null,
    chapterLabel: clip(asString(record.chapterLabel), MAX_LABEL),
    glossSource: GLOSS_SOURCES.includes(glossSourceRaw) ? glossSourceRaw : undefined
  }
}

/** 更新语境入参：结构固定，缺字段给空值，服务层再挡「空语境」 */
function sanitizeContextPatch(raw: unknown): CardContextPatch {
  const record = asRecord(raw)
  return {
    context: clip(asString(record.context), MAX_CONTEXT),
    contextTranslation: clip(asString(record.contextTranslation), MAX_TRANSLATION),
    contextBefore: asOptionalString(record.contextBefore) ?? null,
    contextAfter: asOptionalString(record.contextAfter) ?? null,
    hitStart: asOffset(record.hitStart),
    hitEnd: asOffset(record.hitEnd),
    cfi: asOptionalString(record.cfi) ?? null,
    chapterLabel: clip(asString(record.chapterLabel), MAX_LABEL)
  }
}

/**
 * 评分入参。rawGrade 不在这里夹到 1..3——夹了会把非法值变成「不认识」，
 * 交给服务层拒绝；revealStage 只有 2 算「看过翻译」。
 */
function sanitizeGradeInput(raw: unknown): ReviewGradeInput {
  const record = asRecord(raw)
  const rawGrade = asOptionalNumber(record.rawGrade)
  const revealStage = asOptionalNumber(record.revealStage)
  return {
    cardId: asString(record.cardId).trim(),
    rawGrade: rawGrade === undefined ? 0 : Math.round(rawGrade),
    revealStage: revealStage === 2 ? 2 : 1,
    elapsedMs: Math.max(0, Math.floor(asOptionalNumber(record.elapsedMs) ?? 0))
  }
}

/** 预算（分钟）：不传/坏值交给服务层用默认 15 分钟；上限挡一下防呆 */
function sanitizeBudget(value: unknown): number | undefined {
  if (value === undefined || value === null) return undefined
  const n = asOptionalNumber(value)
  if (n === undefined || n <= 0) return undefined
  return Math.min(MAX_BUDGET_MINUTES, Math.round(n))
}

/** 再遇见加成的词表：去空、去重、小写归一（仓库还会再 lower 一次），上限 400 覆盖双页摊开 */
function sanitizeLemmas(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const lemma = item.trim().toLowerCase()
    if (!lemma || lemma.length > MAX_ENCOUNTER_ENTRY_LENGTH || seen.has(lemma)) continue
    seen.add(lemma)
    out.push(lemma)
    if (out.length >= MAX_LEMMAS) break
  }
  return out
}

/** 当前页按块分行的正文快照（供多词词组再遇见精确匹配），上限 24KB 防一次传整本 */
function sanitizePageText(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  return trimmed.length > MAX_PAGE_TEXT ? trimmed.slice(0, MAX_PAGE_TEXT) : trimmed
}

const VALID_STATUSES: CardCatalogStatusFilter[] = [
  'all',
  'due',
  'reviewed-today',
  'active',
  'mastered',
  'missing-gloss'
]

function sanitizeCatalogStatus(value: unknown, onlyDue: boolean): CardCatalogStatusFilter {
  const s = asString(value) as CardCatalogStatusFilter
  if (VALID_STATUSES.includes(s)) return s
  return onlyDue ? 'due' : 'all'
}

function sanitizeCatalogKind(value: unknown): CardCatalogKindFilter {
  const k = asString(value)
  if (k === 'word' || k === 'phrase' || k === 'sentence') return k
  return 'all'
}

function sanitizeGroupSessionOrder(value: unknown): GroupSessionOrder {
  const raw = asString(value)
  if (raw === 'catalog') return 'catalog'
  return isReviewOrder(raw) ? raw : 'catalog'
}

/**
 * 总览查询：groupBy 白名单、搜索词 / 分组 key 截断、limit 夹到 1..500。
 * 业务口径（取哪张、怎么排）全在服务层，这里只防呆。
 */
function sanitizeCatalogQuery(raw: unknown): CardCatalogQuery {
  const record = asRecord(raw)
  const groupByRaw = asString(record.groupBy)
  const groupBy =
    groupByRaw === 'added' || groupByRaw === 'due' ? groupByRaw : ('book' as const)
  const groupKeyRaw = record.groupKey
  const preferredGroupKeyRaw = record.preferredGroupKey
  const limit = asOptionalNumber(record.limit)
  const offset = asOptionalNumber(record.offset)
  const onlyDue = record.onlyDue === true
  return {
    groupBy,
    groupKey: typeof groupKeyRaw === 'string' ? groupKeyRaw.slice(0, 200) : null,
    includeFirstGroup: record.includeFirstGroup === true,
    preferredGroupKey:
      typeof preferredGroupKeyRaw === 'string' ? preferredGroupKeyRaw.slice(0, 200) : null,
    skipTotals: record.skipTotals === true,
    query: clip(asString(record.query).trim(), 100),
    onlyDue,
    status: sanitizeCatalogStatus(record.status, onlyDue),
    kind: sanitizeCatalogKind(record.kind),
    limit: limit === undefined ? 200 : Math.min(500, Math.max(1, Math.round(limit))),
    offset: offset === undefined ? 0 : Math.max(0, Math.round(offset))
  }
}

function sanitizeGroupSessionQuery(raw: unknown): CardGroupSessionQuery {
  const record = asRecord(raw)
  const groupByRaw = asString(record.groupBy)
  const groupBy =
    groupByRaw === 'added' || groupByRaw === 'due' ? groupByRaw : ('book' as const)
  const groupKeyRaw = record.groupKey
  const limit = asOptionalNumber(record.limit)
  return {
    groupBy,
    groupKey: typeof groupKeyRaw === 'string' ? groupKeyRaw.slice(0, 200) : null,
    query: clip(asString(record.query).trim(), 100),
    status: sanitizeCatalogStatus(record.status, false),
    kind: sanitizeCatalogKind(record.kind),
    order: sanitizeGroupSessionOrder(record.order),
    limit: limit === undefined ? 200 : Math.min(500, Math.max(1, Math.round(limit)))
  }
}

function sanitizeCardEditInput(raw: unknown): CardEditInput {
  const record = asRecord(raw)
  const patch: CardEditInput = {}
  if (typeof record.surface === 'string') patch.surface = clip(record.surface, MAX_CONTEXT)
  if (typeof record.gloss === 'string') patch.gloss = clip(record.gloss, MAX_SURFACE)
  if (typeof record.context === 'string') patch.context = clip(record.context, MAX_CONTEXT)
  if (typeof record.contextTranslation === 'string') {
    patch.contextTranslation = clip(record.contextTranslation, MAX_TRANSLATION)
  }
  if (typeof record.chapterLabel === 'string') patch.chapterLabel = clip(record.chapterLabel, MAX_LABEL)
  return patch
}

function sanitizeCardIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const id = item.trim()
    if (!id || id.length > 100 || seen.has(id)) continue
    seen.add(id)
    out.push(id)
    if (out.length >= 500) break
  }
  return out
}

function sanitizeGroupRemoveInput(raw: unknown): CardGroupRemoveInput {
  const record = asRecord(raw)
  const groupByRaw = asString(record.groupBy)
  const groupBy =
    groupByRaw === 'added' || groupByRaw === 'due' ? groupByRaw : ('book' as const)
  const onlyDue = record.onlyDue === true
  return {
    groupBy,
    groupKey: clip(asString(record.groupKey), 200),
    onlyDue,
    status: sanitizeCatalogStatus(record.status, onlyDue),
    kind: sanitizeCatalogKind(record.kind),
    query: clip(asString(record.query).trim(), 100)
  }
}

const EXPORT_FORMATS: ReviewExportFormat[] = ['csv', 'tsv', 'markdown']
const EXPORT_EXT: Record<ReviewExportFormat, string> = {
  csv: 'csv',
  tsv: 'tsv',
  markdown: 'md'
}
const EXPORT_FILTER_NAMES: Record<ReviewExportFormat, string> = {
  csv: 'CSV 表格文件',
  tsv: 'TSV 制表符文件',
  markdown: 'Markdown 文档'
}

function sanitizeExportInput(raw: unknown): ReviewExportInput {
  const record = asRecord(raw)
  const fmtRaw = asString(record.format)
  const format: ReviewExportFormat = EXPORT_FORMATS.includes(fmtRaw as ReviewExportFormat)
    ? (fmtRaw as ReviewExportFormat)
    : 'csv'
  const groupByRaw = asString(record.groupBy)
  const groupBy: CardCatalogGroupBy =
    groupByRaw === 'added' || groupByRaw === 'due' ? groupByRaw : 'book'
  return {
    format,
    scope: record.scope === 'filtered' ? 'filtered' : 'all',
    groupBy,
    groupKey: typeof record.groupKey === 'string' ? record.groupKey.slice(0, 200) : null,
    query: clip(asString(record.query).trim(), 100),
    status: sanitizeCatalogStatus(record.status, false),
    kind: sanitizeCatalogKind(record.kind)
  }
}

export function registerReviewIpc(): void {
  ipcMain.handle(
    'review:create',
    (_e, raw: unknown): CardCreateResult => review.createFromSelection(sanitizeCreateInput(raw))
  )

  ipcMain.handle(
    'review:update-context',
    (_e, cardId: unknown, patch: unknown): ReviewCard | null =>
      review.updateContext(asString(cardId), sanitizeContextPatch(patch))
  )

  ipcMain.handle(
    'review:queue',
    (_e, budgetMinutes: unknown): ReviewQueueSnapshot =>
      review.getQueue(sanitizeBudget(budgetMinutes))
  )

  ipcMain.handle(
    'review:set-order',
    (_e, order: unknown): ReviewOrder => review.setReviewOrder(order)
  )

  ipcMain.handle(
    'review:grade',
    (_e, raw: unknown): ReviewGradeResult => review.grade(sanitizeGradeInput(raw))
  )

  ipcMain.handle(
    'review:undo',
    (_e, cardId: unknown): ReviewGradeResult => review.undoGrade(asString(cardId))
  )

  ipcMain.handle('review:master', (_e, cardId: unknown, mastered: unknown): void => {
    review.setMastered(asString(cardId), mastered === true)
  })

  ipcMain.handle(
    'review:master-batch',
    (_e, cardIds: unknown, mastered: unknown): CardBatchResult =>
      review.setMasteredBatch(sanitizeCardIds(cardIds), mastered === true)
  )

  ipcMain.handle(
    'review:update-card',
    (_e, cardId: unknown, patch: unknown): CardEditResult =>
      review.updateCard(asString(cardId), sanitizeCardEditInput(patch))
  )

  ipcMain.handle(
    'review:generate-translation',
    (_e, cardId: unknown, context: unknown): Promise<CardTranslationResult> =>
      review.generateTranslation(asString(cardId), asOptionalString(context))
  )

  ipcMain.handle(
    'review:remove-cards',
    (_e, cardIds: unknown): CardBatchResult => review.removeCards(sanitizeCardIds(cardIds))
  )

  ipcMain.handle(
    'review:remove-group',
    (_e, raw: unknown): CardBatchResult => review.removeGroup(sanitizeGroupRemoveInput(raw))
  )

  ipcMain.handle(
    'review:reset-progress',
    (_e, cardIds: unknown): CardBatchResult => review.resetProgress(sanitizeCardIds(cardIds))
  )

  ipcMain.handle('review:stats', (): ReviewStats => review.getStats())

  ipcMain.handle('review:catalog', (_e, raw: unknown) =>
    review.getCardCatalog(sanitizeCatalogQuery(raw))
  )

  ipcMain.handle('review:group-queue', (_e, raw: unknown) =>
    review.getGroupSessionQueue(sanitizeGroupSessionQuery(raw))
  )

  ipcMain.handle(
    'review:encounter',
    (_e, lemmas: unknown, pageText?: unknown): EncounterResult =>
      review.encounter(sanitizeLemmas(lemmas), sanitizePageText(pageText))
  )

  ipcMain.handle(
    'review:export',
    async (event, rawInput: unknown, explicitPath?: unknown): Promise<ReviewExportResult> => {
      try {
        const input = sanitizeExportInput(rawInput)
        const exported = review.exportCards(input)
        if (!exported.count) {
          return { canceled: false, error: '当前范围内没有可导出的复习卡片' }
        }
        const ext = EXPORT_EXT[exported.format]
        let target: string | null =
          allowsExplicitPaths() && typeof explicitPath === 'string' && explicitPath.trim()
            ? explicitPath.trim()
            : null
        if (!target) {
          const win = BrowserWindow.fromWebContents(event.sender)
          const options: SaveDialogOptions = {
            title: '导出复习卡片',
            buttonLabel: '导出',
            defaultPath: join(
              app.getPath('documents'),
              defaultReviewExportFileName(exported.format)
            ),
            filters: [{ name: EXPORT_FILTER_NAMES[exported.format], extensions: [ext] }],
            properties: ['createDirectory', 'showOverwriteConfirmation']
          }
          const picked = win
            ? await dialog.showSaveDialog(win, options)
            : await dialog.showSaveDialog(options)
          if (picked.canceled || !picked.filePath) return { canceled: true }
          target = picked.filePath
        }
        if (!target.toLowerCase().endsWith(`.${ext}`)) {
          target = `${target}.${ext}`
        }
        const parent = dirname(target)
        if (parent && !existsSync(parent)) mkdirSync(parent, { recursive: true })
        writeFileSync(target, exported.content, 'utf8')
        const bytes = statSync(target).size
        log.info('review cards exported', {
          format: exported.format,
          count: exported.count,
          bytes
        })
        return { canceled: false, path: target, bytes, count: exported.count }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        log.warn('review cards export failed', { message })
        return { canceled: false, error: message }
      }
    }
  )
}
