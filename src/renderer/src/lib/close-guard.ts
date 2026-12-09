/**
 * 窗口关闭前保护（未保存编辑 / 导入进行中）。
 *
 * 多处组件（如设置弹窗未保存 AI 配置、书库正在导入图书、笔记/卡片编辑中）可同时注册，
 * 统一汇总成单一原因同步给主进程 `app:set-close-guard`，浏览器预览下同步走 `beforeunload`。
 */

import { useEffect, useId } from 'react'

const activeGuards = new Map<string, string>()

function syncCloseGuard(): void {
  const firstReason = activeGuards.values().next().value ?? null
  try {
    window.api?.app?.setCloseGuard?.(firstReason)
  } catch {
    // 窗口卸载中忽略
  }
}

export function setNamedCloseGuard(id: string, reason: string | null): void {
  if (reason && reason.trim()) {
    activeGuards.set(id, reason.trim())
  } else {
    activeGuards.delete(id)
  }
  syncCloseGuard()
}

export function useCloseGuard(active: boolean, reason: string): void {
  const id = useId()
  useEffect(() => {
    setNamedCloseGuard(id, active ? reason : null)
    return () => {
      setNamedCloseGuard(id, null)
    }
  }, [id, active, reason])
}
