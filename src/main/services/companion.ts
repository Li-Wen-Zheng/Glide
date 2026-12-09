/**
 * 伴读独立窗口服务（查词 / AI 翻译 / 普通机翻共用一个外部独立小窗）。
 *
 * 负责：
 * - 创建、复用与销毁无边框独立 BrowserWindow（复用同一份渲染 bundle 与 preload）；
 * - 跟随主窗口最小化/隐藏/恢复/关闭；
 * - 磁吸到主窗口左/右外边缘并随主窗口移动/缩放实时同步；
 * - 固定到屏幕（始终置顶，不随主窗口走但可自由拖动）；
 * - 高 DPI 精准拖拽（基于 screen.getCursorScreenPoint DIP 坐标）：支持从主窗拖出撕离、
 *   外窗拖动磁吸与拖回主窗收回、八向调节宽高；
 * - 持久化窗口宽度/高度/位置与吸附偏好到 settings 表。
 */

import { BrowserWindow, screen, shell } from 'electron'
import { join } from 'node:path'
import {
  BOOK_PREVIEW_DEFAULT_WIDTH,
  BOOK_PREVIEW_MIN_EXTERNAL_WIDTH,
  COMPANION_DEFAULT_HEIGHT,
  COMPANION_DEFAULT_WIDTH,
  COMPANION_MIN_HEIGHT,
  COMPANION_MIN_WIDTH,
  clampCompanionHeight,
  clampCompanionWidth,
  clampRectToWorkArea,
  computeDockedBounds,
  computeInitialPopupBounds,
  computeResizedBounds,
  detectEdgeSnap,
  isPointInsideReattachZone,
  resolveExternalTilePlacement,
  type CompanionDockSide,
  type CompanionResizeDir,
  type ScreenRect
} from '@core/companion'
import type {
  CompanionAction,
  CompanionCommand,
  CompanionOpenOptions,
  CompanionPayload,
  CompanionWindowState,
  ReaderTheme
} from '@core/types'
import * as settingsRepo from '../db/repositories/settings'
import { installContextMenu } from '../context-menu'
import log from '../logger'

const COMPANION_PREF_KEY = 'companion_window_pref'

interface CompanionPref {
  width: number
  bookPreviewWidth: number
  height: number
  dockSide: CompanionDockSide
  pinnedToScreen: boolean
  freeX: number | null
  freeY: number | null
}

const DEFAULT_PREF: CompanionPref = {
  width: COMPANION_DEFAULT_WIDTH,
  bookPreviewWidth: BOOK_PREVIEW_DEFAULT_WIDTH,
  height: COMPANION_DEFAULT_HEIGHT,
  dockSide: 'right',
  pinnedToScreen: false,
  freeX: null,
  freeY: null
}

const THEME_BG: Record<ReaderTheme, string> = {
  light: '#f7f1e6',
  sepia: '#f1e6cf',
  dark: '#171a20'
}

type DragSession =
  | {
      kind: 'drag-out'
      offsetX: number
      offsetY: number
      width: number
      height: number
      snappedSide: CompanionDockSide
    }
  | {
      kind: 'window-drag'
      offsetX: number
      offsetY: number
      freeWidth: number
      freeHeight: number
      currentSide: CompanionDockSide
    }
  | {
      kind: 'window-resize'
      dir: CompanionResizeDir
      startCursorX: number
      startCursorY: number
      startBounds: ScreenRect
    }

let mainWindowRef: BrowserWindow | null = null
let companionWindow: BrowserWindow | null = null
let companionLoaded = false
let currentPayload: CompanionPayload | null = null
let hiddenByMain = false
let dragSession: DragSession | null = null
let programmaticMove = false

let state: CompanionWindowState = {
  open: false,
  dockSide: null,
  pinnedToScreen: false,
  bounds: null,
  reattachHint: false
}

let pref: CompanionPref = { ...DEFAULT_PREF }
let prefLoaded = false

