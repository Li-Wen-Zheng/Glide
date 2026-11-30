/**
 * 界面外观设置的渲染层单一来源。
 *
 * 为什么不用 context / prop 一层层传：设置弹窗挂在 Library 和 Reader 两个
 * 完全不同的分支里，而真正需要读"开合样式"的是 App。让两边都订阅同一个
 * 模块级 store，比给两棵组件树各加一串 props 更稳，也不会因为外观变化
 * 把整个 Reader 重新渲染一遍。
 *
 * 启动时在 main.tsx 里先 hydrate 再 render，保证用户保存的样式在第一次
 * 开书时就生效，而不是先播一帧默认纸页再换。
 *
 * 一套样式同时决定开书和合书（合书是开书的倒放），所以这里只存一个 motion。
 */

import { useSyncExternalStore } from 'react'
import type { AppearanceSettings, BookMotion } from '@core/types'
import { DEFAULT_APPEARANCE, normalizeAppearance } from '@core/types'

let state: AppearanceSettings = DEFAULT_APPEARANCE
let hydrated = false
let hydrating: Promise<void> | null = null
const listeners = new Set<() => void>()

function emit(): void {
  for (const listener of listeners) listener()
}

export function getAppearanceSnapshot(): AppearanceSettings {
  return state
}

export function subscribeAppearance(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/**
 * 读一次持久化设置。失败时保留默认值——外观不是启动的必要条件，
 * 读不到不该把整个界面卡住。
 */
export function hydrateAppearance(): Promise<void> {
  if (hydrated) return Promise.resolve()
  if (hydrating) return hydrating
  hydrating = (async () => {
    try {
      const saved = await window.api.settings.getAppearance()
      state = normalizeAppearance(saved)
      hydrated = true
      emit()
    } catch (error) {
      console.warn('读取界面外观设置失败，使用默认纸页', error)
      hydrated = true
    } finally {
      hydrating = null
    }
  })()
  return hydrating
}

/**
 * 选中即保存（开合是同一个样式，只写一个值）。先改本地状态让卡片立刻有反馈，
 * 失败再回滚。返回的保存结果仍过一遍 normalize：主进程/浏览器实现可能来自旧版本。
 */
export async function setAppearanceMotion(motion: BookMotion): Promise<void> {
  if (!hydrated) await hydrateAppearance()
  if (state.motion === motion) return

  const previous = state
  state = { ...state, motion }
  emit()

  try {
    const saved = await window.api.settings.saveAppearance(state)
    state = normalizeAppearance(saved)
    emit()
  } catch (error) {
    state = previous
    emit()
    throw error
  }
}

/** 设置页订阅用；App 这种只读一次的场景直接取 snapshot */
export function useAppearance(): AppearanceSettings {
  return useSyncExternalStore(subscribeAppearance, getAppearanceSnapshot, getAppearanceSnapshot)
}
