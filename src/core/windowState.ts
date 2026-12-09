/**
 * 主窗口尺寸、位置与最大化状态的纯几何与校验逻辑。
 *
 * 保持平台无关（不 import electron / node:），供主进程窗口状态持久化与单测复用。
 */

export const MAIN_WINDOW_DEFAULT_WIDTH = 1200
export const MAIN_WINDOW_DEFAULT_HEIGHT = 800
export const MAIN_WINDOW_MIN_WIDTH = 760
export const MAIN_WINDOW_MIN_HEIGHT = 600

/**
 * Windows 10/11 窗口左右与底部自带约 7px 的透明 DWM 缩放边框：
 * 贴边或 Aero Snap 时 getBounds() 会在工作区外沿多出几个像素。
 * 在此容差内视为"原本就在屏幕内"，直接原样还原，避免重开后出现 7px 偏移/缩水。
 */
const DWM_EDGE_TOLERANCE = 10

/** 判定窗口仍落在某块显示器上的最小可见重叠尺寸（避免仅擦边 2px 被误判为可见） */
const MIN_VISIBLE_OVERLAP_WIDTH = 100
const MIN_VISIBLE_OVERLAP_HEIGHT = 60

export interface WindowWorkArea {
  x: number
  y: number
  width: number
  height: number
}

export interface MainWindowState {
  width: number
  height: number
  x: number | null
  y: number | null
  isMaximized: boolean
}

export interface ResolvedWindowBounds {
  width: number
  height: number
  x?: number
  y?: number
  isMaximized: boolean
}