function loadPref(): CompanionPref {
  if (prefLoaded) return pref
  prefLoaded = true
  try {
    const raw = settingsRepo.readSetting(COMPANION_PREF_KEY)
    if (!raw) return pref
    const parsed = JSON.parse(raw) as Partial<CompanionPref>
    const dockSide: CompanionDockSide =
      parsed.dockSide === 'left' || parsed.dockSide === 'right' ? parsed.dockSide : null
    pref = {
      width:
        typeof parsed.width === 'number' && Number.isFinite(parsed.width)
          ? clampCompanionWidth(parsed.width)
          : DEFAULT_PREF.width,
      bookPreviewWidth:
        typeof parsed.bookPreviewWidth === 'number' && Number.isFinite(parsed.bookPreviewWidth)
          ? clampCompanionWidth(parsed.bookPreviewWidth)
          : DEFAULT_PREF.bookPreviewWidth,
      height:
        typeof parsed.height === 'number' && Number.isFinite(parsed.height)
          ? Math.max(COMPANION_MIN_HEIGHT, Math.round(parsed.height))
          : DEFAULT_PREF.height,
      dockSide,
      pinnedToScreen: parsed.pinnedToScreen === true,
      freeX: typeof parsed.freeX === 'number' && Number.isFinite(parsed.freeX) ? Math.round(parsed.freeX) : null,
      freeY: typeof parsed.freeY === 'number' && Number.isFinite(parsed.freeY) ? Math.round(parsed.freeY) : null
    }
  } catch {
    pref = { ...DEFAULT_PREF }
  }
  return pref
}

function savePref(): void {
  try {
    settingsRepo.writeSetting(COMPANION_PREF_KEY, JSON.stringify(pref))
  } catch (error) {
    log.warn('save companion pref failed', error)
  }
}

function isBookPreviewActive(): boolean {
  return currentPayload?.kind === 'book-preview'
}

function activePreferredWidth(p: CompanionPref): number {
  return isBookPreviewActive() ? p.bookPreviewWidth : p.width
}

function setActivePreferredWidth(p: CompanionPref, width: number): void {
  const clamped = clampCompanionWidth(width)
  if (isBookPreviewActive()) {
    p.bookPreviewWidth = clamped
  } else {
    p.width = clamped
  }
}

function lockCompanionZoom(win: BrowserWindow): void {
  const contents = win.webContents
  const enforce = (): void => {
    if (contents.isDestroyed()) return
    if (contents.getZoomLevel() !== 0 || contents.getZoomFactor() !== 1) {
      contents.setZoomMode('default')
      contents.setZoomLevel(0)
      contents.setZoomFactor(1)
    }
    if (contents.getZoomMode() !== 'disabled') {
      contents.setZoomMode('disabled')
    }
    void contents.setVisualZoomLevelLimits(1, 1).catch(() => {})
  }
  enforce()
  contents.on('dom-ready', enforce)
  contents.on('did-finish-load', enforce)
  contents.on('zoom-changed', (event) => {
    event.preventDefault()
    enforce()
  })
}

/**
 * 获取主窗口的视觉外框：Windows 上使用 WCO 隐藏标题栏时，getContentBounds()
 * 剔除了约 7px 的透明 DWM 缩放边框，用来吸附贴边时能严丝合缝。
 */
function getMainVisualBounds(): ScreenRect | null {
  const win = mainWindowRef
  if (!win || win.isDestroyed()) return null
  const content = win.getContentBounds()
  if (content.width > 0 && content.height > 0) return content
  const bounds = win.getBounds()
  return bounds.width > 0 && bounds.height > 0 ? bounds : null
}

function workAreaForRect(rect: ScreenRect): ScreenRect {
  try {
    return screen.getDisplayMatching(rect).workArea
  } catch {
    return screen.getPrimaryDisplay().workArea
  }
}

function workAreaForPoint(x: number, y: number): ScreenRect {
  try {
    return screen.getDisplayNearestPoint({ x, y }).workArea
  } catch {
    return screen.getPrimaryDisplay().workArea
  }
}

function getStateSnapshot(): CompanionWindowState {
  return {
    open: state.open,
    dockSide: state.dockSide,
    pinnedToScreen: state.pinnedToScreen,
    bounds: state.bounds ? { ...state.bounds } : null,
    reattachHint: state.reattachHint
  }
}

