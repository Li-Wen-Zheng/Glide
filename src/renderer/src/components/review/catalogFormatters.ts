/**
 * 「全部卡片」目录页的公共标签映射与日期分组格式化工具。
 */
import type { CardCatalogCard, CardCatalogGroup, CardCatalogGroupBy, CardKind } from '@core/types'

export const KIND_SHORT: Record<CardKind, string> = {
  word: '单词',
  phrase: '词组',
  sentence: '句子'
}

export type ConfirmAction =
  | { kind: 'delete-one'; card: CardCatalogCard }
  | { kind: 'delete-batch'; ids: string[] }
  | { kind: 'delete-group'; group: CardCatalogGroup }
  | { kind: 'reset-one'; card: CardCatalogCard }
  | { kind: 'reset-batch'; ids: string[] }

/** 到期标签：已到期、今天、明天、N月N日（跨年带上年份） */
export function formatDue(timestamp: number): { text: string; tone: 'due' | 'today' | 'future' } {
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const day = new Date(timestamp)
  day.setHours(0, 0, 0, 0)
  const diff = Math.round((day.getTime() - today.getTime()) / 86_400_000)
  if (diff < 0) return { text: '已到期', tone: 'due' }
  if (diff === 0) return { text: '今天', tone: 'today' }
  if (diff === 1) return { text: '明天', tone: 'future' }
  const sameYear = day.getFullYear() === today.getFullYear()
  const text = sameYear
    ? `${day.getMonth() + 1}月${day.getDate()}日`
    : `${day.getFullYear()}年${day.getMonth() + 1}月${day.getDate()}日`
  return { text, tone: 'future' }
}

/** 日期分组的 key 是 YYYY-MM-DD（或到期分组的 'mastered'），补「今天 / 明天 / 昨天 / 已过期 N 天」 */
export function formatDayKey(groupBy: CardCatalogGroupBy, key: string): string {
  if (key === 'mastered') return '已掌握（已毕业）'
  const [year, month, date] = key.split('-').map(Number)
  if (!year || !month || !date) return key
  const value = new Date(year, month - 1, date)
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const diff = Math.round((value.getTime() - today.getTime()) / 86_400_000)
  if (diff === 0) return '今天'
  if (diff === 1) return '明天'
  if (diff === -1) return groupBy === 'due' ? '昨天（已过期 1 天）' : '昨天'
  const weekday = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][value.getDay()]
  const datePart =
    year === today.getFullYear()
      ? `${month}月${date}日 · ${weekday}`
      : `${year}年${month}月${date}日 · ${weekday}`
  if (groupBy === 'due' && diff < -1) {
    return `${datePart} · 已过期 ${Math.abs(diff)} 天`
  }
  return datePart
}

export function groupLabel(groupBy: CardCatalogGroupBy, group: CardCatalogGroup): string {
  if (groupBy === 'book') return group.label
  return formatDayKey(groupBy, group.key)
}
