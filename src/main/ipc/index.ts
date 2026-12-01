import { app, BrowserWindow, ipcMain } from 'electron'
import { readFileSync, unlinkSync } from 'node:fs'
import type {
  AppearanceSettings,
  BookMeta,
  BookPageMap,
  CoverBytes,
  InteractionSettings,
  LatinFont,
  PageTurnMode,
  ReaderFont,
  ReaderSpreadMode,
  ReaderStyle,
  SelectionModifier
} from '@core/types'
import {
  AI_FONT_SIZE_MAX,
  AI_FONT_SIZE_MIN,
  DEFAULT_INTERACTION,
  DEFAULT_READER_STYLE,
  isReaderTheme,
  normalizeAppearance
} from '@core/types'
import { DEFAULT_SHORTCUTS, sanitizeShortcuts } from '@core/shortcuts'
import type { ShortcutMap } from '@core/shortcuts'
import * as booksRepo from '../db/repositories/books'
import * as progressRepo from '../db/repositories/progress'
import * as settingsRepo from '../db/repositories/settings'
import * as bookStylesRepo from '../db/repositories/bookStyles'
import { coverMimeForPath, importBook, saveCover } from '../services/import'
import { registerAiIpc } from './ai'
import { registerBackupIpc } from './backup'
import { registerBookmarksIpc } from './bookmarks'
import { registerEudicIpc } from './eudic'
import { registerHighlightsIpc } from './highlights'
import { registerReaderIpc } from './reader'
import { registerTtsIpc } from './tts'
import { titleBarOverlay, usesCustomChrome, type TitleBarTone } from '../window-chrome'
import log from '../logger'

const READER_STYLE_KEY = 'reader_style'
const INTERACTION_KEY = 'interaction'
const APPEARANCE_KEY = 'appearance'
const SHORTCUTS_KEY = 'shortcuts'
/** 全书页数缓存的 key 前缀；一本书只留一份，换排版/窗口尺寸会被覆盖 */
const PAGE_MAP_PREFIX = 'page_map:'

const MODIFIERS: SelectionModifier[] = ['Shift', 'Alt', 'Control']
const FONTS: ReaderFont[] = ['serif', 'sans', 'kai', 'fangsong', 'system']
const LATIN_FONTS: LatinFont[] = ['literata', 'georgia', 'palatino', 'charter', 'system']
const PAGE_TURNS: PageTurnMode[] = ['instant', 'slide']
const SPREAD_MODES: ReaderSpreadMode[] = ['auto', 'single', 'double']

/** 旧版本把修饰键存在 paragraphModifier 里；迁移到 sentenceModifier 时读旧键兜底 */
function sanitizeInteraction(input: unknown): InteractionSettings {
  const raw = (input ?? {}) as Partial<InteractionSettings> & { paragraphModifier?: unknown }
  const candidate = raw.sentenceModifier ?? raw.paragraphModifier
  const modifier = MODIFIERS.includes(candidate as SelectionModifier)
    ? (candidate as SelectionModifier)
    : DEFAULT_INTERACTION.sentenceModifier
  // 老数据没有 paragraphSelection：默认开（只有显式 false 才算关）
  const paragraphSelection = raw.paragraphSelection !== false
  // 悬停单词是否画底色：老数据没有这个字段时默认开（只有显式 false 才算关）
  const hoverInk = raw.hoverInk !== false
  return { sentenceModifier: modifier, paragraphSelection, hoverInk }
}