function broadcastState(): void {
  const snapshot = getStateSnapshot()
  if (mainWindowRef && !mainWindowRef.isDestroyed()) {
    mainWindowRef.webContents.send('companion:state', snapshot)
  }
  if (companionWindow && !companionWindow.isDestroyed() && companionLoaded) {
    companionWindow.webContents.send('companion:state', snapshot)
  }
}

function pushPayloadToCompanion(): void {
  if (companionWindow && !companionWindow.isDestroyed() && companionLoaded) {
    companionWindow.webContents.send('companion:payload', currentPayload)
  }
}

function applyBounds(next: ScreenRect): void {
  if (!companionWindow || companionWindow.isDestroyed()) return
  const rounded: ScreenRect = {
    x: Math.round(next.x),
    y: Math.round(next.y),
    width: Math.max(COMPANION_MIN_WIDTH, Math.round(next.width)),
    height: Math.max(COMPANION_MIN_HEIGHT, Math.round(next.height))
  }
  programmaticMove = true
  try {
    companionWindow.setBounds(rounded, false)
  } finally {
    programmaticMove = false
  }
  state.bounds = rounded
}

function applyAlwaysOnTop(pinned: boolean): void {
  if (!companionWindow || companionWindow.isDestroyed()) return
  companionWindow.setAlwaysOnTop(pinned, pinned ? 'floating' : 'normal')
}

function applyThemeBackground(theme: ReaderTheme): void {
  if (!companionWindow || companionWindow.isDestroyed()) return
  try {
    companionWindow.setBackgroundColor(THEME_BG[theme] ?? THEME_BG.light)
  } catch {
    // 个别平台忽略动态底色
  }
}

function ensureCompanionWindow(theme: ReaderTheme = 'light'): BrowserWindow {
  if (companionWindow && !companionWindow.isDestroyed()) {
    applyThemeBackground(theme)
    return companionWindow
  }

  const p = loadPref()
  companionLoaded = false

  const win = new BrowserWindow({
    width: p.width,
    height: p.height,
    minWidth: COMPANION_MIN_WIDTH,
    minHeight: COMPANION_MIN_HEIGHT,
    frame: false,
    resizable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    show: false,
    hasShadow: true,
    backgroundColor: THEME_BG[theme] ?? THEME_BG.light,
    parent: mainWindowRef && !mainWindowRef.isDestroyed() ? mainWindowRef : undefined,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      zoomFactor: 1.0
    }
  })

  if (process.platform !== 'darwin') {
    win.setMenuBarVisibility(false)
    win.removeMenu()
  }
  lockCompanionZoom(win)
  installContextMenu(win)

  win.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url)
    return { action: 'deny' }
  })

  win.webContents.on('did-finish-load', () => {
    companionLoaded = true
    pushPayloadToCompanion()
    broadcastState()
  })

  // 用户如果通过系统边缘拖拽缩放，同步更新宽度偏好与贴边位置
  win.on('resized', () => {
    if (programmaticMove || dragSession || !companionWindow || companionWindow.isDestroyed()) return
    const b = companionWindow.getBounds()
    setActivePreferredWidth(pref, b.width)
    if (!state.dockSide) {
      pref.height = Math.max(COMPANION_MIN_HEIGHT, b.height)
      pref.freeX = b.x
      pref.freeY = b.y
      state.bounds = b
    } else {
      const mainBounds = getMainVisualBounds()
      if (mainBounds) {
        const next = computeDockedBounds(
          mainBounds,
          state.dockSide,
          activePreferredWidth(pref),
          workAreaForRect(mainBounds)
        )
        applyBounds(next)
      }
    }
    savePref()
    broadcastState()
  })

  win.on('closed', () => {
    companionWindow = null
    companionLoaded = false
    dragSession = null
    if (state.open) {
      state = { open: false, dockSide: null, pinnedToScreen: state.pinnedToScreen, bounds: null, reattachHint: false }
      broadcastState()
    }
  })

  const devServerUrl = process.env['ELECTRON_RENDERER_URL']
  if (devServerUrl) {
    const url = new URL(devServerUrl)
    url.searchParams.set('window', 'companion')
    void win.loadURL(url.toString())
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'), {
      query: { window: 'companion' }
    })
  }

  companionWindow = win
  return win
}

