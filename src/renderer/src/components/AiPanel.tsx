import { useEffect, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remend from 'remend'
import remarkGfm from 'remark-gfm'
import { AI_FONT_SIZE_MAX, AI_FONT_SIZE_MIN } from '@core/types'
import { findSentenceAt, normalizeWhitespace } from '@core/text/sentence'
import { offsetAtPoint, wordAtOffset } from '../lib/selection'
import { Icon } from './Icon'

type Phase = 'preparing' | 'reasoning' | 'streaming' | 'done' | 'error'

/** 弹窗里右键一个单词时抛给阅读器的内容：坐标 + 词 + 它所在的句子 */
export interface AiWordHit {
  x: number
  y: number
  word: string
  sentence: string
}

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
  /** 弹窗正文的字号（px）；按书保存，改完立刻生效 */
  fontSize: number
  onFontSize: (next: number) => void
  /**
   * 弹窗里右键某个单词。解释里出现的生词同样值得查一下，
   * 但查词/加词/朗读的逻辑都在阅读器里，这里只负责报位置。
   */
  onWordMenu?: (hit: AiWordHit) => void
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

/**
 * 弹窗里"一段文字"的边界。取词和取句都以块为单位：
 * 解释里的 `<strong>`、`<code>` 会把一句话切成好几个文本节点，
 * 按块拼回整段才拿得到完整的句子。
 */
const WORD_BLOCK_SELECTOR = [
  '.ai-panel__selection',
  '.ai-error__message',
  '.ai-markdown p',
  '.ai-markdown li',
  '.ai-markdown blockquote',
  '.ai-markdown h2',
  '.ai-markdown h3',
  '.ai-markdown h4',
  '.ai-markdown td',
  '.ai-markdown th',
  '.ai-markdown dd'
].join(', ')

/** 中日韩文字：没有分词器，右键它们不该顺手"跳"到旁边的英文单词 */
const CJK_CHAR = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]/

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
function markdownForDisplay(content: string, streaming: boolean): string {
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

/** 右键位置 → 英文单词 + 它所在的句子；中文没有分词器，返回 null */
function wordUnderPoint(x: number, y: number): { word: string; sentence: string } | null {
  const block = document.elementFromPoint(x, y)?.closest(WORD_BLOCK_SELECTOR) as HTMLElement | null
  if (!block) return null
  const text = block.textContent ?? ''
  if (!text.trim()) return null
  // offsetAtPoint 用 caretRangeFromPoint，和书页里"点哪里取哪个词"同一套换算
  const offset = offsetAtPoint(document, block, x, y)
  // wordAtOffset 在非单词字符上会向右"补"到下一个词：中文句子里右键会误选远处的英文，
  // 这里先挡住（和书页 wordAtPoint 里的 CJK 判断一致）。
  if (CJK_CHAR.test(text[offset] ?? '')) return null
  const word = wordAtOffset(text, offset)
  if (!word) return null
  const span = findSentenceAt(text, word.start)
  const sentence = normalizeWhitespace(text.slice(span.start, span.end))
  return { word: word.text, sentence: sentence || word.text }
}

export default function AiPanel(props: AiPanelProps): React.JSX.Element {
  const {
    bookId,
    cfi,
    text,
    word,
    mode = 'passage',
    contextBefore,
    contextAfter,
    bookTitle,
    fontSize,
    onFontSize,
    onWordMenu,
    onClose,
    onOpenSettings
  } = props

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

  /** 字号每点一下存一次（阅读器那边按书落库 + 250ms 节流） */
  const changeFont = (delta: number): void => {
    const next = Math.max(AI_FONT_SIZE_MIN, Math.min(AI_FONT_SIZE_MAX, fontSize + delta))
    if (next !== fontSize) onFontSize(next)
  }

  /**
   * 右键取词。没落在英文单词上时不拦默认行为——
   * 中文没有分词器（和书页里"中文退化成整句"同一个限制），
   * 弹一个只有两项可用的菜单反而让人以为点错了。
   */
  const handleContextMenu = (event: React.MouseEvent<HTMLElement>): void => {
    if (!onWordMenu) return
    const hit = wordUnderPoint(event.clientX, event.clientY)
    if (!hit) return
    event.preventDefault()
    onWordMenu({ x: event.clientX, y: event.clientY, ...hit })
  }

  return (
    <aside
      className="ai-panel"
      style={{ '--ai-fs': `${fontSize}px` } as React.CSSProperties}
      onContextMenu={handleContextMenu}
    >
      <header className="ai-panel__header">
        <span className="ai-panel__glyph" aria-hidden="true">
          <Icon name="sparkles" size={14} />
        </span>
        <span className="ai-panel__title">{mode === 'word' ? 'AI 词义' : 'AI 精读'}</span>
        {meta.model && <span className="ai-panel__model">{meta.model}</span>}
        <div className="ai-panel__right">
          <div className="ai-panel__font" role="group" aria-label="解释字号">
            <button
              className="ai-panel__font-btn"
              onClick={() => changeFont(-1)}
              disabled={fontSize <= AI_FONT_SIZE_MIN}
              title="字号减小"
              aria-label="字号减小"
            >
              A−
            </button>
            <span className="ai-panel__font-value" aria-label="当前字号">
              {fontSize}
            </span>
            <button
              className="ai-panel__font-btn"
              onClick={() => changeFont(1)}
              disabled={fontSize >= AI_FONT_SIZE_MAX}
              title="字号增大"
              aria-label="字号增大"
            >
              A+
            </button>
          </div>
          <button className="btn btn--ghost btn--small" onClick={onClose} title="关闭">
            关闭
          </button>
        </div>
      </header>

      {/* 顶部固定区：答案里不再复述原文，原文只在这里展示一次 */}
      <div className="ai-panel__quote">
        <span className="ai-panel__quote-label">原文</span>
        <div className="ai-panel__selection" title={text}>
          {text}
        </div>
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
                {/*
                 * 流式内容随时可能停在半截 Markdown 上（未闭合的 **、反引号、
                 * [链接](url）。直接把原始 content 交给 ReactMarkdown，会把
                 * 标记符号当正文露出来，还会在闭合时整段重排。渲染前先让
                 * remend 把未闭合的块补齐。复制 / 重新生成用的仍是原始 content。
                 */}
                <ReactMarkdown remarkPlugins={[remarkGfm]}>
                  {markdownForDisplay(content, phase === 'streaming')}
                </ReactMarkdown>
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