/** 只接受合理范围内的字号/行高/段距，防止坏数据把界面搞崩 */
function sanitizeStyle(input: unknown): ReaderStyle {
  const raw = (input ?? {}) as Partial<ReaderStyle>
  const clamp = (v: unknown, min: number, max: number, fallback: number): number => {
    const n = typeof v === 'number' ? v : Number(v)
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback
  }
  return {
    fontSize: clamp(raw.fontSize, 12, 32, DEFAULT_READER_STYLE.fontSize),
    lineHeight: clamp(raw.lineHeight, 1.2, 2.4, DEFAULT_READER_STYLE.lineHeight),
    paragraphSpacing: clamp(raw.paragraphSpacing, 0, 2, DEFAULT_READER_STYLE.paragraphSpacing),
    fontFamily: FONTS.includes(raw.fontFamily as ReaderFont)
      ? (raw.fontFamily as ReaderFont)
      : DEFAULT_READER_STYLE.fontFamily,
    latinFont: LATIN_FONTS.includes(raw.latinFont as LatinFont)
      ? (raw.latinFont as LatinFont)
      : DEFAULT_READER_STYLE.latinFont,
    theme: raw.theme === 'sepia' || raw.theme === 'dark' ? raw.theme : 'light',
    justify: raw.justify !== false,
    flow: raw.flow === 'scrolled' ? 'scrolled' : 'paginated',
    // 旧数据没有 pageTurn / 已下线的 curl：按 instant 处理，不硬塞成会截图的重动画
    pageTurn: PAGE_TURNS.includes(raw.pageTurn as PageTurnMode)
      ? (raw.pageTurn as PageTurnMode)
      : DEFAULT_READER_STYLE.pageTurn,
    // 旧数据没有 spread：按 auto 处理，跟窗口走（非法值也一样）
    spread: SPREAD_MODES.includes(raw.spread as ReaderSpreadMode)
      ? (raw.spread as ReaderSpreadMode)
      : DEFAULT_READER_STYLE.spread,
    // 只有显式关掉才隐藏：旧数据没有这个字段时保持"有按钮"
    pageButtons: raw.pageButtons !== false,
    aiFontSize: clamp(
      raw.aiFontSize,
      AI_FONT_SIZE_MIN,
      AI_FONT_SIZE_MAX,
      DEFAULT_READER_STYLE.aiFontSize
    )
  }
}

/** 全局排版 = 最近一次使用的排版，新书第一次打开时继承它 */
function readGlobalStyle(): ReaderStyle {
  const raw = settingsRepo.readSetting(READER_STYLE_KEY)
  if (!raw) return DEFAULT_READER_STYLE
  try {
    return sanitizeStyle(JSON.parse(raw))
  } catch {
    return DEFAULT_READER_STYLE
  }
}

/**
 * 全局外观 = 开合样式 + 全局主题。
 *
 * 主题以前存在全局排版里（ReaderStyle.theme），这一轮才提升成全局字段：
 * 老数据没有 theme 时用全局排版的主题兜底，并把迁移结果回写一次，
 * 之后读到的就是完整数据，不用每次都再算。
 */
function readAppearance(): AppearanceSettings {
  const legacyTheme = readGlobalStyle().theme
  const raw = settingsRepo.readSetting(APPEARANCE_KEY)
  let parsed: unknown = null
  if (raw) {
    try {
      parsed = JSON.parse(raw)
    } catch {
      // 坏 JSON 当作没有记录，下面按默认值 + legacy 主题重建
      parsed = null
    }
  }
  const clean = normalizeAppearance(parsed, legacyTheme)
  const storedTheme = (parsed as { theme?: unknown } | null)?.theme
  if (!raw || !isReaderTheme(storedTheme)) {
    settingsRepo.writeSetting(APPEARANCE_KEY, JSON.stringify(clean))
  }
  return clean
}

/** 阅读器快捷键：坏 JSON / 缺字段都回落到默认，永远返回一张完整的表 */
function readShortcuts(): ShortcutMap {
  const raw = settingsRepo.readSetting(SHORTCUTS_KEY)
  if (!raw) return DEFAULT_SHORTCUTS
  try {
    return sanitizeShortcuts(JSON.parse(raw))
  } catch {
    return DEFAULT_SHORTCUTS
  }
}