function syncDockedPosition(): void {
  if (!state.open || !state.dockSide || dragSession || hiddenByMain) return
  if (!companionWindow || companionWindow.isDestroyed()) return
  const mainBounds = getMainVisualBounds()
  if (!mainBounds) return
  const p = loadPref()
  const next = computeDockedBounds(
    mainBounds,
    state.dockSide,
    activePreferredWidth(p),
    workAreaForRect(mainBounds)
  )
  applyBounds(next)
}

/**
 * 绑定主窗口生命周期与移动/缩放同步。在创建主窗口后调用一次。
 */
export function attachCompanionToMainWindow(mainWin: BrowserWindow): void {
  mainWindowRef = mainWin

  const onMainGeometry = (): void => {
    syncDockedPosition()
  }

  mainWin.on('move', onMainGeometry)
  mainWin.on('resize', onMainGeometry)
  mainWin.on('maximize', () => {
    setTimeout(onMainGeometry, 40)
  })
  mainWin.on('unmaximize', () => {
    setTimeout(onMainGeometry, 40)
  })

  mainWin.on('minimize', () => {
    if (state.open && companionWindow && !companionWindow.isDestroyed() && companionWindow.isVisible()) {
      hiddenByMain = true
      companionWindow.hide()
    }
  })

  mainWin.on('hide', () => {
    if (state.open && companionWindow && !companionWindow.isDestroyed() && companionWindow.isVisible()) {
      hiddenByMain = true
      companionWindow.hide()
    }
  })

  const restoreIfNeeded = (): void => {
    if (!hiddenByMain || !state.open || !companionWindow || companionWindow.isDestroyed()) return
    hiddenByMain = false
    syncDockedPosition()
    applyAlwaysOnTop(state.pinnedToScreen)
    companionWindow.showInactive()
  }

  mainWin.on('restore', restoreIfNeeded)
  mainWin.on('show', restoreIfNeeded)

  mainWin.on('closed', () => {
    mainWindowRef = null
    destroyCompanionWindow()
  })
}

export function destroyCompanionWindow(): void {
  dragSession = null
  hiddenByMain = false
  state = { open: false, dockSide: null, pinnedToScreen: false, bounds: null, reattachHint: false }
  if (companionWindow && !companionWindow.isDestroyed()) {
    companionWindow.destroy()
  }
  companionWindow = null
  companionLoaded = false
}

