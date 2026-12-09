/**
 * 主窗口尺寸、位置与最大化状态的持久化与事件追踪。
 *
 * - 存放在本地 SQLite `settings` 表（key = `main_window_state`），无需改表结构；
 * - 拖动/缩放期间防抖写盘（300ms），关闭窗口时立即同步落盘；
 * - 最小化或全屏关闭时不覆盖正常窗口尺寸；
 * - 启动还原时结合当前在线显示器工作区做越界/拔屏兜底（见 `@core/windowState`）。
 */

import { screen, type BrowserWindow } from 'electron'
import {
  isUsableWindowRect,
  parseMainWindowState,
  resolveMainWindowBounds,
  type MainWindowState,
  type ResolvedWindowBounds
} from '@core/windowState'
import * as settingsRepo from './db/repositories/settings'
import log from './logger'

const MAIN_WINDOW_STATE_KEY = 'main_window_state'
const SAVE_DEBOUNCE_MS = 300

export interface MainWindowStateTracker {
  /** 窗口完成首次展示（及初始最大化）后打开追踪，避免建窗期内部事件污染已保存状态 */
  markReady: () => void
}

/**
 * 读取已保存的主窗口状态，并结合当前显示器工作区计算出安全的建窗矩形。
 */
export function loadMainWindowBounds(): ResolvedWindowBounds {
  let saved: MainWindowState | null = null
  try {
    saved = parseMainWindowState(settingsRepo.readSetting(MAIN_WINDOW_STATE_KEY))
  } catch (error) {
    log.warn('read main window state failed', error)
  }

  const primaryWorkArea = screen.getPrimaryDisplay().workArea
  const displays = screen.getAllDisplays().map((display) => display.workArea)
  return resolveMainWindowBounds(saved, displays, primaryWorkArea)
}

/**
 * 监听主窗口的尺寸变化、移动、最大化/还原与关闭事件，持续持久化最新状态。
 */
export function trackMainWindowState(
  win: BrowserWindow,
  initialBounds: ResolvedWindowBounds
): MainWindowStateTracker {
  const current: MainWindowState = {
    width: initialBounds.width,
    height: initialBounds.height,
    x: typeof initialBounds.x === 'number' ? initialBounds.x : null,
    y: typeof initialBounds.y === 'number' ? initialBounds.y : null,
    isMaximized: initialBounds.isMaximized
  }

  let ready = false
  let saveTimer: ReturnType<typeof setTimeout> | null = null
  let lastWrittenJson = ''

  const clearSaveTimer = (): void => {
    if (saveTimer !== null) {
      clearTimeout(saveTimer)
      saveTimer = null
    }
  }

  const persistNow = (): void => {
    clearSaveTimer()
    const json = JSON.stringify(current)
    if (json === lastWrittenJson) return
    try {
      settingsRepo.writeSetting(MAIN_WINDOW_STATE_KEY, json)
      lastWrittenJson = json
    } catch (error) {
      log.warn('save main window state failed', error)
    }
  }

  const schedulePersist = (): void => {
    clearSaveTimer()
    saveTimer = setTimeout(() => {
      saveTimer = null
      persistNow()
    }, SAVE_DEBOUNCE_MS)
  }

  const captureNormalBounds = (): void => {
    if (win.isDestroyed()) return
    if (win.isMinimized() || win.isMaximized() || win.isFullScreen()) return
    const rect = win.getBounds()
    if (!isUsableWindowRect(rect)) return
    current.x = rect.x
    current.y = rect.y
    current.width = rect.width
    current.height = rect.height
  }

  const captureNormalBoundsFallback = (): void => {
    if (win.isDestroyed()) return
    const rect = win.getNormalBounds()
    if (!isUsableWindowRect(rect)) return
    current.x = rect.x
    current.y = rect.y
    current.width = rect.width
    current.height = rect.height
  }

  const onNormalGeometryChange = (): void => {
    if (!ready || win.isDestroyed()) return
    if (win.isMinimized() || win.isMaximized() || win.isFullScreen()) return
    captureNormalBounds()
    current.isMaximized = false
    schedulePersist()
  }

  win.on('resize', onNormalGeometryChange)
  win.on('move', onNormalGeometryChange)

  win.on('maximize', () => {
    if (!ready || win.isDestroyed()) return
    if (current.x === null || current.y === null) {
      captureNormalBoundsFallback()
    }
    current.isMaximized = true
    schedulePersist()
  })

  win.on('unmaximize', () => {
    if (!ready || win.isDestroyed()) return
    current.isMaximized = false
    captureNormalBounds()
    schedulePersist()
  })

  win.on('close', () => {
    clearSaveTimer()
    if (!ready || win.isDestroyed()) return

    if (win.isMinimized()) {
      // 最小化时 getBounds() 在 Windows 上会变成 -32000，保留最小化前记录的正常尺寸与最大化标记
      if (current.x === null || current.y === null) {
        captureNormalBoundsFallback()
      }
      persistNow()
      return
    }

    if (win.isFullScreen()) {
      // 全屏关闭时不把全屏尺寸写成普通窗口尺寸
      if (current.x === null || current.y === null) {
        captureNormalBoundsFallback()
      }
      persistNow()
      return
    }

    const maximized = win.isMaximized()
    current.isMaximized = maximized
    if (maximized) {
      if (current.x === null || current.y === null) {
        captureNormalBoundsFallback()
      }
    } else {
      captureNormalBounds()
    }
    persistNow()
  })

  win.on('closed', () => {
    clearSaveTimer()
  })

  return {
    markReady: () => {
      ready = true
    }
  }
}
