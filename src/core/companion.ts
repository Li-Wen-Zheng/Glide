/**
 * 伴读独立窗口（查词 / AI 翻译 / 普通机翻共用外窗）的纯几何计算。
 *
 * 保持平台无关（不 import electron / node:），供主进程窗口管理与单测复用。
 */

function clampNum(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

export interface ScreenRect {
  x: number
  y: number
  width: number
  height: number
}

export interface ScreenPoint {
  x: number
  y: number
}

export type CompanionDockSide = 'left' | 'right' | null

export type CompanionResizeDir = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw'

export const COMPANION_MIN_WIDTH = 300
export const COMPANION_MAX_WIDTH = 760
export const COMPANION_MIN_HEIGHT = 280
export const COMPANION_DEFAULT_WIDTH = 396
export const COMPANION_DEFAULT_HEIGHT = 580
/** 复习「回书中原位」原书浏览磁贴窗默认宽度与最小外部停靠宽度 */
export const BOOK_PREVIEW_DEFAULT_WIDTH = 480
export const BOOK_PREVIEW_MIN_EXTERNAL_WIDTH = 360

export type ExternalTilePlacement =
  | {
      mode: 'external'
      dockSide: Exclude<CompanionDockSide, null>
      bounds: ScreenRect
    }
  | {
      mode: 'embedded'
      dockSide: null
      bounds: null
    }

/** 拖近主窗口左右边缘多少像素时触发磁吸 */
export const COMPANION_SNAP_DISTANCE = 32
/** 已经吸附时向外拖出多少像素才解除吸附（迟滞防抖） */
export const COMPANION_UNSNAP_DISTANCE = 44
/** 拖入主窗口内部多少像素视为「收回主窗口」热区 */
export const COMPANION_REATTACH_INSET = 56

export function clampCompanionWidth(width: number, maxWidth = COMPANION_MAX_WIDTH): number {
  const upper = Math.max(COMPANION_MIN_WIDTH, Math.round(maxWidth))
  return Math.round(clampNum(width, COMPANION_MIN_WIDTH, upper))
}

export function clampCompanionHeight(height: number, maxHeight: number): number {
  const upper = Math.max(COMPANION_MIN_HEIGHT, Math.round(maxHeight))
  return Math.round(clampNum(height, COMPANION_MIN_HEIGHT, upper))
}

/**
 * 将窗口矩形约束在目标显示器工作区内，保证顶栏始终可见且不超出屏幕工作区。
 */
export function clampRectToWorkArea(rect: ScreenRect, workArea: ScreenRect): ScreenRect {
  const maxW = Math.min(COMPANION_MAX_WIDTH, workArea.width)
  const width = clampCompanionWidth(rect.width, maxW)
  const height = clampCompanionHeight(rect.height, workArea.height)
  const minX = workArea.x
  const maxX = Math.max(workArea.x, workArea.x + workArea.width - width)
  const minY = workArea.y
  const maxY = Math.max(workArea.y, workArea.y + workArea.height - height)
  return {
    x: Math.round(clampNum(rect.x, minX, maxX)),
    y: Math.round(clampNum(rect.y, minY, maxY)),
    width,
    height
  }
}

/**
 * 计算吸附到主窗口左/右外边缘时的目标矩形。
 * 高度自动对齐主窗口（并受工作区高度约束）；若主窗口已紧贴显示器外沿导致外侧无空间，
 * 则退回到紧贴工作区对应边，防止窗口飞出屏幕外不可见。
 */
export function computeDockedBounds(
  mainBounds: ScreenRect,
  side: Exclude<CompanionDockSide, null>,
  desiredWidth: number,
  workArea: ScreenRect
): ScreenRect {
  const maxW = Math.min(COMPANION_MAX_WIDTH, workArea.width)
  const width = clampCompanionWidth(desiredWidth, maxW)
  const height = clampCompanionHeight(mainBounds.height, workArea.height)
  const y = Math.round(
    clampNum(mainBounds.y, workArea.y, Math.max(workArea.y, workArea.y + workArea.height - height))
  )

  const idealX = side === 'right' ? mainBounds.x + mainBounds.width : mainBounds.x - width
  const x = Math.round(
    clampNum(idealX, workArea.x, Math.max(workArea.x, workArea.x + workArea.width - width))
  )
  return { x, y, width, height }
}

/**
 * 计算初次弹出独立窗时的默认位置：优先贴在主窗口右侧外缘，放不下再放左侧，
 * 若两侧都放不下则贴齐主窗口右缘内侧（仍在工作区内）。
 */
export function computeInitialPopupBounds(
  mainBounds: ScreenRect,
  desiredWidth: number,
  desiredHeight: number,
  workArea: ScreenRect
): { bounds: ScreenRect; dockSide: CompanionDockSide } {
  const maxW = Math.min(COMPANION_MAX_WIDTH, workArea.width)
  const width = clampCompanionWidth(desiredWidth, maxW)
  const spaceRight = workArea.x + workArea.width - (mainBounds.x + mainBounds.width)
  const spaceLeft = mainBounds.x - workArea.x

  if (spaceRight >= width - 24) {
    return {
      bounds: computeDockedBounds(mainBounds, 'right', width, workArea),
      dockSide: 'right'
    }
  }
  if (spaceLeft >= width - 24) {
    return {
      bounds: computeDockedBounds(mainBounds, 'left', width, workArea),
      dockSide: 'left'
    }
  }
  const height = clampCompanionHeight(desiredHeight, workArea.height)
  return {
    bounds: clampRectToWorkArea(
      {
        x: mainBounds.x + mainBounds.width - width - 16,
        y: mainBounds.y + Math.round((mainBounds.height - height) / 2),
        width,
        height
      },
      workArea
    ),
    dockSide: null
  }
}

/**
 * 根据拖动中的候选矩形判断应否磁吸到主窗口左/右边缘。
 * `pinnedToScreen` 为 true 时不主动吸附，避免把用户固定在屏幕上的窗口拉跑。
 */
export function detectEdgeSnap(
  candidate: ScreenRect,
  mainBounds: ScreenRect,
  currentDockSide: CompanionDockSide,
  pinnedToScreen: boolean
): CompanionDockSide {
  if (pinnedToScreen) return null

  const overlapTop = Math.max(candidate.y, mainBounds.y)
  const overlapBottom = Math.min(candidate.y + candidate.height, mainBounds.y + mainBounds.height)
  const overlapY = overlapBottom - overlapTop
  const minOverlap = Math.min(120, Math.round(candidate.height * 0.35))
  if (overlapY < minOverlap) return null

  const distRight = Math.abs(candidate.x - (mainBounds.x + mainBounds.width))
  const distLeft = Math.abs(candidate.x + candidate.width - mainBounds.x)

  if (currentDockSide === 'right') {
    if (distRight <= COMPANION_UNSNAP_DISTANCE) return 'right'
  } else if (currentDockSide === 'left') {
    if (distLeft <= COMPANION_UNSNAP_DISTANCE) return 'left'
  }

  if (distRight <= COMPANION_SNAP_DISTANCE && distRight <= distLeft) {
    return 'right'
  }
  if (distLeft <= COMPANION_SNAP_DISTANCE) {
    return 'left'
  }
  return null
}

/**
 * 判断拖动伴读窗时的光标是否进入了主窗口内部的「收回窗内」热区。
 * 四边留出内缩边距，避免与左右边缘磁吸带冲突。
 */
export function isPointInsideReattachZone(
  point: ScreenPoint,
  mainBounds: ScreenRect,
  inset = COMPANION_REATTACH_INSET
): boolean {
  const safeInsetX = Math.min(inset, Math.floor(mainBounds.width * 0.25))
  const safeInsetY = Math.min(inset, Math.floor(mainBounds.height * 0.25))
  return (
    point.x >= mainBounds.x + safeInsetX &&
    point.x <= mainBounds.x + mainBounds.width - safeInsetX &&
    point.y >= mainBounds.y + safeInsetY &&
    point.y <= mainBounds.y + mainBounds.height - safeInsetY
  )
}

/**
 * 八向拖拽缩放后的窗口矩形计算。
 * 若处于左/右吸附态，优先保证调宽后依然贴紧主窗口边缘（或工作区边缘）。
 */
export function computeResizedBounds(
  start: ScreenRect,
  dir: CompanionResizeDir,
  dx: number,
  dy: number,
  workArea: ScreenRect,
  dockSide: CompanionDockSide,
  mainBounds: ScreenRect | null
): ScreenRect {
  const maxW = Math.min(COMPANION_MAX_WIDTH, workArea.width)
  const maxH = workArea.height

  let x = start.x
  let y = start.y
  let width = start.width
  let height = start.height

  if (dir.includes('e')) {
    const availW = Math.min(maxW, workArea.x + workArea.width - start.x)
    width = clampCompanionWidth(start.width + dx, availW)
  } else if (dir.includes('w')) {
    const right = start.x + start.width
    const availW = Math.min(maxW, right - workArea.x)
    width = clampCompanionWidth(start.width - dx, availW)
    x = right - width
  }

  if (dir.includes('s')) {
    const availH = Math.min(maxH, workArea.y + workArea.height - start.y)
    height = clampCompanionHeight(start.height + dy, availH)
  } else if (dir.includes('n')) {
    const bottom = start.y + start.height
    const availH = Math.min(maxH, bottom - workArea.y)
    height = clampCompanionHeight(start.height - dy, availH)
    y = bottom - height
  }

  // 吸附在主窗口左/右边缘时：调节宽度后仍贴紧主窗口外缘（若被屏幕边界顶住则贴紧屏幕边）
  if (dockSide && mainBounds && (dir.includes('e') || dir.includes('w'))) {
    const docked = computeDockedBounds(mainBounds, dockSide, width, workArea)
    return {
      x: docked.x,
      y: Math.round(clampNum(y, workArea.y, Math.max(workArea.y, workArea.y + workArea.height - height))),
      width: docked.width,
      height: dir.includes('n') || dir.includes('s') ? height : docked.height
    }
  }

  return clampRectToWorkArea({ x, y, width, height }, workArea)
}

/**
 * 为磁贴式侧边窗口（如复习「回书中原位」原书浏览窗）选择最佳无遮挡落位：
 * 1. 优先停靠在主窗口右侧外缘（若右侧可用空间介于最小外展宽度与期望宽度之间，则自适应收窄避免重叠主窗）；
 * 2. 若右侧放不下，再尝试停靠主窗口左侧外缘；
 * 3. 若两侧均放不下（例如主窗口最大化或占满屏幕宽度），返回 'embedded'，由主窗口以内嵌侧栏方式呈现，避免浮窗压挡复习卡片。
 */
export function resolveExternalTilePlacement(
  mainBounds: ScreenRect,
  desiredWidth: number,
  workArea: ScreenRect,
  minExternalWidth = BOOK_PREVIEW_MIN_EXTERNAL_WIDTH
): ExternalTilePlacement {
  const safeMin = clampCompanionWidth(minExternalWidth, Math.min(COMPANION_MAX_WIDTH, workArea.width))
  const safeDesired = clampCompanionWidth(desiredWidth, Math.min(COMPANION_MAX_WIDTH, workArea.width))
  const spaceRight = workArea.x + workArea.width - (mainBounds.x + mainBounds.width)
  const spaceLeft = mainBounds.x - workArea.x

  if (spaceRight >= safeMin) {
    const fittedWidth = clampCompanionWidth(Math.min(safeDesired, spaceRight), Math.min(COMPANION_MAX_WIDTH, spaceRight))
    return {
      mode: 'external',
      dockSide: 'right',
      bounds: computeDockedBounds(mainBounds, 'right', fittedWidth, workArea)
    }
  }
  if (spaceLeft >= safeMin) {
    const fittedWidth = clampCompanionWidth(Math.min(safeDesired, spaceLeft), Math.min(COMPANION_MAX_WIDTH, spaceLeft))
    return {
      mode: 'external',
      dockSide: 'left',
      bounds: computeDockedBounds(mainBounds, 'left', fittedWidth, workArea)
    }
  }
  return {
    mode: 'embedded',
    dockSide: null,
    bounds: null
  }
}
