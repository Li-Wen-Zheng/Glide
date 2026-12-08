import { useCallback, useEffect, useRef, useState } from 'react'
import remend from 'remend'
import type { ExplainRequest } from '@core/types'

export type AiExplainPhase = 'idle' | 'preparing' | 'reasoning' | 'streaming' | 'done' | 'error'

export interface AiExplainMeta {
  model?: string
  latencyMs?: number
  inputTokens?: number
  outputTokens?: number
  fromCache?: boolean
  aborted?: boolean
}

/**
 * remend 只补"成对定界符"（`**文字` → `**文字**`），下面三类尾巴它不补、
 * 会按字面量露一两个 token，流式慢时肉眼可见：
 *  1) 末尾只剩一个开定界符：`**` / `` ` `` / `~~`（后面还没有内容）；
 *  2) 方括号已经闭合、但 `(url)` 还没到：`[简单句]`（会先渲染成真的方括号）；
 *  3) 有序列表的序号先到、点还没到：`1`（先当正文，随后又跳成列表标记）。
 * 先摘掉这一小段再交给 remend；完整内容不受影响：闭合定界符会由 remend 原样补回。
 */
const STREAM_TAIL_PATTERNS = [
  /[ \t]*!?\[[^[\]\n]{1,200}\][ \t]*$/,
  /[ \t]*(?:\*{1,3}|`{1,3}|~{1,2})[ \t]*$/,
  /\n[ \t]*\d{1,2}[ \t]*$/
]

/** 流式阶段补全半截 Markdown；done 阶段只走 remend，保证最终显示 = content */
export function markdownForDisplay(content: string, streaming: boolean): string {
  let text = content
  if (streaming) {
    // 摘掉一类尾巴可能让另一类露出来（如 `**[x]**`），最多跑 4 轮直到稳定
    for (let i = 0; i < 4; i += 1) {
      const next = STREAM_TAIL_PATTERNS.reduce((acc, pattern) => acc.replace(pattern, ''), text)
      if (next === text) break
      text = next
    }
  }
  return remend(text, { linkMode: 'text-only' })
}

/**
 * AI 划词解释流式订阅 Hook（AiPanel 与 DictPanel 内联 AI 共用）。
 *
 * `request` 为 null 时处于 idle，不发任何请求；一旦给出请求或递增 `nonce`，
 * 自动订阅流式增量 / 思考字符数 / 缓存命中 / 结束状态，并在卸载或切换时取消旧请求。
 */
export function useAiExplain(
  request: ExplainRequest | null,
  nonce: number
): {
  phase: AiExplainPhase
  content: string
  error: string | null
  reasoningChars: number
  meta: AiExplainMeta
  busy: boolean
  stop: () => void
} {
  const [phase, setPhase] = useState<AiExplainPhase>(request ? 'preparing' : 'idle')
  const [content, setContent] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [reasoningChars, setReasoningChars] = useState(0)
  const [meta, setMeta] = useState<AiExplainMeta>({})
  const requestIdRef = useRef<string | null>(null)

  const bookId = request?.bookId ?? null
  const cfi = request?.cfi ?? null
  const text = request?.text ?? ''
  const word = request?.word
  const mode = request?.mode
  const contextBefore = request?.contextBefore
  const contextAfter = request?.contextAfter
  const bookTitle = request?.bookTitle
  const instruction = request?.instruction
  const enabled = Boolean(request)

  useEffect(() => {
    requestIdRef.current = null
    setContent('')
    setError(null)
    setReasoningChars(0)
    setMeta({})

    if (!enabled) {
      setPhase('idle')
      return
    }

    let cancelled = false
    let unsubscribe: (() => void) | undefined
    /**
     * 增量按帧合并。
     *
     * 每个 token 一次 setContent 就是一次 AiPanel 全量重渲染：markdownForDisplay
     * 要跑 remend + 3 个正则 × 最多 4 轮，ReactMarkdown 还要把整段重新解析一遍。
     * 内容越长单次越贵，于是越流越卡（O(n²)）。合并到一帧一次后每帧只解析一次。
     */
    let pendingDelta = ''
    let pendingReasoning = 0
    let flushRaf: number | null = null

    const flushPending = (): void => {
      if (flushRaf !== null) {
        cancelAnimationFrame(flushRaf)
        flushRaf = null
      }
      const delta = pendingDelta
      const reasoning = pendingReasoning
      pendingDelta = ''
      pendingReasoning = 0
      if (delta) setContent((c) => c + delta)
      if (reasoning) setReasoningChars((n) => n + reasoning)
    }

    const scheduleFlush = (): void => {
      if (flushRaf !== null) return
      flushRaf = requestAnimationFrame(() => {
        flushRaf = null
        flushPending()
      })
    }

    setPhase('preparing')

    const run = async (): Promise<void> => {
      try {
        const start = await window.api.ai.explain({
          bookId,
          cfi,
          text,
          word,
          mode,
          contextBefore,
          contextAfter,
          bookTitle,
          instruction
        })
        if (cancelled) {
          // 面板已经关了 / 选区已经换了：IPC 已经返回 requestId，但没人订阅了。
          // 顺手掐掉，否则主进程要挂到 180s 超时才回收（与 useAiFollowUp 的 generation 处理一致）。
          if (start.requestId) void window.api.ai.cancel(start.requestId)
          return
        }
        setMeta((m) => ({ ...m, model: start.model }))

        if (start.fromCache && start.cachedText) {
          setContent(start.cachedText)
          setPhase('done')
          setMeta((m) => ({ ...m, fromCache: true }))
          return
        }

        requestIdRef.current = start.requestId
        unsubscribe = window.api.ai.onEvent((id, event) => {
          if (id !== start.requestId) return
          if (event.type === 'reasoning') {
            pendingReasoning += event.delta.length
            scheduleFlush()
            setPhase((p) => (p === 'preparing' ? 'reasoning' : p))
          } else if (event.type === 'content') {
            pendingDelta += event.delta
            scheduleFlush()
            setPhase('streaming')
          } else if (event.type === 'done') {
            // 收尾必须同步落地：否则「复制 / 重新生成」拿到的 content 缺最后一段
            flushPending()
            setPhase('done')
            setMeta((m) => ({
              ...m,
              latencyMs: event.latencyMs,
              inputTokens: event.inputTokens,
              outputTokens: event.outputTokens,
              aborted: event.aborted
            }))
          } else if (event.type === 'error') {
            flushPending()
            setError(event.message)
            setPhase('error')
          }
        })
        setPhase('reasoning')
      } catch (e) {
        if (!cancelled) {
          flushPending()
          setError(e instanceof Error ? e.message : String(e))
          setPhase('error')
        }
      }
    }

    void run()

    return () => {
      cancelled = true
      unsubscribe?.()
      if (flushRaf !== null) {
        cancelAnimationFrame(flushRaf)
        flushRaf = null
      }
      const id = requestIdRef.current
      requestIdRef.current = null
      if (id) void window.api.ai.cancel(id)
    }
  }, [enabled, bookId, cfi, text, word, mode, contextBefore, contextAfter, bookTitle, instruction, nonce])

  const stop = useCallback((): void => {
    const id = requestIdRef.current
    if (id) void window.api.ai.cancel(id)
  }, [])

  const busy = phase === 'preparing' || phase === 'reasoning' || phase === 'streaming'

  return {
    phase,
    content,
    error,
    reasoningChars,
    meta,
    busy,
    stop
  }
}

// ---------------------------------------------------------------- 追问（1–2 轮）

/**
 * 同一张解释卡片里最多追问几轮。
 * 再多就不是"轻量追问"了：重新划一次词/句、拿到完整解释更清楚，也更省 token。
 */
export const AI_FOLLOW_UP_MAX_ROUNDS = 2

export interface AiFollowUpTurn {
  question: string
  content: string
  /** streaming = 正在流式；done = 完成；aborted = 用户停止（保留已收到的部分）；error = 失败 */
  phase: 'streaming' | 'done' | 'aborted' | 'error'
  error?: string | null
}

export interface AiFollowUpApi {
  turns: AiFollowUpTurn[]
  /** 有一轮追问正在流式输出 */
  busy: boolean
  /** 已经问满 {@link AI_FOLLOW_UP_MAX_ROUNDS} 轮 */
  full: boolean
  ask: (question: string) => void
  stop: () => void
  /** 重试某一轮（带轮次下标）：只允许最后一轮，避免拿旧轮的重试去顶掉后面的对话 */
  retry: (index: number) => void
  reset: () => void
}

/** reset 时复用同一个空数组：React 见到同一引用就不会白白重渲染一次 */
const NO_TURNS: AiFollowUpTurn[] = []

/**
 * 解释卡片内的追问状态（与 useAiExplain 并列，而不是塞进去）。
 *
 * 为什么不合并：`useAiExplain` 的语义是"请求变了就把回答清空重来"，
 * 而追问的答案必须**接在首轮回答后面**显示，不能顶掉它。所以追问单独一份状态：
 *  - history 只带**已经答完**的轮次（正在流的那轮不重复喂给模型）；
 *  - 同一时间只允许一轮在流（流式中再点发送会被忽略）；
 *  - 最多 {@link AI_FOLLOW_UP_MAX_ROUNDS} 轮，问满后 ask 直接拒绝（界面同时禁用输入）；
 *  - `reset()` 会顺带取消在途请求：切选区 / 关面板 / 重新生成都调它；
 *  - 失败或中途停止的**最后一轮**可以重试（`retry(index)`，不占新的轮次）；
 *    更早的轮次不能单独重跑——后面轮次的 history 依赖它的答案，重跑会让后续上下文失效。
 *
 * 流式增量同样按帧合并（理由见 useAiExplain 里的注释）：追问回答较短，
 * 但同一套解析成本在，逐 token setState 仍会拖慢面板。
 */
export function useAiFollowUp(base: ExplainRequest | null): AiFollowUpApi {
  const [turns, setTurns] = useState<AiFollowUpTurn[]>(NO_TURNS)
  const [busy, setBusy] = useState(false)
  const baseRef = useRef(base)
  baseRef.current = base
  const turnsRef = useRef<AiFollowUpTurn[]>(NO_TURNS)
  const busyRef = useRef(false)
  const requestIdRef = useRef<string | null>(null)
  const unsubscribeRef = useRef<(() => void) | null>(null)
  const rafRef = useRef<number | null>(null)
  const pendingRef = useRef('')
  /** 每次 reset 递增：旧的流回调对不上代数就整段丢掉，不会把已清空的面板又写回来 */
  const generationRef = useRef(0)

  const commit = (next: AiFollowUpTurn[]): void => {
    turnsRef.current = next
    setTurns(next)
  }

  const updateTurn = (index: number, patch: Partial<AiFollowUpTurn>): void => {
    commit(turnsRef.current.map((turn, i) => (i === index ? { ...turn, ...patch } : turn)))
  }

  const appendContent = (index: number, delta: string): void => {
    commit(
      turnsRef.current.map((turn, i) =>
        i === index ? { ...turn, content: turn.content + delta } : turn
      )
    )
  }

  const cancelFlush = (): void => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current)
      rafRef.current = null
    }
  }

  /** 把攒下的增量立刻落地（done / error / 停止时必须同步落，否则最后一段会丢） */
  const flushAt = (index: number): void => {
    cancelFlush()
    const delta = pendingRef.current
    pendingRef.current = ''
    if (delta) appendContent(index, delta)
  }

  const scheduleFlush = (index: number): void => {
    if (rafRef.current !== null) return
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null
      const delta = pendingRef.current
      pendingRef.current = ''
      if (delta) appendContent(index, delta)
    })
  }

  /** 只退订（流已经结束），不 cancel */
  const detachStream = (): void => {
    unsubscribeRef.current?.()
    unsubscribeRef.current = null
    requestIdRef.current = null
  }

  const startTurn = (question: string, index: number): void => {
    const request = baseRef.current
    if (!request) return
    const generation = generationRef.current

    // 只有已经答完的轮次进 history：正在流的那轮写进去会变成"模型自己回答自己"
    const history: Array<{ role: 'user' | 'assistant'; content: string }> = []
    for (const turn of turnsRef.current.slice(0, index)) {
      if (!turn.question.trim()) continue
      history.push({ role: 'user', content: turn.question })
      if (turn.content.trim()) history.push({ role: 'assistant', content: turn.content })
    }

    cancelFlush()
    pendingRef.current = ''
    busyRef.current = true
    setBusy(true)
    // 新的一轮是追加，重试是替换同一轮：两种都从 index 处截断再 push，
    // 不能用 updateTurn——turn 还不存在时它 map 不到任何元素（会静默丢一轮）
    const nextTurns = turnsRef.current.slice(0, index)
    nextTurns.push({ question, content: '', phase: 'streaming', error: null })
    commit(nextTurns)

    const finish = (patch: Partial<AiFollowUpTurn>): void => {
      if (generation !== generationRef.current) return
      busyRef.current = false
      setBusy(false)
      updateTurn(index, patch)
    }

    void (async () => {
      try {
        const start = await window.api.ai.explain({
          bookId: request.bookId,
          cfi: request.cfi,
          text: request.text,
          word: request.word,
          mode: request.mode,
          contextBefore: request.contextBefore,
          contextAfter: request.contextAfter,
          bookTitle: request.bookTitle,
          // 追问沿用首轮的模式（词 / 整句），但不带 instruction：
          // 主干拆解那套模板会把回答压成固定结构，追问只需要简短结论
          followUp: { history, question }
        })
        if (generation !== generationRef.current) {
          // 面板已经关了 / 选区已经换了：请求已经发出去，没人订阅就顺手掐掉，
          // 否则主进程要挂到 180s 超时才回收
          if (start.requestId) void window.api.ai.cancel(start.requestId)
          return
        }
        if (start.fromCache && start.cachedText) {
          finish({ content: start.cachedText, phase: 'done' })
          return
        }
        requestIdRef.current = start.requestId
        unsubscribeRef.current = window.api.ai.onEvent((id, event) => {
          if (id !== start.requestId || generation !== generationRef.current) return
          if (event.type === 'content') {
            pendingRef.current += event.delta
            scheduleFlush(index)
          } else if (event.type === 'done') {
            flushAt(index)
            detachStream()
            finish({ phase: event.aborted ? 'aborted' : 'done' })
          } else if (event.type === 'error') {
            flushAt(index)
            detachStream()
            finish({ phase: 'error', error: event.message })
          }
        })
      } catch (e) {
        if (generation !== generationRef.current) return
        finish({ phase: 'error', error: e instanceof Error ? e.message : String(e) })
      }
    })()
  }

  const ask = (raw: string): void => {
    const question = raw.trim()
    if (!question || busyRef.current) return
    if (turnsRef.current.length >= AI_FOLLOW_UP_MAX_ROUNDS) return
    startTurn(question, turnsRef.current.length)
  }

  const stop = (): void => {
    const id = requestIdRef.current
    if (id) void window.api.ai.cancel(id)
  }

  const retry = (index: number): void => {
    if (busyRef.current) return
    if (!Number.isInteger(index) || index < 0) return
    // 只允许重试最后一轮：更早那轮的答案已经被后面几轮带进 history，
    // 单独重跑会让后续轮次基于一份不存在的回答继续（R2-F1）。
    if (index !== turnsRef.current.length - 1) return
    const question = turnsRef.current[index].question
    if (!question.trim()) return
    startTurn(question, index)
  }

  const reset = (): void => {
    generationRef.current += 1
    cancelFlush()
    pendingRef.current = ''
    const id = requestIdRef.current
    requestIdRef.current = null
    unsubscribeRef.current?.()
    unsubscribeRef.current = null
    if (id) void window.api.ai.cancel(id)
    busyRef.current = false
    setBusy(false)
    turnsRef.current = NO_TURNS
    setTurns((prev) => (prev.length ? NO_TURNS : prev))
  }

  // 关面板 / 切走时卸载：在途请求必须掐掉，不留一条没人看的流
  useEffect(() => {
    return () => {
      generationRef.current += 1
      cancelFlush()
      unsubscribeRef.current?.()
      unsubscribeRef.current = null
      const id = requestIdRef.current
      requestIdRef.current = null
      if (id) void window.api.ai.cancel(id)
    }
  }, [])

  return {
    turns,
    busy,
    full: turns.length >= AI_FOLLOW_UP_MAX_ROUNDS,
    ask,
    stop,
    retry,
    reset
  }
}