export function registerIpc(): void {
  ipcMain.handle('app:get-version', () => app.getVersion())
  ipcMain.handle('app:get-data-dir', () => app.getPath('userData'))

  /**
   * 隐藏系统标题栏后，原生窗口按钮是直接压在页面上的：夜间阅读时纸底变深，
   * 深墨色符号会看不见。渲染层切主题时把 tone 递过来，这里只换符号色，
   * 底色始终透明（背景由页面自己画）。
   */
  ipcMain.handle('app:set-titlebar-tone', (event, tone: TitleBarTone) => {
    if (!usesCustomChrome) return
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win || win.isDestroyed()) return
    win.setTitleBarOverlay(titleBarOverlay(tone === 'dark' ? 'dark' : 'light'))
  })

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
    // 书没了，页数缓存也跟着清掉，别在 settings 里留孤儿
    settingsRepo.deleteSetting(PAGE_MAP_PREFIX + id)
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

  ipcMain.handle('settings:get-reader-style', (_e, bookId?: string | null) => {
    if (bookId) {
      const stored = bookStylesRepo.readBookStyle(bookId)
      if (stored) {
        try {
          return sanitizeStyle(JSON.parse(stored))
        } catch {
          // 书里的样式坏了就回落到全局，不要让阅读器起不来
        }
      }
    }
    return readGlobalStyle()
  })

  ipcMain.handle(
    'settings:save-reader-style',
    (_e, style: ReaderStyle, bookId?: string | null) => {
      const clean = sanitizeStyle(style)
      const json = JSON.stringify(clean)
      if (bookId) bookStylesRepo.writeBookStyle(bookId, json)
      // 全局永远是"最近一次使用"：新书第一次打开就继承这套排版
      settingsRepo.writeSetting(READER_STYLE_KEY, json)
    }
  )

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

  ipcMain.handle('settings:get-appearance', () => readAppearance())

  ipcMain.handle('settings:save-appearance', (_e, input: AppearanceSettings) => {
    // 旧界面可能只传 { motion }：缺 theme 时继承当前全局排版主题，不要硬切成 light
    const clean = normalizeAppearance(input, readGlobalStyle().theme)
    settingsRepo.writeSetting(APPEARANCE_KEY, JSON.stringify(clean))
    return clean
  })

  ipcMain.handle('settings:get-page-map', (_e, bookId: string) => {
    if (!bookId) return null
    const raw = settingsRepo.readSetting(PAGE_MAP_PREFIX + bookId)
    if (!raw) return null
    try {
      const parsed = JSON.parse(raw) as BookPageMap
      if (!Array.isArray(parsed?.perSection) || typeof parsed.total !== 'number') return null
      return parsed
    } catch {
      return null
    }
  })

  ipcMain.handle('settings:save-page-map', (_e, bookId: string, map: BookPageMap) => {
    if (!bookId || !Array.isArray(map?.perSection)) return
    settingsRepo.writeSetting(PAGE_MAP_PREFIX + bookId, JSON.stringify({ ...map, savedAt: Date.now() }))
  })

  ipcMain.handle('settings:get-shortcuts', () => readShortcuts())

  ipcMain.handle('settings:save-shortcuts', (_e, input: unknown) => {
    // 冲突（两个动作抢同一个键）由渲染层的录入界面负责解除；这里只负责挡住坏数据
    const clean = sanitizeShortcuts(input)
    settingsRepo.writeSetting(SHORTCUTS_KEY, JSON.stringify(clean))
    return clean
  })

  // 渲染进程的未捕获错误：只写盘，不回执（排障用，不能反过来拖慢界面）
  ipcMain.on('app:log-error', (_event, message: unknown) => {
    if (typeof message === 'string' && message.trim()) log.error('[renderer]', message.slice(0, 2000))
  })

  registerAiIpc()
  registerBackupIpc()
  registerBookmarksIpc()
  registerEudicIpc()
  registerHighlightsIpc()
  registerReaderIpc()
  registerTtsIpc()
}