export function openCompanion(
  payload: CompanionPayload,
  options?: CompanionOpenOptions
): CompanionWindowState {
  const p = loadPref()
  const isBookPreview = payload.kind === 'book-preview'
  const desiredWidth = clampCompanionWidth(
    options?.width ?? (isBookPreview ? p.bookPreviewWidth : p.width)
  )
  const desiredHeight = Math.max(COMPANION_MIN_HEIGHT, Math.round(options?.height ?? p.height))

  const alreadyOpen =
    state.open && Boolean(companionWindow && !companionWindow.isDestroyed() && companionWindow.isVisible())

  if (!alreadyOpen && options?.preferEmbeddedWhenTight) {
    const mainBounds = getMainVisualBounds()
    if (!mainBounds) {
      return { ...getStateSnapshot(), open: false, placement: 'embedded' }
    }
    const workArea = workAreaForRect(mainBounds)
    const placement = resolveExternalTilePlacement(
      mainBounds,
      desiredWidth,
      workArea,
      options.minExternalWidth ?? BOOK_PREVIEW_MIN_EXTERNAL_WIDTH
    )
    if (placement.mode === 'embedded') {
      return { ...getStateSnapshot(), open: false, placement: 'embedded' }
    }
    currentPayload = payload
    const win = ensureCompanionWindow(payload.theme)
    hiddenByMain = false
    state.pinnedToScreen = false
    state.dockSide = placement.dockSide
    state.open = true
    state.reattachHint = false
    applyBounds(placement.bounds)
    applyAlwaysOnTop(false)
    win.showInactive()
    pushPayloadToCompanion()
    broadcastState()
    return { ...getStateSnapshot(), placement: 'external' }
  }

  currentPayload = payload
  const win = ensureCompanionWindow(payload.theme)
  hiddenByMain = false

  if (options?.width) setActivePreferredWidth(p, options.width)
  if (options?.height) p.height = desiredHeight

  if (!alreadyOpen) {
    const mainBounds = getMainVisualBounds()

    if (isBookPreview) {
      state.pinnedToScreen = false
      if (mainBounds) {
        const workArea = workAreaForRect(mainBounds)
        const smart = resolveExternalTilePlacement(
          mainBounds,
          desiredWidth,
          workArea,
          options?.minExternalWidth ?? BOOK_PREVIEW_MIN_EXTERNAL_WIDTH
        )
        if (smart.mode === 'external') {
          state.dockSide = smart.dockSide
          applyBounds(smart.bounds)
        } else {
          const fallback = computeInitialPopupBounds(mainBounds, desiredWidth, desiredHeight, workArea)
          state.dockSide = fallback.dockSide
          applyBounds(fallback.bounds)
        }
      } else {
        const workArea = screen.getPrimaryDisplay().workArea
        state.dockSide = null
        applyBounds(
          clampRectToWorkArea(
            { x: workArea.x + 80, y: workArea.y + 80, width: desiredWidth, height: desiredHeight },
            workArea
          )
        )
      }
    } else {
      const targetSide =
        options?.dockSide !== undefined ? options.dockSide : p.pinnedToScreen ? null : p.dockSide

      if (p.pinnedToScreen) {
        state.pinnedToScreen = true
        state.dockSide = null
        const workArea =
          p.freeX !== null && p.freeY !== null
            ? workAreaForPoint(p.freeX, p.freeY)
            : mainBounds
              ? workAreaForRect(mainBounds)
              : screen.getPrimaryDisplay().workArea
        const initial =
          p.freeX !== null && p.freeY !== null
            ? clampRectToWorkArea({ x: p.freeX, y: p.freeY, width: p.width, height: p.height }, workArea)
            : mainBounds
              ? computeInitialPopupBounds(mainBounds, p.width, p.height, workArea).bounds
              : clampRectToWorkArea({ x: workArea.x + 80, y: workArea.y + 80, width: p.width, height: p.height }, workArea)
        applyBounds(initial)
      } else if (targetSide && mainBounds) {
        state.pinnedToScreen = false
        state.dockSide = targetSide
        const docked = computeDockedBounds(mainBounds, targetSide, p.width, workAreaForRect(mainBounds))
        applyBounds(docked)
      } else if (mainBounds) {
        state.pinnedToScreen = false
        if (p.freeX !== null && p.freeY !== null && options?.dockSide === null) {
          state.dockSide = null
          const workArea = workAreaForPoint(p.freeX, p.freeY)
          applyBounds(clampRectToWorkArea({ x: p.freeX, y: p.freeY, width: p.width, height: p.height }, workArea))
        } else {
          const init = computeInitialPopupBounds(mainBounds, p.width, p.height, workAreaForRect(mainBounds))
          state.dockSide = init.dockSide
          applyBounds(init.bounds)
        }
      } else {
        const workArea = screen.getPrimaryDisplay().workArea
        state.dockSide = null
        state.pinnedToScreen = p.pinnedToScreen
        applyBounds(clampRectToWorkArea({ x: workArea.x + 80, y: workArea.y + 80, width: p.width, height: p.height }, workArea))
      }
    }

    state.open = true
    state.reattachHint = false
    applyAlwaysOnTop(state.pinnedToScreen)
    win.showInactive()
  }

  pushPayloadToCompanion()
  broadcastState()
  return { ...getStateSnapshot(), placement: 'external' }
}

export function syncCompanionPayload(payload: CompanionPayload): void {
  currentPayload = payload
  if (companionWindow && !companionWindow.isDestroyed()) {
    applyThemeBackground(payload.theme)
  }
  if (!state.open) return
  pushPayloadToCompanion()
}

