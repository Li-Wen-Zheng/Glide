/**
 * 侧边固定 / 侧边吸附伴读面板的查询历史栈（纯函数，无 DOM / Node 依赖）。
 *
 * 统一记录阅读会话里的「查词」与「AI 精读 / 句子翻译」条目，
 * 支持前进 / 后退查看此前查过的单词和句子，去重连续重复项并截断历史上限。
 */

export const PANEL_HISTORY_LIMIT = 50

export interface PanelHistoryState<T> {
  entries: T[]
  /** 当前所在下标；空栈时为 -1 */
  index: number
}

export interface PanelHistoryNavInfo {
  canBack: boolean
  canForward: boolean
  backLabel?: string
  forwardLabel?: string
  /** 当前条目位置（1-based）；空栈为 0 */
  position: number
  total: number
}

export function createPanelHistory<T>(): PanelHistoryState<T> {
  return { entries: [], index: -1 }
}

/**
 * 压入一条新的查询/AI 记录：
 * - 若与当前位置条目 key 相同：原地更新（保留最新坐标/语境，不产生重复历史）；
 * - 若当前处于历史中间：丢弃当前位置之后的前进分支再追加；
 * - 超过 limit 时从最早一条裁剪。
 */
export function pushPanelHistory<T>(
  state: PanelHistoryState<T>,
  entry: T,
  getKey: (item: T) => string,
  limit: number = PANEL_HISTORY_LIMIT
): PanelHistoryState<T> {
  const maxItems = Math.max(1, Math.floor(limit))
  const nextKey = getKey(entry)

  if (state.index >= 0 && state.index < state.entries.length) {
    const current = state.entries[state.index]
    if (getKey(current) === nextKey) {
      const updated = state.entries.slice()
      updated[state.index] = entry
      return { entries: updated, index: state.index }
    }
  }

  const head = state.index >= 0 ? state.entries.slice(0, state.index + 1) : []
  head.push(entry)
  const trimmed = head.length > maxItems ? head.slice(head.length - maxItems) : head
  return {
    entries: trimmed,
    index: trimmed.length - 1
  }
}

export function canGoBack<T>(state: PanelHistoryState<T>): boolean {
  return state.index > 0 && state.entries.length > 1
}

export function canGoForward<T>(state: PanelHistoryState<T>): boolean {
  return state.index >= 0 && state.index < state.entries.length - 1
}

/** 前进 (+1) 或后退 (-1)；越界返回 null */
export function stepPanelHistory<T>(
  state: PanelHistoryState<T>,
  delta: -1 | 1
): { state: PanelHistoryState<T>; entry: T } | null {
  const nextIndex = state.index + delta
  if (nextIndex < 0 || nextIndex >= state.entries.length) return null
  return {
    state: { entries: state.entries, index: nextIndex },
    entry: state.entries[nextIndex]
  }
}

/** 预览前一条或后一条条目（用于按钮 tooltip 展示词名/标题） */
export function peekPanelHistory<T>(
  state: PanelHistoryState<T>,
  delta: -1 | 1
): T | null {
  const target = state.index + delta
  if (target < 0 || target >= state.entries.length) return null
  return state.entries[target]
}

export function getPanelHistoryNavInfo<T>(
  state: PanelHistoryState<T>,
  getLabel: (item: T) => string
): PanelHistoryNavInfo {
  const prev = peekPanelHistory(state, -1)
  const next = peekPanelHistory(state, 1)
  return {
    canBack: prev !== null,
    canForward: next !== null,
    backLabel: prev ? getLabel(prev) : undefined,
    forwardLabel: next ? getLabel(next) : undefined,
    position: state.index >= 0 ? state.index + 1 : 0,
    total: state.entries.length
  }
}
