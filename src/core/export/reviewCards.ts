/**
 * 复习卡片独立导出（core/ 层纯函数，可优化项 #14）。
 *
 * 支持 CSV（UTF-8 BOM，Excel 友好）、TSV（制表符分隔，Anki 等记忆软件可直接导入）
 * 与 Markdown（按出处书目分组的可读笔记清单）三种轻量格式。
 * 统一输出字段：词条、释义、原句、译文、出处（附类型列）。
 */

import { localDateKey } from '../reading-time.ts'
import type { CardKind, ReviewExportFormat } from '../types'

export type { ReviewExportFormat }

export interface ReviewExportCardRow {
  kind: CardKind
  surface: string
  gloss: string
  context: string
  contextTranslation: string
  bookTitle: string | null
  chapterLabel: string
}

export interface ReviewExportPayload {
  title?: string
  scopeLabel?: string
  cards: ReadonlyArray<ReviewExportCardRow>
  exportedAt?: Date
}

const KIND_LABELS: Record<CardKind, string> = {
  word: '单词',
  phrase: '词组',
  sentence: '句子'
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

function formatDateTimeLocal(date: Date): string {
  return `${localDateKey(date.getTime())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`
}

/** 卡片出处文本：《书名》 · 章节（缺哪项略哪项，均无时返回空串） */
export function formatReviewCardSource(
  card: Pick<ReviewExportCardRow, 'bookTitle' | 'chapterLabel'>
): string {
  const parts: string[] = []
  const title = card.bookTitle?.trim()
  const chapter = card.chapterLabel.trim()
  if (title) parts.push(`《${title}》`)
  if (chapter) parts.push(chapter)
  return parts.join(' · ')
}

function cardSurfaceText(card: ReviewExportCardRow): string {
  const surface = card.surface.trim()
  if (surface) return surface
  return card.context.trim()
}

function csvCell(value: string): string {
  return `"${value.replace(/"/g, '""')}"`
}

function tsvCell(value: string): string {
  return value.replace(/[\t\r\n]+/g, ' ').trim()
}

function toTabularRows(cards: ReadonlyArray<ReviewExportCardRow>): string[][] {
  const header = ['词条', '释义', '原句', '译文', '出处', '类型']
  const rows = cards.map((card) => [
    cardSurfaceText(card),
    card.gloss.trim(),
    card.context.trim(),
    card.contextTranslation.trim(),
    formatReviewCardSource(card),
    KIND_LABELS[card.kind] ?? card.kind
  ])
  return [header, ...rows]
}

export function formatReviewCardsCsv(payload: ReviewExportPayload): string {
  const rows = toTabularRows(payload.cards)
  return '\uFEFF' + rows.map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n'
}

export function formatReviewCardsTsv(payload: ReviewExportPayload): string {
  const rows = toTabularRows(payload.cards)
  return '\uFEFF' + rows.map((row) => row.map(tsvCell).join('\t')).join('\r\n') + '\r\n'
}

export function formatReviewCardsMarkdown(payload: ReviewExportPayload): string {
  const now = payload.exportedAt ?? new Date()
  const title = payload.title?.trim() || '复习卡片导出'
  const lines: string[] = [
    `# ${title}`,
    '',
    `> 导出时间：${formatDateTimeLocal(now)} · 共 ${payload.cards.length} 张卡片${
      payload.scopeLabel?.trim() ? ` · ${payload.scopeLabel.trim()}` : ''
    }`,
    ''
  ]

  if (payload.cards.length === 0) {
    lines.push('暂无符合条件的卡片。', '')
    return lines.join('\n')
  }

  // 按书名聚合输出，同书内的卡片保持原列表顺序
  const groups = new Map<string, ReviewExportCardRow[]>()
  for (const card of payload.cards) {
    const groupTitle = card.bookTitle?.trim() ? `《${card.bookTitle.trim()}》` : '导入卡片（无出处）'
    const bucket = groups.get(groupTitle)
    if (bucket) bucket.push(card)
    else groups.set(groupTitle, [card])
  }

  for (const [groupTitle, items] of groups) {
    lines.push(`## ${groupTitle}（${items.length}）`, '')
    for (const card of items) {
      const kindLabel = KIND_LABELS[card.kind] ?? card.kind
      const heading =
        card.kind === 'sentence'
          ? card.surface.trim() || '整句摘录'
          : cardSurfaceText(card)
      lines.push(`### ${heading} \`${kindLabel}\``, '')
      if (card.gloss.trim()) {
        lines.push(`- **释义**：${card.gloss.trim()}`)
      }
      if (card.context.trim()) {
        lines.push(`- **原句**：${card.context.trim()}`)
      }
      if (card.contextTranslation.trim()) {
        lines.push(`- **译文**：${card.contextTranslation.trim()}`)
      }
      const source = formatReviewCardSource(card)
      if (source) {
        lines.push(`- **出处**：${source}`)
      }
      lines.push('')
    }
  }

  return lines.join('\n')
}

export function formatReviewCardsExport(
  format: ReviewExportFormat,
  payload: ReviewExportPayload
): string {
  if (format === 'tsv') return formatReviewCardsTsv(payload)
  if (format === 'markdown') return formatReviewCardsMarkdown(payload)
  return formatReviewCardsCsv(payload)
}

export function defaultReviewExportFileName(
  format: ReviewExportFormat,
  now = new Date()
): string {
  const stamp = localDateKey(now.getTime())
  const ext = format === 'markdown' ? 'md' : format
  return `glide-review-cards-${stamp}.${ext}`
}