export function closeCompanion(): void {
  dragSession = null
  hiddenByMain = false
  state.open = false
  state.reattachHint = false
  if (companionWindow && !companionWindow.isDestroyed() && companionWindow.isVisible()) {
    companionWindow.hide()
  }
  broadcastState()
}

export function getCompanionSnapshot(): {
  payload: CompanionPayload | null
  state: CompanionWindowState
} {
  return { payload: currentPayload, state: getStateSnapshot() }
}

export function setCompanionDockSide(side: CompanionDockSide): CompanionWindowState {
  const p = loadPref()
  state.dockSide = side
  if (side) {
    state.pinnedToScreen = false
    if (!isBookPreviewActive()) p.pinnedToScreen = false
  }
  if (!isBookPreviewActive()) p.dockSide = side

  if (companionWindow && !companionWindow.isDestroyed()) {
    applyAlwaysOnTop(state.pinnedToScreen)
    const mainBounds = getMainVisualBounds()
    const targetWidth = activePreferredWidth(p)
    if (side && mainBounds) {
      const next = computeDockedBounds(mainBounds, side, targetWidth, workAreaForRect(mainBounds))
      applyBounds(next)
    } else if (!side) {
      const cur = companionWindow.getBounds()
      const offsetX = cur.x < (mainBounds?.x ?? cur.x) ? -18 : 18
      const freeRect = clampRectToWorkArea(
        { x: cur.x + offsetX, y: cur.y + 18, width: targetWidth, height: p.height },
        workAreaForRect(cur)
      )
      applyBounds(freeRect)
      p.freeX = freeRect.x
      p.freeY = freeRect.y
    }
  }

  savePref()
  broadcastState()
  return getStateSnapshot()
}

export function setCompanionPinnedToScreen(pinned: boolean): CompanionWindowState {
  const p = loadPref()
  state.pinnedToScreen = pinned
  if (!isBookPreviewActive()) p.pinnedToScreen = pinned

  // 固定到屏幕后不随主窗口移动（与边缘吸附互斥），但保留在当前屏幕坐标且随时可拖动
  if (pinned && state.dockSide) {
    state.dockSide = null
    if (!isBookPreviewActive()) p.dockSide = null
  }

  if (companionWindow && !companionWindow.isDestroyed()) {
    applyAlwaysOnTop(pinned)
    const cur = companionWindow.getBounds()
    state.bounds = cur
    p.freeX = cur.x
    p.freeY = cur.y
    setActivePreferredWidth(p, cur.width)
    p.height = Math.max(COMPANION_MIN_HEIGHT, cur.height)
  }

  savePref()
  broadcastState()
  return getStateSnapshot()
}

/**
 * 主窗口内按住面板顶栏拖出边界：创建/展示外窗，实时跟手并支持磁吸到主窗左右边缘。
 */
export function startCompanionDragOut(
  payload: CompanionPayload,
  anchor: { offsetX: number; offsetY: number; width: number; height: number }
): void {
  const p = loadPref()
  currentPayload = payload
  const win = ensureCompanionWindow(payload.theme)
  hiddenByMain = false

  const width = clampCompanionWidth(anchor.width || p.width)
  const height = Math.max(COMPANION_MIN_HEIGHT, Math.round(anchor.height || p.height))
  const offsetX = Math.max(24, Math.min(width - 24, Math.round(anchor.offsetX)))
  const offsetY = Math.max(10, Math.min(48, Math.round(anchor.offsetY)))

  dragSession = {
    kind: 'drag-out',
    offsetX,
    offsetY,
    width,
    height,
    snappedSide: null
  }

  state.open = true
  state.dockSide = null
  state.reattachHint = false
  applyAlwaysOnTop(state.pinnedToScreen)

  const cursor = screen.getCursorScreenPoint()
  const workArea = workAreaForPoint(cursor.x, cursor.y)
  const initial = clampRectToWorkArea(
    {
      x: cursor.x - offsetX,
      y: cursor.y - offsetY,
      width,
      height
    },
    workArea
  )
  applyBounds(initial)
  win.showInactive()
  pushPayloadToCompanion()
  broadcastState()
}

