/**
 * 阅读页高频率状态（全书进度 fraction + 页码 left/right/total/measuring）的外部存储。
 *
 * 将这两类状态从根组件 Reader 剥离，通过 useSyncExternalStore 仅订阅到
 * ReaderFooter 与 ReaderSpreadOverlay，避免每次翻页或拖动进度条时重渲染整棵 Reader 树。
 */
export interface ReaderProgressSnapshot {
  fraction: number
  left: number
  right: number
  total: number | null
  measuring: boolean
}

export interface ReaderProgressStore {
  subscribe: (listener: () => void) => () => void
  getSnapshot: () => ReaderProgressSnapshot
  getFraction: () => number
  getLeft: () => number
  getRight: () => number
  patch: (
    next:
      | Partial<ReaderProgressSnapshot>
      | ((prev: ReaderProgressSnapshot) => Partial<ReaderProgressSnapshot>)
  ) => void
}

export function createReaderProgressStore(): ReaderProgressStore {
  let snapshot: ReaderProgressSnapshot = {
    fraction: 0,
    left: 1,
    right: 2,
    total: null,
    measuring: false
  }
  const listeners = new Set<() => void>()

  return {
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    getSnapshot: () => snapshot,
    getFraction: () => snapshot.fraction,
    getLeft: () => snapshot.left,
    getRight: () => snapshot.right,
    patch(next) {
      const updates = typeof next === 'function' ? next(snapshot) : next
      const merged: ReaderProgressSnapshot = { ...snapshot, ...updates }
      if (
        merged.fraction === snapshot.fraction &&
        merged.left === snapshot.left &&
        merged.right === snapshot.right &&
        merged.total === snapshot.total &&
        merged.measuring === snapshot.measuring
      ) {
        return
      }
      snapshot = merged
      for (const listener of listeners) listener()
    }
  }
}
