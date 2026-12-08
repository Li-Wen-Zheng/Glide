/**
 * 书籍 Markdown 导出（core/ 层纯函数，主进程写盘、浏览器预览导出与单元测试共用）。
 *
 * 支持三个可独立勾选的导出块：
 *   - includeNotes：笔记 / 高亮（按章节分组）
 *   - includeDuration：阅读时长汇总（累计、天数、日均、首/末阅读日期）
 *   - includeDaily：每日阅读明细（按天倒序）
 */

import { formatDurationChinese, localDateKey } from '../reading-time.ts'
import type { Book, BookExportOptions, BookReadingStats, Highlight } from '../types'

export interface BookExportPayload {
  book: Pick<Book, 'id' | 'title' | 'author' | 'percent'>
  stats: BookReadingStats
  highlights: Highlight[]
  options: BookExportOptions
  exportedAt?: Date
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

function formatDateTimeLocal(date: Date): string {
  return `${localDateKey(date.getTime())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`
}

/** 清理文件名中的 Windows 非法字符，保留可读书名 */
export function safeExportFileName(title: string, fallback = '未命名图书'): string {
  const cleaned = title
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/\.+$/g, '')
    .trim()
    .slice(0, 80)
  return cleaned || fallback
}

/**
 * 批量导出到同一个文件夹时为每本书分配唯一文件名（`<书名>.md` / `<书名> (2).md`），
 * 避免两本同名或清洗后重名的书互相覆盖。
 */
export function allocateUniqueFileNames(
  books: ReadonlyArray<{ id: string; title: string }>
): Map<string, string> {
  const result = new Map<string, string>()
  const used = new Map<string, number>()

  for (const book of books) {
    const base = safeExportFileName(book.title)
    const lower = base.toLowerCase()
    const count = used.get(lower) ?? 0
    used.set(lower, count + 1)
    const fileName = count === 0 ? `${base}.md` : `${base} (${count + 1}).md`
    result.set(book.id, fileName)
  }

  return result
}

/** 生成单本书的 Markdown 文本 */
export function buildBookExportMarkdown({
  book,
  stats,
  highlights,
  options,
  exportedAt = new Date()
}: BookExportPayload): string {
  const title = book.title?.trim() || '未命名图书'
  const author = book.author?.trim() || '未知作者'
  const percent = Math.round(Math.min(1, Math.max(0, book.percent ?? 0)) * 100)

  const lines: string[] = [
    `# ${title}`,
    '',
    `- 作者：${author}`,
    `- 阅读进度：${percent}%`,
    `- 导出时间：${formatDateTimeLocal(exportedAt)}`,
    ''
  ]

  if (options.includeDuration) {
    const avgSeconds = stats.activeDays > 0 ? Math.round(stats.totalSeconds / stats.activeDays) : 0
    const totalMinutes = Math.round(stats.totalSeconds / 60)
    lines.push('## 阅读时长', '')
    if (stats.totalSeconds > 0) {
      lines.push(`- 累计阅读时长：${formatDurationChinese(stats.totalSeconds)}（共 ${totalMinutes} 分钟）`)
      lines.push(`- 阅读天数：${stats.activeDays} 天（累计 ${stats.sessionCount} 次阅读）`)
      lines.push(`- 日均阅读时长：${formatDurationChinese(avgSeconds)}`)
      if (stats.firstDay) lines.push(`- 首次阅读：${stats.firstDay}`)
      if (stats.lastDay) lines.push(`- 最近阅读：${stats.lastDay}`)
    } else {
      lines.push('暂无阅读时长记录。')
    }
    lines.push('')
  }

  if (options.includeDaily) {
    lines.push('## 每日明细', '')
    if (stats.daily.length > 0) {
      lines.push('| 日期 | 阅读时长 | 阅读次数 | 备注 |')
      lines.push('| --- | --- | --- | --- |')
      for (const day of stats.daily) {
        const note = day.crossMidnightCount > 0 ? '含跨零点整段计入' : ''
        lines.push(
          `| ${day.day} | ${formatDurationChinese(day.durationSeconds)} | ${day.sessionCount} | ${note} |`
        )
      }
    } else {
      lines.push('暂无每日阅读明细。')
    }
    lines.push('')
  }

  if (options.includeNotes) {
    lines.push('## 笔记与高亮', '')
    if (highlights.length > 0) {
      const sorted = [...highlights].sort(
        (a, b) => a.chapterIndex - b.chapterIndex || a.createdAt - b.createdAt
      )
      let lastChapter = ''
      for (const item of sorted) {
        const chapter = item.chapterLabel || `第 ${item.chapterIndex + 1} 章`
        if (chapter !== lastChapter) {
          lines.push(`### ${chapter}`, '')
          lastChapter = chapter
        }
        const quoteLines = item.quote.trim().split(/\r?\n/)
        for (const q of quoteLines) {
          lines.push(`> ${q}`)
        }
        lines.push('')
        if (item.note.trim()) {
          lines.push(item.note.trim(), '')
        }
        const kindLabel = item.kind === 'note' ? '笔记' : '高亮'
        lines.push(`*${kindLabel} · ${formatDateTimeLocal(new Date(item.createdAt))}*`, '')
      }
    } else {
      lines.push('暂无笔记或高亮。', '')
    }
  }

  return `${lines.join('\n').trimEnd()}\n`
}