export function stepCompanionDragOut(): void {
  if (!dragSession || dragSession.kind !== 'drag-out') return
  if (!companionWindow || companionWindow.isDestroyed()) return

  const cursor = screen.getCursorScreenPoint()
  const mainBounds = getMainVisualBounds()
  const workArea = workAreaForPoint(cursor.x, cursor.y)

  const candidate: ScreenRect = {
    x: Math.round(cursor.x - dragSession.offsetX),
    y: Math.round(cursor.y - dragSession.offsetY),
    width: dragSession.width,
    height: dragSession.height
  }

  const snapSide = mainBounds
    ? detectEdgeSnap(candidate, mainBounds, dragSession.snappedSide, state.pinnedToScreen)
    : null

  dragSession.snappedSide = snapSide
  state.dockSide = snapSide

  if (snapSide && mainBounds) {
    applyBounds(computeDockedBounds(mainBounds, snapSide, dragSession.width, workAreaForRect(mainBounds)))
  } else {
    applyBounds(clampRectToWorkArea(candidate, workArea))
  }
}

export function endCompanionDragOut(commit: boolean): CompanionWindowState {
  const session = dragSession
  dragSession = null
  if (!session || session.kind !== 'drag-out') return getStateSnapshot()

  if (!commit) {
    closeCompanion()
    return getStateSnapshot()
  }

  const p = loadPref()
  p.width = clampCompanionWidth(session.width)
  p.dockSide = session.snappedSide
  state.dockSide = session.snappedSide
  state.open = true
  state.reattachHint = false

  if (companionWindow && !companionWindow.isDestroyed()) {
    const cur = companionWindow.getBounds()
    state.bounds = cur
    if (!session.snappedSide) {
      p.height = Math.max(COMPANION_MIN_HEIGHT, cur.height)
      p.freeX = cur.x
      p.freeY = cur.y
    }
  }

  savePref()
  broadcastState()
  return getStateSnapshot()
}

/** 外窗顶栏自定义拖拽（支持磁吸主窗左右边、拖动置顶窗、拖回主窗收回） */
export function startCompanionWindowDrag(): void {
  if (!companionWindow || companionWindow.isDestroyed() || !state.open) return
  const p = loadPref()
  const cursor = screen.getCursorScreenPoint()
  const bounds = companionWindow.getBounds()
  const freeWidth = clampCompanionWidth(bounds.width)
  const freeHeight = state.dockSide ? Math.max(COMPANION_MIN_HEIGHT, p.height) : bounds.height

  dragSession = {
    kind: 'window-drag',
    offsetX: Math.max(16, Math.min(freeWidth - 16, cursor.x - bounds.x)),
    offsetY: Math.max(8, Math.min(48, cursor.y - bounds.y)),
    freeWidth,
    freeHeight,
    currentSide: state.dockSide
  }
}

export function stepCompanionWindowDrag(): void {
  if (!dragSession || dragSession.kind !== 'window-drag') return
  if (!companionWindow || companionWindow.isDestroyed()) return

  const cursor = screen.getCursorScreenPoint()
  const mainBounds = getMainVisualBounds()
  const workArea = workAreaForPoint(cursor.x, cursor.y)

  const insideMain = mainBounds ? isPointInsideReattachZone(cursor, mainBounds) : false
  if (insideMain !== state.reattachHint) {
    state.reattachHint = insideMain
    broadcastState()
  }

  const candidate: ScreenRect = {
    x: Math.round(cursor.x - dragSession.offsetX),
    y: Math.round(cursor.y - dragSession.offsetY),
    width: dragSession.freeWidth,
    height: clampCompanionHeight(dragSession.freeHeight, workArea.height)
  }

  const snapSide =
    !insideMain && mainBounds
      ? detectEdgeSnap(candidate, mainBounds, dragSession.currentSide, state.pinnedToScreen)
      : null

  if (snapSide !== dragSession.currentSide) {
    dragSession.currentSide = snapSide
    state.dockSide = snapSide
    broadcastState()
  }

  if (snapSide && mainBounds) {
    applyBounds(
      computeDockedBounds(mainBounds, snapSide, dragSession.freeWidth, workAreaForRect(mainBounds))
    )
  } else {
    applyBounds(clampRectToWorkArea(candidate, workArea))
  }
}

