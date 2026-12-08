/**
 * 滚动阅读模式下的章节边界切章判定（纯逻辑，不依赖 DOM / Electron）。
 *
 * 每章继续保持独立渲染：
 * - 章节内部滚动直接交还浏览器原生滚动；
 * - 滚到底部且不在全书末尾时，继续向下滚切到下一章开头；
 * - 滚到顶部且不在全书开头时，继续向上滚切到上一章末尾；
 * - 惯性滑撞边界时吃掉残余惯性不连跳；停稳后再滚一下或持续用力推进即切章。
 */

export const SCROLL_TOP_TOLERANCE_PX = 1.5
export const SCROLL_BOTTOM_TOLERANCE_PX = 2
export const SCROLL_INERTIA_GAP_MS = 220
export const SCROLL_EDGE_REST_PX = 36
export const SCROLL_EDGE_MOMENTUM_HOLD_MS = 260
export const SCROLL_EDGE_MOMENTUM_PX = 120
export const SCROLL_CHAPTER_COOLDOWN_MS = 480

export interface ScrollBoundaryMetrics {
  atStart?: boolean
  atEnd?: boolean
  start?: number
  end?: number
  viewSize?: number
}

export interface ScrollBoundaryState {
  edgeDir: -1 | 0 | 1
  edgeEnteredAt: number
  edgeDelta: number
  lastEdgeAt: number
  hitWithMomentum: boolean
  lastWheelAt: number
  lockedUntil: number
  lastSwitchDir: -1 | 0 | 1
}

export type ScrollBoundaryAction = 'passthrough' | 'consume' | 'switch-next' | 'switch-prev'

export function createScrollBoundaryState(): ScrollBoundaryState {
  return {
    edgeDir: 0,
    edgeEnteredAt: 0,
    edgeDelta: 0,
    lastEdgeAt: 0,
    hitWithMomentum: false,
    lastWheelAt: 0,
    lockedUntil: 0,
    lastSwitchDir: 0
  }
}

export function resetScrollBoundaryState(state: ScrollBoundaryState, clearCooldown = true): void {
  state.edgeDir = 0
  state.edgeEnteredAt = 0
  state.edgeDelta = 0
  state.lastEdgeAt = 0
  state.hitWithMomentum = false
  if (clearCooldown) {
    state.lastWheelAt = 0
    state.lockedUntil = 0
    state.lastSwitchDir = 0
  }
}

export function stepScrollBoundary(
  state: ScrollBoundaryState,
  deltaY: number,
  now: number,
  metrics: ScrollBoundaryMetrics
): ScrollBoundaryAction {
  if (!Number.isFinite(deltaY) || deltaY === 0) return 'passthrough'

  const { start, end, viewSize, atStart, atEnd } = metrics
  if (
    typeof start !== 'number' ||
    typeof end !== 'number' ||
    typeof viewSize !== 'number' ||
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    !Number.isFinite(viewSize) ||
    viewSize <= 0
  ) {
    resetScrollBoundaryState(state, false)
    return 'passthrough'
  }

  const dir: -1 | 1 = deltaY > 0 ? 1 : -1
  const atTopEdge = start <= SCROLL_TOP_TOLERANCE_PX
  const atBottomEdge = viewSize - end <= SCROLL_BOTTOM_TOLERANCE_PX
  const atTargetEdge = dir > 0 ? atBottomEdge : atTopEdge
  const atBookLimit = dir > 0 ? Boolean(atEnd) : Boolean(atStart)

  if (!atTargetEdge || atBookLimit) {
    resetScrollBoundaryState(state, false)
    state.lastWheelAt = now
    return 'passthrough'
  }

  if (now < state.lockedUntil) {
    // 刚切到新章节的反向手势：如果已经停手超过惯性间隔，允许立刻反向，不卡手
    if (dir !== state.lastSwitchDir && now - state.lastWheelAt > SCROLL_INERTIA_GAP_MS) {
      state.lockedUntil = 0
      state.lastSwitchDir = 0
    } else {
      state.lastWheelAt = now
      return 'consume'
    }
  }

  const wheelGap = now - state.lastWheelAt
  const edgeGap = now - state.lastEdgeAt

  if (state.edgeDir !== dir) {
    const slidIntoEdge = state.lastWheelAt > 0 && wheelGap <= SCROLL_INERTIA_GAP_MS
    state.edgeDir = dir
    state.edgeEnteredAt = now
    state.lastEdgeAt = now
    state.lastWheelAt = now
    if (slidIntoEdge) {
      // 刚靠惯性滑到底/顶：先停住，不要顺手一滑直接把整章跳过去
      state.hitWithMomentum = true
      state.edgeDelta = 0
      return 'consume'
    }
    state.hitWithMomentum = false
    state.edgeDelta = deltaY
  } else if (edgeGap > SCROLL_INERTIA_GAP_MS) {
    // 在边界停手一会儿之后重新起手：视为明确意图的切章手势
    state.hitWithMomentum = false
    state.edgeEnteredAt = now
    state.edgeDelta = deltaY
    state.lastEdgeAt = now
    state.lastWheelAt = now
  } else {
    state.edgeDelta += deltaY
    state.lastEdgeAt = now
    state.lastWheelAt = now
  }

  const reachedThreshold = state.hitWithMomentum
    ? now - state.edgeEnteredAt >= SCROLL_EDGE_MOMENTUM_HOLD_MS &&
      Math.abs(state.edgeDelta) >= SCROLL_EDGE_MOMENTUM_PX
    : Math.abs(state.edgeDelta) >= SCROLL_EDGE_REST_PX

  if (!reachedThreshold) return 'consume'

  resetScrollBoundaryState(state, false)
  state.lockedUntil = now + SCROLL_CHAPTER_COOLDOWN_MS
  state.lastSwitchDir = dir
  state.lastWheelAt = now
  return dir > 0 ? 'switch-next' : 'switch-prev'
}
