/**
 * 阅读器正文跳转历史栈（纯逻辑，不依赖 DOM / Electron）。
 *
 * 用于目录跳转、全文搜索跳转、书签、笔记回跳、进度条拖动、脚注/书内链接等非连续跳转后，
 * 支持通过 Alt+← / Alt+→、鼠标前进/后退侧键或顶栏按钮回到跳转前位置。
 */

export interface ReadingHistoryEntry {
  cfi: string
  label?: string
}

export interface ReadingHistoryState {
  entries: ReadingHistoryEntry[]
  /** 当前停留的下标；-1 表示栈为空 */
  index: number
}

export interface ReadingHistoryNavInfo {
  canBack: boolean
  canForward: boolean
  backLabel?: string
  forwardLabel?: string
}

export const READING_HISTORY_MAX = 50

export function createReadingHistory(): ReadingHistoryState {
  return { entries: [], index: -1 }
}

/**
 * 在发起一次非顺序跳转时，把「出发位置」和「目标位置」同步压栈：
 * - 如果栈当前位置与出发位置不同，先把出发位置压进去（确保用户一定能退回刚才那页）；
 * - 随后把目标位置压入并截断前进分支；
 * - 相邻重复 CFI 自动去重；超出上限从最旧位置裁剪。
 */
export function recordReadingJump(
  state: ReadingHistoryState,
  from: ReadingHistoryEntry | null,
  to: ReadingHistoryEntry,
  maxEntries = READING_HISTORY_MAX
): ReadingHistoryState {
  const cleanTo = to.cfi.trim()
  if (!cleanTo) return state

  const entries = state.index >= 0 ? state.entries.slice(0, state.index + 1) : []

  if (from && from.cfi.trim()) {
    const cleanFrom = from.cfi.trim()
    const tail = entries[entries.length - 1]
    if (!tail || tail.cfi !== cleanFrom) {
      entries.push({ cfi: cleanFrom, label: from.label })
    }
  }

  const last = entries[entries.length - 1]
  if (!last || last.cfi !== cleanTo) {
    entries.push({ cfi: cleanTo, label: to.label })
  } else if (to.label && !last.label) {
    entries[entries.length - 1] = { ...last, label: to.label }
  }

  const limit = Math.max(2, maxEntries)
  const trimmed = entries.length > limit ? entries.slice(entries.length - limit) : entries
  return {
    entries: trimmed,
    index: trimmed.length - 1
  }
}

export function stepReadingHistory(
  state: ReadingHistoryState,
  delta: -1 | 1,
  currentCfi?: string | null
): { state: ReadingHistoryState; entry: ReadingHistoryEntry | null } {
  if (state.entries.length === 0 || state.index < 0) {
    return { state, entry: null }
  }

  // 若用户跳转后又往后翻了几页再按「后退」，先用当前页刷新栈顶（或留在当前分支），
  // 这样再按「前进」可以回到翻页后的最新位置。
  let working = state
  if (delta === -1 && currentCfi && currentCfi.trim()) {
    const cleanCur = currentCfi.trim()
    const currentEntry = state.entries[state.index]
    if (currentEntry && currentEntry.cfi !== cleanCur) {
      const head = state.entries.slice(0, state.index + 1)
      head.push({ cfi: cleanCur })
      const trimmed =
        head.length > READING_HISTORY_MAX ? head.slice(head.length - READING_HISTORY_MAX) : head
      working = { entries: trimmed, index: trimmed.length - 1 }
    }
  }

  const nextIndex = working.index + delta
  if (nextIndex < 0 || nextIndex >= working.entries.length) {
    return { state: working, entry: null }
  }

  return {
    state: { entries: working.entries, index: nextIndex },
    entry: working.entries[nextIndex]
  }
}

export function getReadingHistoryNavInfo(state: ReadingHistoryState): ReadingHistoryNavInfo {
  const canBack = state.index > 0
  const canForward = state.index >= 0 && state.index < state.entries.length - 1
  return {
    canBack,
    canForward,
    backLabel: canBack ? state.entries[state.index - 1]?.label : undefined,
    forwardLabel: canForward ? state.entries[state.index + 1]?.label : undefined
  }
}