export function endCompanionWindowDrag(): CompanionWindowState {
  const session = dragSession
  dragSession = null
  if (!session || session.kind !== 'window-drag') return getStateSnapshot()

  if (state.reattachHint) {
    closeCompanion()
    forwardCompanionAction({ type: 'reattach' })
    return getStateSnapshot()
  }

  const p = loadPref()
  if (!isBookPreviewActive()) p.dockSide = session.currentSide
  state.dockSide = session.currentSide
  if (companionWindow && !companionWindow.isDestroyed()) {
    const cur = companionWindow.getBounds()
    state.bounds = cur
    setActivePreferredWidth(p, cur.width)
    if (!session.currentSide) {
      p.height = Math.max(COMPANION_MIN_HEIGHT, cur.height)
      p.freeX = cur.x
      p.freeY = cur.y
    }
  }
  savePref()
  broadcastState()
  return getStateSnapshot()
}

/** 外窗八向缩放（含边缘吸附态调宽，贴合边保持紧贴主窗） */
export function startCompanionWindowResize(dir: CompanionResizeDir): void {
  if (!companionWindow || companionWindow.isDestroyed() || !state.open) return
  const cursor = screen.getCursorScreenPoint()
  dragSession = {
    kind: 'window-resize',
    dir,
    startCursorX: cursor.x,
    startCursorY: cursor.y,
    startBounds: companionWindow.getBounds()
  }
}

export function stepCompanionWindowResize(): void {
  if (!dragSession || dragSession.kind !== 'window-resize') return
  if (!companionWindow || companionWindow.isDestroyed()) return

  const cursor = screen.getCursorScreenPoint()
  const dx = cursor.x - dragSession.startCursorX
  const dy = cursor.y - dragSession.startCursorY
  const workArea = workAreaForRect(dragSession.startBounds)
  const mainBounds = getMainVisualBounds()

  const next = computeResizedBounds(
    dragSession.startBounds,
    dragSession.dir,
    dx,
    dy,
    workArea,
    state.dockSide,
    mainBounds
  )
  applyBounds(next)
}

export function endCompanionWindowResize(): CompanionWindowState {
  const session = dragSession
  dragSession = null
  if (!session || session.kind !== 'window-resize') return getStateSnapshot()

  const p = loadPref()
  if (companionWindow && !companionWindow.isDestroyed()) {
    const cur = companionWindow.getBounds()
    state.bounds = cur
    setActivePreferredWidth(p, cur.width)
    if (!state.dockSide) {
      p.height = Math.max(COMPANION_MIN_HEIGHT, cur.height)
      p.freeX = cur.x
      p.freeY = cur.y
    }
  }
  savePref()
  broadcastState()
  return getStateSnapshot()
}

/** 将主窗口的快捷指令（如发音快捷键）转发到正在打开的伴读窗 */
export function forwardCompanionCommand(command: CompanionCommand): void {
  if (!state.open || !companionWindow || companionWindow.isDestroyed()) return
  companionWindow.webContents.send('companion:command', command)
}

/** 将伴读窗的用户交互动作转发给主窗口阅读器 */
export function forwardCompanionAction(action: CompanionAction): void {
  if (action.type === 'close') {
    closeCompanion()
  } else if (action.type === 'reattach') {
    closeCompanion()
  }

  if (mainWindowRef && !mainWindowRef.isDestroyed()) {
    mainWindowRef.webContents.send('companion:action', action)
    // 打开设置、加入复习或跳转书中出现位置时，顺手把主窗口带回前台方便操作
    if (
      action.type === 'open-settings' ||
      action.type === 'add-to-review' ||
      action.type === 'add-term-to-review' ||
      action.type === 'reattach'
    ) {
      if (mainWindowRef.isMinimized()) mainWindowRef.restore()
      mainWindowRef.focus()
    }
  }
}
