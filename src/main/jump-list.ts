/**
 * Windows 任务栏右键快捷列表（Jump List）：最近阅读的书 + 今日复习 / 打开书库入口。
 */

import { app } from 'electron'
import * as booksRepo from './db/repositories/books'
import log from './logger'

const MAX_RECENT_BOOKS = 5

function buildTaskArgs(flag: string): string {
  if (app.isPackaged) return flag
  return `"${app.getAppPath()}" ${flag}`
}

export function refreshWindowsJumpList(): void {
  if (process.platform !== 'win32') return
  try {
    const books = booksRepo.listBooks()
    const recent = books
      .filter((book) => typeof book.lastOpenedAt === 'number' && book.lastOpenedAt > 0)
      .sort((a, b) => (b.lastOpenedAt ?? 0) - (a.lastOpenedAt ?? 0))
      .slice(0, MAX_RECENT_BOOKS)

    const categories: Electron.JumpListCategory[] = []

    if (recent.length > 0) {
      categories.push({
        type: 'custom',
        name: '最近阅读',
        items: recent.map((book) => ({
          type: 'task' as const,
          title: book.title.slice(0, 60),
          description: book.author ? `${book.title} — ${book.author}` : book.title,
          program: process.execPath,
          args: buildTaskArgs(`--open-book=${book.id}`),
          iconPath: process.execPath,
          iconIndex: 0
        }))
      })
    }

    categories.push({
      type: 'tasks',
      items: [
        {
          type: 'task',
          title: '开始今日复习',
          description: '直接进入 Glide 今日间隔复习',
          program: process.execPath,
          args: buildTaskArgs('--open-review'),
          iconPath: process.execPath,
          iconIndex: 0
        },
        {
          type: 'task',
          title: '打开书库',
          description: '打开 Glide 书库首页',
          program: process.execPath,
          args: buildTaskArgs('--open-library'),
          iconPath: process.execPath,
          iconIndex: 0
        }
      ]
    })

    app.setJumpList(categories)
  } catch (error) {
    log.warn('refreshWindowsJumpList failed', error)
  }
}
