import { useCallback, useEffect, useRef, useState } from 'react'
import { DEFAULT_READER_STYLE } from '@core/types'
import type { ReaderStyle, ReaderTheme } from '@core/types'
import { buildReaderCss } from '@core/epub/style'
import { createFoliateView, guardRendererAgainstEarlyRender, textOf, toArrayBuffer, tocLabel } from '../lib/foliate'
import type { FoliateViewElement, RelocateDetail, TocItem } from '../lib/foliate'
import { clearHighlight, highlightSentence, offsetAtPoint } from '../lib/selection'
import { findSentenceAt, normalizeWhitespace } from '@core/text/sentence'
import AiPanel from '../components/AiPanel'
import SettingsDialog from '../components/SettingsDialog'
import '../styles/reader.css'
import '../styles/ai.css'

interface ReaderProps {
  bookId: string
  /** 从生词本"去原文"进来时指定位置，优先于保存的进度 */
  initialCfi?: string
  onBack: () => void
}

/** Ctrl+点击选中的那一段 */
interface AiTarget {
  text: string
  cfi: string | null
  before: string
  after: string
}

const THEMES: Array<{ key: ReaderTheme; label: string }> = [
  { key: 'light', label: '白纸' },
  { key: 'sepia', label: '米黄' },
  { key: 'dark', label: '夜间' }
]

/** 进度保存的节流窗口：翻页很频繁，不能每页都写盘 */
const SAVE_DELAY = 700

function TocList({
  items,
  onJump,
  depth = 0
}: {
  items: TocItem[]
  onJump: (href: string) => void
  depth?: number
}): React.JSX.Element {
  return (
    <ul className="toc__list" style={{ paddingLeft: depth === 0 ? 0 : 14 }}>
      {items.map((item, index) => (
        <li key={`${item.href}-${index}`}>
          {item.href ? (
            <button className="toc__item" onClick={() => onJump(item.href)}>
              {tocLabel(item.label)}
            </button>
          ) : (
            <span className="toc__item toc__item--static">{tocLabel(item.label)}</span>
          )}
          {item.subitems?.length ? (
            <TocList items={item.subitems} onJump={onJump} depth={depth + 1} />
          ) : null}
        </li>
      ))}
    </ul>
  )
}

