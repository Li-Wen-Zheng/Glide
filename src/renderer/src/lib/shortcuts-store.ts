/**
 * 全局快捷键表的渲染层单一来源。
 *
 * 与 appearance.ts 一致：设置弹窗修改任意快捷键后立刻同步到阅读页、
 * 查词浮窗、AI 面板、全部卡片与复习页，无需关闭设置后再重新挂载路由。
 */

import { useSyncExternalStore } from 'react'
import { DEFAULT_SHORTCUTS, sanitizeShortcuts } from '@core/shortcuts'
import type { ShortcutMap } from '@core/shortcuts'

let state: ShortcutMap = DEFAULT_SHORTCUTS
let hydrated = false
let hydrating: Promise<void> | null = null
const listeners = new Set<() => void>()

function emit(): void {
  for (const listener of listeners) listener()
}

export function getShortcutsSnapshot(): ShortcutMap {
  return state
}

export function subscribeShortcuts(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function setShortcutsSnapshot(map: ShortcutMap): void {
  state = sanitizeShortcuts(map)
  hydrated = true
  emit()
}

export function hydrateShortcuts(): Promise<void> {
  if (hydrated) return Promise.resolve()
  if (hydrating) return hydrating
  hydrating = (async () => {
    try {
      const saved = await window.api.settings.getShortcuts()
      state = sanitizeShortcuts(saved)
      hydrated = true
      emit()
    } catch {
      hydrated = true
      emit()
    } finally {
      hydrating = null
    }
  })()
  return hydrating
}

export function useShortcuts(): ShortcutMap {
  return useSyncExternalStore(subscribeShortcuts, getShortcutsSnapshot, getShortcutsSnapshot)
}