function isFiniteNum(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function clampNum(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function clampDimension(desired: number, min: number, areaSize: number): number {
  if (!Number.isFinite(areaSize) || areaSize <= 0) {
    return Math.max(min, Math.round(desired))
  }
  const effectiveMin = Math.min(min, Math.round(areaSize))
  return Math.round(clampNum(desired, effectiveMin, Math.round(areaSize)))
}

/**
 * 过滤明显异常的窗口坐标（例如 Windows 最小化时的 -32000 哨兵值或零尺寸）。
 */
export function isUsableWindowRect(rect: WindowWorkArea | null | undefined): boolean {
  if (!rect) return false
  if (
    !isFiniteNum(rect.x) ||
    !isFiniteNum(rect.y) ||
    !isFiniteNum(rect.width) ||
    !isFiniteNum(rect.height)
  ) {
    return false
  }
  if (rect.width < MAIN_WINDOW_MIN_WIDTH || rect.height < MAIN_WINDOW_MIN_HEIGHT) return false
  if (rect.x <= -10000 || rect.y <= -10000) return false
  return true
}

/**
 * 清洗从 settings 表读出来的原始窗口状态对象；字段缺失或损坏时返回 null（退回默认尺寸）。
 */
export function sanitizeMainWindowState(input: unknown): MainWindowState | null {
  if (!input || typeof input !== 'object') return null
  const raw = input as Record<string, unknown>
  if (!isFiniteNum(raw.width) || !isFiniteNum(raw.height)) return null
  if (raw.width <= 0 || raw.height <= 0) return null

  const width = Math.max(MAIN_WINDOW_MIN_WIDTH, Math.round(raw.width))
  const height = Math.max(MAIN_WINDOW_MIN_HEIGHT, Math.round(raw.height))

  const hasCoords = isFiniteNum(raw.x) && isFiniteNum(raw.y) && raw.x > -10000 && raw.y > -10000
  const x = hasCoords ? Math.round(raw.x as number) : null
  const y = hasCoords ? Math.round(raw.y as number) : null

  return {
    width,
    height,
    x,
    y,
    isMaximized: raw.isMaximized === true
  }
}

export function parseMainWindowState(rawJson: string | null | undefined): MainWindowState | null {
  if (!rawJson) return null
  try {
    return sanitizeMainWindowState(JSON.parse(rawJson))
  } catch {
    return null
  }
}

function findBestMatchingDisplay(
  rect: WindowWorkArea,
  displays: readonly WindowWorkArea[]
): WindowWorkArea | null {
  let best: WindowWorkArea | null = null
  let bestArea = 0

  for (const area of displays) {
    const left = Math.max(rect.x, area.x)
    const right = Math.min(rect.x + rect.width, area.x + area.width)
    const top = Math.max(rect.y, area.y)
    const bottom = Math.min(rect.y + rect.height, area.y + area.height)
    const interW = right - left
    const interH = bottom - top
    if (interW < MIN_VISIBLE_OVERLAP_WIDTH || interH < MIN_VISIBLE_OVERLAP_HEIGHT) continue
    const overlap = interW * interH
    if (overlap > bestArea) {
      bestArea = overlap
      best = area
    }
  }

  return best
}

function fitsWithinTolerance(rect: WindowWorkArea, area: WindowWorkArea): boolean {
  return (
    rect.x >= area.x - DWM_EDGE_TOLERANCE &&
    rect.x + rect.width <= area.x + area.width + DWM_EDGE_TOLERANCE &&
    rect.y >= area.y &&
    rect.y + rect.height <= area.y + area.height + DWM_EDGE_TOLERANCE
  )
}

/**
 * 将已保存的窗口状态结合当前显示器列表还原为安全的 BrowserWindow 初始参数：
 * - 首次启动 / 坏数据：使用默认尺寸（并受主屏工作区约束），不传 x/y 让系统居中；
 * - 仅存了尺寸没存坐标：按保存尺寸打开，不传 x/y；
 * - 原显示器仍在线：若原矩形已在工作区（含 DWM 透明边框容差）内则原样保留，否则收回到该屏工作区内；
 * - 原外接屏已断开（无显示器与原位置有效重叠）：保留期望尺寸（不超过主屏工作区）并居中放到主屏。
 */
export function resolveMainWindowBounds(
  saved: MainWindowState | null,
  displays: readonly WindowWorkArea[],
  primaryWorkArea: WindowWorkArea
): ResolvedWindowBounds {
  if (!saved) {
    return {
      width: clampDimension(MAIN_WINDOW_DEFAULT_WIDTH, MAIN_WINDOW_MIN_WIDTH, primaryWorkArea.width),
      height: clampDimension(
        MAIN_WINDOW_DEFAULT_HEIGHT,
        MAIN_WINDOW_MIN_HEIGHT,
        primaryWorkArea.height
      ),
      isMaximized: false
    }
  }

  if (saved.x === null || saved.y === null) {
    return {
      width: clampDimension(saved.width, MAIN_WINDOW_MIN_WIDTH, primaryWorkArea.width),
      height: clampDimension(saved.height, MAIN_WINDOW_MIN_HEIGHT, primaryWorkArea.height),
      isMaximized: saved.isMaximized
    }
  }

  const candidateDisplays = displays.length > 0 ? displays : [primaryWorkArea]
  const savedRect: WindowWorkArea = {
    x: saved.x,
    y: saved.y,
    width: saved.width,
    height: saved.height
  }

  const matched = findBestMatchingDisplay(savedRect, candidateDisplays)
  if (matched) {
    if (fitsWithinTolerance(savedRect, matched)) {
      return {
        x: savedRect.x,
        y: savedRect.y,
        width: savedRect.width,
        height: savedRect.height,
        isMaximized: saved.isMaximized
      }
    }

    const width = clampDimension(savedRect.width, MAIN_WINDOW_MIN_WIDTH, matched.width)
    const height = clampDimension(savedRect.height, MAIN_WINDOW_MIN_HEIGHT, matched.height)
    const maxX = Math.max(matched.x, matched.x + matched.width - width)
    const maxY = Math.max(matched.y, matched.y + matched.height - height)
    return {
      x: Math.round(clampNum(savedRect.x, matched.x, maxX)),
      y: Math.round(clampNum(savedRect.y, matched.y, maxY)),
      width,
      height,
      isMaximized: saved.isMaximized
    }
  }

  // 原外接显示器已移除或坐标落到所有屏幕外：回落到主屏居中，避免窗口飞出屏幕找不回来
  const width = clampDimension(saved.width, MAIN_WINDOW_MIN_WIDTH, primaryWorkArea.width)
  const height = clampDimension(saved.height, MAIN_WINDOW_MIN_HEIGHT, primaryWorkArea.height)
  return {
    x: primaryWorkArea.x + Math.round((primaryWorkArea.width - width) / 2),
    y: primaryWorkArea.y + Math.round((primaryWorkArea.height - height) / 2),
    width,
    height,
    isMaximized: saved.isMaximized
  }
}