export default function Reader({ bookId, initialCfi, onBack }: ReaderProps): React.JSX.Element {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const viewRef = useRef<FoliateViewElement | null>(null)
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pendingRef = useRef<{ cfi: string | null; fraction: number } | null>(null)

  const [title, setTitle] = useState('')
  const [toc, setToc] = useState<TocItem[]>([])
  const [style, setStyle] = useState<ReaderStyle>(DEFAULT_READER_STYLE)
  const [fraction, setFraction] = useState(0)
  const [ready, setReady] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [showToc, setShowToc] = useState(false)
  const [showSettings, setShowSettings] = useState(false)
  const [showAiSettings, setShowAiSettings] = useState(false)
  const [aiTarget, setAiTarget] = useState<AiTarget | null>(null)
  /** 高亮所在的书页 window（每个章节是独立 document，换页就换了） */
  const highlightViewRef = useRef<Window | null>(null)
  /** 上一次已经应用到书页的样式，用来区分"首次挂载"和"用户真的改了设置" */
  const appliedStyleRef = useRef<ReaderStyle | null>(null)

  /** 书页在 iframe 里，键盘事件不会冒泡到窗口，需要同时挂到窗口和每个书页文档上 */
  const onKeydown = useCallback((event: Event) => {
    const key = (event as KeyboardEvent).key
    if (key === 'ArrowLeft') void viewRef.current?.goLeft()
    else if (key === 'ArrowRight') void viewRef.current?.goRight()
  }, [])

  /**
   * Ctrl + 左键点击：把**光标所在的那一句**送给 AI。
   *
   * 产品定义是"一句话到一个句号算一段"，所以不能整段 <p> 都发出去——
   * 一个段落里常有四五句，全发会让模型把每一句都拆一遍，又慢又贵。
   *
   * 用捕获阶段注册，必须抢在 foliate-js 自己的链接处理之前，
   * 否则点在书里的超链接上会被它先当作"打开外链"。
   */
  const onBlockClick = useCallback((event: Event, doc: Document, index: number) => {
    const mouse = event as MouseEvent
    if (!mouse.ctrlKey || mouse.button !== 0) return

    const target = mouse.target as Element | null
    // 注意：这里不能用 instanceof HTMLElement 判断。
    // 被点的元素属于书页 iframe 自己的 window，跨 realm 的 instanceof 永远为 false。
    const block = target?.closest('p, li, blockquote, dd, figcaption, h1, h2, h3, h4, h5, h6') as
      | HTMLElement
      | null
    if (!block) return

    const raw = block.textContent ?? ''
    if (!raw.trim()) return

    mouse.preventDefault()
    mouse.stopPropagation()

    // 点击位置 → 段内字符偏移 → 该偏移所在的句子
    const offset = offsetAtPoint(doc, block, mouse.clientX, mouse.clientY)
    const span = findSentenceAt(raw, offset)
    const sentence = normalizeWhitespace(raw.slice(span.start, span.end))
    if (!sentence) return

    // 高亮这一句（CSS Custom Highlight，不碰书页 DOM，不会打乱 CFI）
    if (highlightViewRef.current) clearHighlight(highlightViewRef.current)
    highlightSentence(doc, block, span)
    highlightViewRef.current = doc.defaultView

    let cfi: string | null = null
    try {
      const range = doc.createRange()
      range.selectNodeContents(block)
      cfi = viewRef.current?.getCFI(index, range) ?? null
    } catch {
      cfi = null
    }

    const before = (block.previousElementSibling?.textContent ?? '').trim().replace(/\s+/g, ' ').slice(-160)
    const after = (block.nextElementSibling?.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 160)

    setAiTarget({ text: sentence.slice(0, 3000), cfi, before, after })
    setShowToc(false)
    setShowSettings(false)
  }, [])

  // ---- 打开书、恢复进度 ----
  useEffect(() => {
    let cancelled = false
    const host = hostRef.current
    if (!host) return

    const flush = (): void => {
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current)
        saveTimerRef.current = null
      }
      const pending = pendingRef.current
      pendingRef.current = null
      if (pending) void window.api.progress.save(bookId, pending.cfi, pending.fraction)
    }

    const scheduleSave = (cfi: string | null, frac: number): void => {
      pendingRef.current = { cfi, fraction: frac }
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
      saveTimerRef.current = setTimeout(() => {
        saveTimerRef.current = null
        const pending = pendingRef.current
        pendingRef.current = null
        if (pending) void window.api.progress.save(bookId, pending.cfi, pending.fraction)
      }, SAVE_DELAY)
    }

    const run = async (): Promise<void> => {
      try {
        const [bytes, savedStyle, progress] = await Promise.all([
          window.api.books.read(bookId),
          window.api.settings.getReaderStyle(),
          window.api.progress.get(bookId)
        ])
        if (cancelled) return
        setStyle(savedStyle)

        const file = new File([toArrayBuffer(bytes)], `${bookId}.epub`, {
          type: 'application/epub+zip'
        })
        const view = createFoliateView()
        viewRef.current = view
        host.append(view)

        await view.open(file)
        if (cancelled) {
          view.close()
          view.remove()
          return
        }

        // 必须在任何重排发生之前装上：换章时 ResizeObserver 会抢在文档就绪前触发
        guardRendererAgainstEarlyRender(view)

        view.renderer.setStyles?.(buildReaderCss(savedStyle))

        view.addEventListener('relocate', (event: Event) => {
          const detail = (event as CustomEvent<RelocateDetail>).detail ?? {}
          const frac = typeof detail.fraction === 'number' ? detail.fraction : 0
          setFraction(frac)
          scheduleSave(detail.cfi ?? null, frac)
        })

        view.addEventListener('load', (event: Event) => {
          const detail = (event as CustomEvent<{ doc?: Document; index?: number }>).detail
          const doc = detail?.doc
          if (!doc) return
          const index = detail?.index ?? 0
          doc.addEventListener('keydown', onKeydown)
          // capture 阶段注册：必须抢在 foliate 的链接处理器之前接管 Ctrl+点击
          doc.addEventListener('click', (e) => onBlockClick(e, doc, index), true)
        })

        setTitle(textOf(view.book.metadata?.title))
        setToc(view.book.toc ?? [])

        // init 内部会处理「有进度就跳过去，没有就从正文开头」，比手写 goTo 可靠
        // 从生词本跳进来时用指定 CFI，覆盖上次阅读位置
        const lastLocation = initialCfi ?? progress?.cfi ?? undefined
        try {
          await view.init({ lastLocation, showTextStart: true })
        } catch {
          // CFI 失效（比如书被替换过）时退回从头读，不要让整页挂掉
          await view.init({ showTextStart: true })
        }
        if (cancelled) return
        setReady(true)
        void window.api.books.touch(bookId)
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e))
      }
    }

    void run()

    return () => {
      cancelled = true
      flush()
      viewRef.current?.close()
      viewRef.current?.remove()
      viewRef.current = null
    }
  }, [bookId, initialCfi, onKeydown, onBlockClick])

  // ---- 样式与排版方式热更新：改字号/行距/主题/翻页方式都不需要重开书 ----
  useEffect(() => {
    const view = viewRef.current
    if (!view || !ready) return
    const previous = appliedStyleRef.current
    appliedStyleRef.current = style

    try {
      // flow 切换会让 paginator 自己重排，先设属性再注入样式
      view.renderer.setAttribute('flow', style.flow)
      view.renderer.setStyles?.(buildReaderCss(style))
      // 首次挂载时不要额外重排：init() 已经排好版，此时再排会和书页加载抢时序
      // （foliate-js 在文档 body 还没解析完时被重排会抛 TypeError）
      if (previous) view.renderer.render?.()
    } catch (e) {
      console.warn('重新排版失败', e)
    }

    void window.api.settings.saveReaderStyle(style)
  }, [style, ready])

  useEffect(() => {
    window.addEventListener('keydown', onKeydown)
    return () => window.removeEventListener('keydown', onKeydown)
  }, [onKeydown])

  const jumpTo = useCallback((fractionValue: number) => {
    setFraction(fractionValue)
    void viewRef.current?.goToFraction(fractionValue)
  }, [])

  const openTocEntry = useCallback((href: string) => {
    void viewRef.current?.goTo(href)
    setShowToc(false)
  }, [])

  const step = (delta: number): void => {
    if (delta < 0) void viewRef.current?.goLeft()
    else void viewRef.current?.goRight()
  }

  const closeAi = (): void => {
    setAiTarget(null)
    if (highlightViewRef.current) {
      clearHighlight(highlightViewRef.current)
      highlightViewRef.current = null
    }
  }

  const percent = Math.round(fraction * 100)

  return (
    <div className="reader" data-theme={style.theme}>
      <header className="reader__bar">
        <button className="btn btn--ghost" onClick={onBack} title="返回书库">
          ← 书库
        </button>
        <span className="reader__title" title={title}>
          {title || '未命名'}
        </span>
        <span className="reader__hint">Ctrl + 点击句子 → AI 解释</span>
        <div className="reader__actions">
          <button
            className={`btn btn--ghost${showToc ? ' is-active' : ''}`}
            onClick={() => {
              setShowToc((v) => !v)
              setShowSettings(false)
            }}
          >
            目录
          </button>
          <button
            className={`btn btn--ghost${showSettings ? ' is-active' : ''}`}
            onClick={() => {
              setShowSettings((v) => !v)
              setShowToc(false)
            }}
          >
            排版
          </button>
        </div>
      </header>

      <div className="reader__stage">
        <div className="reader__host" ref={hostRef} />

        {!ready && !error && <div className="reader__overlay">正在打开…</div>}
        {error && (
          <div className="reader__overlay reader__overlay--error">
            <p>这本书打不开</p>
            <p className="reader__error-detail">{error}</p>
            <button className="btn" onClick={onBack}>
              返回书库
            </button>
          </div>
        )}

        {showToc && (
          <aside className="panel panel--left">
            <div className="panel__header">
              <span>目录</span>
              <button className="btn btn--ghost btn--small" onClick={() => setShowToc(false)}>
                关闭
              </button>
            </div>
            <div className="panel__body">
              {toc.length ? (
                <TocList items={toc} onJump={openTocEntry} />
              ) : (
                <p className="panel__empty">这本书没有目录信息</p>
              )}
            </div>
          </aside>
        )}

        {showSettings && (
          <aside className="panel panel--right">
            <div className="panel__header">
              <span>排版</span>
              <button className="btn btn--ghost btn--small" onClick={() => setShowSettings(false)}>
                关闭
              </button>
            </div>
            <div className="panel__body">
              <div className="setting">
                <span className="setting__label">字号</span>
                <div className="setting__control">
                  <button
                    className="btn btn--small"
                    onClick={() =>
                      setStyle((s) => ({ ...s, fontSize: Math.max(12, s.fontSize - 1) }))
                    }
                  >
                    A−
                  </button>
                  <span className="setting__value">{style.fontSize}px</span>
                  <button
                    className="btn btn--small"
                    onClick={() =>
                      setStyle((s) => ({ ...s, fontSize: Math.min(32, s.fontSize + 1) }))
                    }
                  >
                    A+
                  </button>
                </div>
              </div>

              <div className="setting">
                <span className="setting__label">行距</span>
                <div className="setting__control">
                  <button
                    className="btn btn--small"
                    onClick={() =>
                      setStyle((s) => ({
                        ...s,
                        lineHeight: Math.max(1.2, Math.round((s.lineHeight - 0.1) * 10) / 10)
                      }))
                    }
                  >
                    −
                  </button>
                  <span className="setting__value">{style.lineHeight.toFixed(1)}</span>
                  <button
                    className="btn btn--small"
                    onClick={() =>
                      setStyle((s) => ({
                        ...s,
                        lineHeight: Math.min(2.4, Math.round((s.lineHeight + 0.1) * 10) / 10)
                      }))
                    }
                  >
                    +
                  </button>
                </div>
              </div>

              <div className="setting">
                <span className="setting__label">主题</span>
                <div className="setting__control setting__control--wrap">
                  {THEMES.map((theme) => (
                    <button
                      key={theme.key}
                      className={`btn btn--small${style.theme === theme.key ? ' is-active' : ''}`}
                      onClick={() => setStyle((s) => ({ ...s, theme: theme.key }))}
                    >
                      {theme.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="setting">
                <span className="setting__label">翻页方式</span>
                <div className="setting__control">
                  <button
                    className={`btn btn--small${style.flow === 'paginated' ? ' is-active' : ''}`}
                    onClick={() => setStyle((s) => ({ ...s, flow: 'paginated' }))}
                  >
                    翻页
                  </button>
                  <button
                    className={`btn btn--small${style.flow === 'scrolled' ? ' is-active' : ''}`}
                    onClick={() => setStyle((s) => ({ ...s, flow: 'scrolled' }))}
                  >
                    滚动
                  </button>
                </div>
              </div>

              <div className="setting">
                <span className="setting__label">两端对齐</span>
                <div className="setting__control">
                  <button
                    className={`btn btn--small${style.justify ? ' is-active' : ''}`}
                    onClick={() => setStyle((s) => ({ ...s, justify: !s.justify }))}
                  >
                    {style.justify ? '开' : '关'}
                  </button>
                </div>
              </div>
            </div>
          </aside>
        )}

        {aiTarget && (
          <AiPanel
            bookId={bookId}
            cfi={aiTarget.cfi}
            text={aiTarget.text}
            contextBefore={aiTarget.before}
            contextAfter={aiTarget.after}
            bookTitle={title}
            onClose={closeAi}
            onOpenSettings={() => setShowAiSettings(true)}
          />
        )}
      </div>

      {showAiSettings && <SettingsDialog onClose={() => setShowAiSettings(false)} />}

      <footer className="reader__foot">
        <button className="btn btn--ghost btn--small" onClick={() => step(-1)}>
          ←
        </button>
        <input
          className="reader__slider"
          type="range"
          min={0}
          max={1}
          step={0.001}
          value={fraction}
          onChange={(e) => jumpTo(Number(e.target.value))}
          aria-label="阅读进度"
        />
        <span className="reader__percent">{percent}%</span>
        <button className="btn btn--ghost btn--small" onClick={() => step(1)}>
          →
        </button>
      </footer>
    </div>
  )
}
