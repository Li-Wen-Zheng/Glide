import { dialog, ipcMain } from 'electron'
import { writeFile } from 'node:fs/promises'
import type { ReviewRating, VocabInput, VocabPatch } from '@core/types'
import * as vocabRepo from '../db/repositories/vocab'
import * as reviewRepo from '../db/repositories/review'
import { createCard, grade } from '../services/srs'

const formatTime = (ms: number | null): string =>
  ms ? new Date(ms).toLocaleString('zh-CN', { hour12: false }) : ''

/** CSV 字段转义：含逗号/引号/换行的字段要用双引号包起来，内部引号翻倍 */
function csvCell(value: unknown): string {
  const text = value === null || value === undefined ? '' : String(value)
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

export function registerVocabIpc(): void {
  ipcMain.handle('vocab:add', (_e, input: VocabInput) => {
    const result = vocabRepo.addWord(input)
    // 新词立刻建复习卡，due 设为现在 → 当天就能进复习队列
    if (!result.duplicate) createCard(result.id)
    return result
  })

  ipcMain.handle('vocab:list', (_e, query?: string) => vocabRepo.listWords(query))
  ipcMain.handle('vocab:update', (_e, id: string, patch: VocabPatch) =>
    vocabRepo.updateWord(id, patch)
  )
  ipcMain.handle('vocab:remove', (_e, id: string) => vocabRepo.deleteWord(id))

  ipcMain.handle('vocab:export-csv', async (_e, targetPath?: string) => {
    const words = vocabRepo.listWords()
    if (!words.length) return { path: null, count: 0 }

    const header = ['内容', '释义', '书名', '原句', '下次复习', '复习次数', '收藏时间']
    const rows = words.map((word) =>
      [
        word.term,
        word.definition ?? '',
        word.bookTitle ?? '',
        word.sentence ?? '',
        formatTime(word.dueAt),
        word.reps,
        formatTime(word.createdAt)
      ]
        .map(csvCell)
        .join(',')
    )
    // 开头加 BOM：Excel 打开 UTF-8 CSV 时靠它识别编码，否则中文全是乱码
    const csv = '\uFEFF' + [header.join(','), ...rows].join('\r\n')

    // 指定路径时跳过系统对话框（自动化测试 / 将来的命令行导出都走这条路）
    if (targetPath) {
      await writeFile(targetPath, csv, 'utf8')
      return { path: targetPath, count: words.length }
    }

    const { canceled, filePath } = await dialog.showSaveDialog({
      title: '导出生词本',
      defaultPath: `ayreader-vocab-${new Date().toISOString().slice(0, 10)}.csv`,
      filters: [{ name: 'CSV', extensions: ['csv'] }]
    })
    if (canceled || !filePath) return { path: null, count: 0 }

    await writeFile(filePath, csv, 'utf8')
    return { path: filePath, count: words.length }
  })

  ipcMain.handle('review:due', (_e, limit?: number) => reviewRepo.listDue(limit ?? 50))
  ipcMain.handle('review:grade', (_e, wordId: string, rating: ReviewRating) => grade(wordId, rating))
  ipcMain.handle('review:stats', () => reviewRepo.stats())
}
