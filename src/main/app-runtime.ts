/**
 * 主进程运行时协同状态（防息屏锁、关闭保护、外部打开/Jump List 意图队列、首屏主题解析）。
 *
 * 抽成独立模块供 `main/index.ts` 与 `main/ipc/index.ts` 共享，避免循环依赖。
 */

import { nativeTheme, powerSaveBlocker, type BrowserWindow } from 'electron'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { parseLaunchArgs } from '@core/cliFiles'
import { isReaderTheme, normalizeAppearance, type LaunchIntent, type ReaderTheme } from '@core/types'
import * as settingsRepo from './db/repositories/settings'
import { importBook } from './services/import'
import { refreshWindowsJumpList } from './jump-list'
import log from './logger'
import { errorMessage } from './utils/errors'

const THEME_BG: Record<ReaderTheme, string> = {
  light: '#f7f1e6',
  sepia: '#f3e7d1',
  dark: '#14161b'
}

// ---------------------------------------------------------------- 启动首屏主题

export function resolveStartupTheme(): {
  theme: ReaderTheme
  backgroundColor: string
  titleBarTone: 'light' | 'dark'
} {
  let legacyTheme: ReaderTheme = 'light'
  try {
    const styleRaw = settingsRepo.readSetting('reader_style')
    if (styleRaw) {
      const parsed = JSON.parse(styleRaw) as { theme?: unknown }
      if (isReaderTheme(parsed?.theme)) legacyTheme = parsed.theme
    }
  } catch {
    // 忽略坏配置
  }

  let effective: ReaderTheme = legacyTheme
  try {
    const appRaw = settingsRepo.readSetting('appearance')
    const appearance = normalizeAppearance(appRaw ? JSON.parse(appRaw) : null, legacyTheme)
    effective = appearance.followSystemTheme
      ? nativeTheme.shouldUseDarkColors
        ? 'dark'
        : 'light'
      : appearance.theme
  } catch {
    effective = legacyTheme
  }

  return {
    theme: effective,
    backgroundColor: THEME_BG[effective],
    titleBarTone: effective === 'dark' ? 'dark' : 'light'
  }
}

// ---------------------------------------------------------------- 朗读防息屏

let keepAwakeId: number | null = null

export function setKeepAwake(active: boolean): void {
  if (active) {
    if (keepAwakeId === null || !powerSaveBlocker.isStarted(keepAwakeId)) {
      keepAwakeId = powerSaveBlocker.start('prevent-display-sleep')
    }
    return
  }
  releaseKeepAwake()
}

export function releaseKeepAwake(): void {
  if (keepAwakeId !== null) {
    try {
      if (powerSaveBlocker.isStarted(keepAwakeId)) {
        powerSaveBlocker.stop(keepAwakeId)
      }
    } catch {
      // 忽略退出期异常
    }
    keepAwakeId = null
  }
}

// ---------------------------------------------------------------- 关闭保护

let rendererCloseGuard: string | null = null

export function setCloseGuard(reason: string | null): void {
  const clean = typeof reason === 'string' && reason.trim() ? reason.trim() : null
  rendererCloseGuard = clean
}

export function getCloseGuardReason(): string | null {
  return rendererCloseGuard
}

// ---------------------------------------------------------------- 外部打开 / Jump List 意图队列

let mainWinRef: BrowserWindow | null = null
let rendererReadyForIntents = false
const pendingIntents: LaunchIntent[] = []

export function bindMainWindowForRuntime(win: BrowserWindow | null): void {
  mainWinRef = win
  if (!win) {
    rendererReadyForIntents = false
    rendererCloseGuard = null
  }
}

export function enqueueLaunchIntent(intent: LaunchIntent): void {
  if (rendererReadyForIntents && mainWinRef && !mainWinRef.isDestroyed()) {
    mainWinRef.webContents.send('app:launch-intent', intent)
    return
  }
  pendingIntents.push(intent)
}

export function consumeLaunchIntents(): LaunchIntent[] {
  rendererReadyForIntents = true
  if (pendingIntents.length === 0) return []
  return pendingIntents.splice(0, pendingIntents.length)
}

export async function processExternalBookFiles(filePaths: readonly string[]): Promise<void> {
  if (filePaths.length === 0) return
  const bookIds: string[] = []
  const errors: string[] = []

  for (const filePath of filePaths) {
    try {
      if (!existsSync(filePath)) {
        errors.push(`找不到文件：${basename(filePath)}`)
        continue
      }
      const bytes = new Uint8Array(await readFile(filePath))
      const result = await importBook(basename(filePath), bytes)
      if (!bookIds.includes(result.bookId)) {
        bookIds.push(result.bookId)
      }
    } catch (error) {
      const msg = errorMessage(error)
      log.warn('external file import failed', { filePath, msg })
      errors.push(`${basename(filePath)}：${msg}`)
    }
  }

  if (bookIds.length > 0) {
    refreshWindowsJumpList()
  }
  if (bookIds.length > 0 || errors.length > 0) {
    enqueueLaunchIntent({ kind: 'open-files', bookIds, errors })
  }
}

export function handleLaunchArgv(argv: readonly string[]): void {
  const parsed = parseLaunchArgs(argv)
  if (parsed.openReview) {
    enqueueLaunchIntent({ kind: 'open-review' })
  } else if (parsed.openLibrary) {
    enqueueLaunchIntent({ kind: 'open-library' })
  } else if (parsed.openBookId) {
    enqueueLaunchIntent({ kind: 'open-book', bookId: parsed.openBookId })
  }

  if (parsed.bookFiles.length > 0) {
    void processExternalBookFiles(parsed.bookFiles)
  }
}
