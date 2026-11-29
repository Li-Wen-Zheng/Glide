import { useEffect, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { Icon } from './Icon'

type Phase = 'preparing' | 'reasoning' | 'streaming' | 'done' | 'error'

interface AiPanelProps {
  bookId: string | null
  cfi: string | null
  text: string
  /** 词模式下的那个词 */
  word?: string
  mode?: 'word' | 'passage'
  contextBefore?: string
  contextAfter?: string
  bookTitle?: string
  onClose: () => void
  onOpenSettings: () => void
}

interface Meta {
  model?: string
  latencyMs?: number
  inputTokens?: number
  outputTokens?: number
  fromCache?: boolean
  aborted?: boolean
}

export default function AiPanel(props: AiPanelProps): React.JSX.Element {
  const { bookId, cfi, text, word, mode = 'passage', contextBefore, contextAfter, bookTitle, onClose, onOpenSettings } = props

  const [phase, setPhase] = useState<Phase>('preparing')
  const [content, setContent] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [reasoningChars, setReasoningChars] = useState(0)
  const [meta, setMeta] = useState<Meta>({})
  const [nonce, setNonce] = useState(0)
  const [copied, setCopied] = useState(false)
  const requestIdRef = useRef<string | null>(null)

  useEffect(() => {
    let cancelled = false
    let unsubscribe: (() => void) | undefined
    requestIdRef.current = null
    setPhase('preparing')
    setContent('')
    setError(null)
    setReasoningChars(0)
    setMeta({})
    setCopied(false)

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
          bookTitle
        })
        if (cancelled) return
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
            setReasoningChars((n) => n + event.delta.length)
            setPhase((p) => (p === 'preparing' ? 'reasoning' : p))
          } else if (event.type === 'content') {
            setContent((c) => c + event.delta)
            setPhase('streaming')
          } else if (event.type === 'done') {
            setPhase('done')
            setMeta((m) => ({
              ...m,
              latencyMs: event.latencyMs,
              inputTokens: event.inputTokens,
              outputTokens: event.outputTokens,
              aborted: event.aborted
            }))
          } else if (event.type === 'error') {
            setError(event.message)
            setPhase('error')
          }
        })
        setPhase('reasoning')
      } catch (e) {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : String(e))
          setPhase('error')
        }
      }
    }

    void run()

    return () => {
      cancelled = true
      unsubscribe?.()
      const id = requestIdRef.current
      requestIdRef.current = null
      if (id) void window.api.ai.cancel(id)
    }
  }, [bookId, cfi, text, word, mode, contextBefore, contextAfter, bookTitle, nonce])

  const stop = (): void => {
    const id = requestIdRef.current
    if (id) void window.api.ai.cancel(id)
  }

  const copy = async (): Promise<void> => {
    if (!content) return
    try {
      await navigator.clipboard.writeText(content)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      // 剪贴板被拒时不打扰用户
    }
  }

  const busy = phase === 'preparing' || phase === 'reasoning' || phase === 'streaming'

  return (
    <aside className="ai-panel">
      <header className="ai-panel__header">
        <span className="ai-panel__glyph" aria-hidden="true">
          <Icon name="sparkles" size={14} />
        </span>
        <span className="ai-panel__title">{mode === 'word' ? 'AI 词义' : 'AI 精读'}</span>
        {meta.model && <span className="ai-panel__model">{meta.model}</span>}
        <button className="btn btn--ghost btn--small" onClick={onClose} title="关闭">
          关闭
        </button>
      </header>

      <div className="ai-panel__selection" title={text}>
        {text}
      </div>

      <div className="ai-panel__body">
        {phase === 'error' ? (
          <div className="ai-error">
            <p className="ai-error__title">解释失败</p>
            <p className="ai-error__message">{error}</p>
            <div className="ai-error__actions">
              {error?.includes('API Key') && (
                <button className="btn btn--small" onClick={onOpenSettings}>
                  去设置 Key
                </button>
              )}
              <button className="btn btn--small" onClick={() => setNonce((n) => n + 1)}>
                重试
              </button>
            </div>
          </div>
        ) : (
          <>
            {(phase === 'preparing' || phase === 'reasoning') && !content && (
              <div className="ai-thinking">
                <span className="ai-thinking__orb" aria-hidden="true">
                  <Icon name="sparkles" size={14} />
                </span>
                <span className="ai-thinking__label">
                  {phase === 'reasoning'
                    ? `模型正在分析${reasoningChars ? `（已生成 ${reasoningChars} 字思考）` : ''}…`
                    : '正在发送…'}
                </span>
                <span className="ai-thinking__dots" aria-hidden="true">
                  <i />
                  <i />
                  <i />
                </span>
              </div>
            )}

            {content && (
              <div className="ai-markdown">
                <ReactMarkdown remarkPlugins={[remarkGfm]}>{content}</ReactMarkdown>
                {phase === 'streaming' && <span className="ai-caret" />}
              </div>
            )}
          </>
        )}
      </div>

      <footer className="ai-panel__footer">
        <span className="ai-panel__meta">
          {meta.fromCache && '来自缓存 · '}
          {typeof meta.latencyMs === 'number' && !meta.fromCache && `${(meta.latencyMs / 1000).toFixed(1)}s · `}
          {meta.outputTokens ? `${meta.outputTokens} tokens` : ''}
          {meta.aborted ? ' · 已取消' : ''}
        </span>
        <div className="ai-panel__actions">
          {busy && (
            <button className="btn btn--small" onClick={stop}>
              停止
            </button>
          )}
          {!busy && (
            <button className="btn btn--small" onClick={() => setNonce((n) => n + 1)}>
              重新生成
            </button>
          )}
          <button className="btn btn--small" onClick={() => void copy()} disabled={!content}>
            {copied ? '已复制' : '复制'}
          </button>
        </div>
      </footer>
    </aside>
  )
}
