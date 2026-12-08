import { useSyncExternalStore } from 'react'

const QUERY = '(prefers-reduced-motion: reduce)'

let initialized = false
let current = false
const listeners = new Set<() => void>()

function readReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  try {
    return window.matchMedia(QUERY).matches
  } catch {
    return false
  }
}

function ensureSubscribed(): void {
  if (initialized) return
  initialized = true
  current = readReducedMotion()
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
  try {
    const mq = window.matchMedia(QUERY)
    const onChange = (): void => {
      const next = mq.matches
      if (next === current) return
      current = next
      for (const listener of listeners) listener()
    }
    mq.addEventListener('change', onChange)
  } catch {
    // 无 matchMedia 事件支持时保留静态读取结果
  }
}

/** 同步读取系统「减少动态效果」设置（单一共享媒体查询监听）。 */
export function prefersReducedMotion(): boolean {
  ensureSubscribed()
  return current
}

export function subscribeReducedMotion(listener: () => void): () => void {
  ensureSubscribed()
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** 响应系统「减少动态效果」偏好变化的 Hook。 */
export function useReducedMotion(): boolean {
  return useSyncExternalStore(subscribeReducedMotion, prefersReducedMotion, () => false)
}
