import { app, ipcMain } from 'electron'
import { readFileSync, unlinkSync } from 'node:fs'
import type { BookMeta, CoverBytes, InteractionSettings, ParagraphModifier, ReaderStyle } from '@core/types'
import { DEFAULT_INTERACTION, DEFAULT_READER_STYLE } from '@core/types'
import * as booksRepo from '../db/repositories/books'
import * as progressRepo from '../db/repositories/progress'
import * as settingsRepo from '../db/repositories/settings'
import { coverMimeForPath, importBook, saveCover } from '../services/import'
import { registerAiIpc } from './ai'
import { registerVocabIpc } from './vocab'
import { registerDictIpc } from './dict'

const READER_STYLE_KEY = 'reader_style'
const INTERACTION_KEY = 'interaction'

const MODIFIERS: ParagraphModifier[] = ['Shift', 'Alt', 'Control']

/** 只接受白名单里的修饰键，坏数据回落到默认值 */
function sanitizeInteraction(input: unknown): InteractionSettings {
  const raw = (input ?? {}) as Partial<InteractionSettings>
  const modifier = MODIFIERS.includes(raw.paragraphModifier as ParagraphModifier)
    ? (raw.paragraphModifier as ParagraphModifier)
    : DEFAULT_INTERACTION.paragraphModifier
  return { paragraphModifier: modifier }
}

/** 只接受合理范围内的字号/行高，防止坏数据把界面搞崩 */
function sanitizeStyle(input: unknown): ReaderStyle {
  const raw = (input ?? {}) as Partial<ReaderStyle>
  const clamp = (v: unknown, min: number, max: number, fallback: number): number => {
    const n = typeof v === 'number' ? v : Number(v)
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback
  }
  return {
    fontSize: clamp(raw.fontSize, 12, 32, DEFAULT_READER_STYLE.fontSize),
    lineHeight: clamp(raw.lineHeight, 1.2, 2.4, DEFAULT_READER_STYLE.lineHeight),
    theme: raw.theme === 'sepia' || raw.theme === 'dark' ? raw.theme : 'light',
    justify: raw.justify !== false,
    flow: raw.flow === 'scrolled' ? 'scrolled' : 'paginated'
  }
}

export function registerIpc(): void {
  ipcMain.handle('app:get-version', () => app.getVersion())
  ipcMain.handle('app:get-data-dir', () => app.getPath('userData'))

  ipcMain.handle('books:list', () => booksRepo.listBooks())

  ipcMain.handle('books:import', (_e, name: string, bytes: Uint8Array) => importBook(name, bytes))

  ipcMain.handle('books:read', (_e, id: string) => {
    const path = booksRepo.getAbsoluteFilePath(id)
    if (!path) throw new Error('这本书不在书库里')
    return readFileSync(path)
  })

  ipcMain.handle('books:cover', (_e, id: string): CoverBytes | null => {
    const path = booksRepo.getAbsoluteCoverPath(id)
    if (!path) return null
    try {
      return { bytes: readFileSync(path), mime: coverMimeForPath(path) }
    } catch {
      // 封面文件被用户手动删掉了：当作没有封面，不要让整个书库报错
      return null
    }
  })

  ipcMain.handle(
    'books:save-meta',
    (_e, id: string, meta: BookMeta, cover: CoverBytes | null) => {
      booksRepo.updateMeta(id, meta)
      if (cover && cover.bytes?.length) saveCover(id, cover)
    }
  )

  ipcMain.handle('books:touch', (_e, id: string) => booksRepo.markOpened(id))

  ipcMain.handle('books:remove', (_e, id: string) => {
    const files = booksRepo.deleteBook(id)
    for (const file of [files.file, files.cover]) {
      if (!file) continue
      try {
        unlinkSync(file)
      } catch {
        // 文件可能已被用户删除，或仍被占用；记录已清掉就算完成
      }
    }
  })

  ipcMain.handle('progress:get', (_e, bookId: string) => progressRepo.getProgress(bookId))

  ipcMain.handle('progress:save', (_e, bookId: string, cfi: string | null, fraction: number) => {
    const safeFraction = Number.isFinite(fraction) ? Math.min(1, Math.max(0, fraction)) : 0
    progressRepo.saveProgress(bookId, cfi, safeFraction)
  })

  ipcMain.handle('settings:get-reader-style', () => {
    const raw = settingsRepo.readSetting(READER_STYLE_KEY)
    if (!raw) return DEFAULT_READER_STYLE
    try {
      return sanitizeStyle(JSON.parse(raw))
    } catch {
      return DEFAULT_READER_STYLE
    }
  })

  ipcMain.handle('settings:save-reader-style', (_e, style: ReaderStyle) => {
    settingsRepo.writeSetting(READER_STYLE_KEY, JSON.stringify(sanitizeStyle(style)))
  })

  ipcMain.handle('settings:get-interaction', () => {
    const raw = settingsRepo.readSetting(INTERACTION_KEY)
    if (!raw) return DEFAULT_INTERACTION
    try {
      return sanitizeInteraction(JSON.parse(raw))
    } catch {
      return DEFAULT_INTERACTION
    }
  })

  ipcMain.handle('settings:save-interaction', (_e, input: InteractionSettings) => {
    const clean = sanitizeInteraction(input)
    settingsRepo.writeSetting(INTERACTION_KEY, JSON.stringify(clean))
    return clean
  })

  registerAiIpc()
  registerVocabIpc()
  registerDictIpc()
}
