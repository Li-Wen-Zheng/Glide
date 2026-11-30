/**
 * 应用内诊断日志。
 *
 * 为什么需要：iOS 上要连 Safari 的「开发」菜单看 console，必须有一台 Mac。
 * 这个项目只在 Windows 上开发，所以真机出问题时基本是瞎的——
 * 与其让人猜"为什么白屏"，不如把 error / unhandledrejection 记在内存里，
 * 在设置页里能直接看到、能复制出来。
 *
 * 只保留最近 60 条，不写盘：这是排障用的，不是日志系统。
 */

export interface LogEntry {
  at: number
  level: 'error' | 'warn' | 'info'
  text: string
}

const MAX_ENTRIES = 60
const entries: LogEntry[] = []
const listeners = new Set<() => void>()

function stringify(value: unknown): string {
  if (value instanceof Error) return `${value.name}: ${value.message}`
  if (typeof value === 'string') return value
  try {
    const json = JSON.stringify(value)
    return json ?? String(value)
  } catch {
    return String(value)
  }
}

function push(level: LogEntry['level'], parts: unknown[]): void {
  const text = parts.map(stringify).join(' ').slice(0, 600)
  if (!text.trim()) return
  entries.push({ at: Date.now(), level, text })
  if (entries.length > MAX_ENTRIES) entries.splice(0, entries.length - MAX_ENTRIES)
  if (level === 'error') forward(text)
  for (const listener of listeners) listener()
}

let installed = false
/** 单次会话最多转发多少条到主进程：控制台刷屏时不要把 main.log 也刷爆 */
let forwarded = 0
const MAX_FORWARD = 50

/** 错误同时落一份到主进程的 electron-log（Windows 上是 %APPDATA%\AYreader\logs\main.log） */
function forward(text: string): void {
  if (forwarded >= MAX_FORWARD) return
  try {
    const api = window.api
    if (!api?.app?.logError) return
    forwarded += 1
    api.app.logError(text)
  } catch {
    // 转发失败不能反过来影响界面
  }
}

/** 在 render 之前调用一次；重复调用是安全的 */
export function installDebugLog(): void {
  if (installed) return
  installed = true

  const originalError = console.error.bind(console)
  const originalWarn = console.warn.bind(console)

  console.error = (...args: unknown[]) => {
    push('error', args)
    originalError(...args)
  }
  console.warn = (...args: unknown[]) => {
    push('warn', args)
    originalWarn(...args)
  }

  window.addEventListener('error', (event) => {
    const detail = event.error instanceof Error ? event.error : event.message
    push('error', [`未捕获错误：${stringify(detail)}`, `@ ${event.filename ?? '?'}:${event.lineno ?? 0}`])
  })

  window.addEventListener('unhandledrejection', (event) => {
    push('error', [`未处理的 Promise 拒绝：${stringify(event.reason)}`])
  })
}

export function getLogs(): LogEntry[] {
  return entries.slice()
}

export function subscribeLogs(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function clearLogs(): void {
  entries.length = 0
  for (const listener of listeners) listener()
}
