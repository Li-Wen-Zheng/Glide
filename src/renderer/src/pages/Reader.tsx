import { useCallback, useEffect, useRef, useState } from 'react'
import { DEFAULT_INTERACTION, DEFAULT_READER_STYLE } from '@core/types'
import type { InteractionSettings, ReaderStyle, ReaderTheme, SelectionUnit } from '@core/types'
import { buildReaderCss } from '@core/epub/style'
import { createFoliateView, guardRendererAgainstEarlyRender, textOf, toArrayBuffer, tocLabel } from '../lib/foliate'
import type { FoliateViewElement, RelocateDetail, TocItem } from '../lib/foliate'
import {
  HOVER_BLOCK_HIGHLIGHT,
  HOVER_WORD_HIGHLIGHT,
  clearAllHighlights,
  offsetAtPoint,
  rangeFromOffsets,
  setNamedHighlight,
  wordAtOffset
} from '../lib/selection'
import { findSentenceAt, normalizeWhitespace } from '@core/text/sentence'
import AiPanel from '../components/AiPanel'
import DictPanel from '../components/DictPanel'
import SelectionMenu from '../components/SelectionMenu'
import SettingsDialog from '../components/SettingsDialog'
import '../styles/reader.css'
import '../styles/ai.css'
import '../styles/dict.css'
import '../styles/menu.css'

interface ReaderProps {
  bookId: string
  /** 从生词本"去原文"进来时指定位置，优先于保存的进度 */
  initialCfi?: string
  onBack: () => void
}

/** 送给 AI 面板的内容 */
interface AiTarget {
  text: string
  word?: string
  mode: 'word' | 'passage'
  cfi: string | null
  before: string
  after: string
}

/** 划词菜单：锚点坐标 + 这次到底选了什么 */
interface MenuState {
  x: number
  y: number
  unit: SelectionUnit
  /** 送去查词/复制/AI 的文本 */
  text: string
  word: string | null
  /** word 模式下 AI 需要看到的整句 */
  sentence: string
  cfi: string | null
  before: string
  after: string
}

/** 一次划词解析的结果，同时带着用于高亮的 Range */
interface ResolvedSelection {
  unit: SelectionUnit
  text: string
  word: string | null
  sentence: string
  range: Range
  block: HTMLElement
}

/** 块级元素的边界：整段选择与取词都以它为界 */
const BLOCK_SELECTOR = 'p, li, blockquote, dd, figcaption, h1, h2, h3, h4, h5, h6'

/** 词典词条是 HTML，这里取纯文本用于生词本释义 */
function htmlToText(html: string): string {
  try {
    const doc = new DOMParser().parseFromString(html, 'text/html')
    return (doc.body.textContent ?? '').replace(/\s+/g, ' ').trim()
  } catch {
    return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
  }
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

  // ---- 划词交互：悬停高亮、修饰键、菜单 ----
  const [interaction, setInteraction] = useState<InteractionSettings>(DEFAULT_INTERACTION)
  const [menu, setMenu] = useState<MenuState | null>(null)
  const [dictTarget, setDictTarget] = useState<string | null>(null)
  const interactionRef = useRef(interaction)

  useEffect(() => {
    window.api.settings
      .getInteraction()
      .then(setInteraction)
      .catch(() => setInteraction(DEFAULT_INTERACTION))
  }, [])

  /** 设置关掉后重读一次：修饰键可能刚被改过 */
  const refreshInteraction = useCallback(() => {
    window.api.settings
      .getInteraction()
      .then(setInteraction)
      .catch(() => setInteraction(DEFAULT_INTERACTION))
  }, [])

  useEffect(() => {
    interactionRef.current = interaction
  }, [interaction])

  const closeMenu = useCallback(() => setMenu(null), [])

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
          // 换页/换章后旧的文档已销毁，菜单与高亮都要清掉
          setMenu(null)
          if (highlightViewRef.current) clearAllHighlights(highlightViewRef.current)
          highlightViewRef.current = null
        })

        // ---- 划词：解析 → 高亮 → 菜单 ----

        /** 当前是否要求"整段"模式（修饰键可在设置里改，默认 Shift） */
        const isParagraphMode = (event: MouseEvent): boolean => {
          const modifier = interactionRef.current.paragraphModifier
          if (modifier === 'Shift') return event.shiftKey
          if (modifier === 'Alt') return event.altKey
          return event.ctrlKey
        }

        const resolveAt = (
          doc: Document,
          event: MouseEvent
        ): ResolvedSelection | null => {
          const block = (event.target as Element | null)?.closest(BLOCK_SELECTOR) as HTMLElement | null
          if (!block) return null
          const raw = block.textContent ?? ''
          if (!raw.trim()) return null

          if (isParagraphMode(event)) {
            const range = doc.createRange()
            range.selectNodeContents(block)
            const text = normalizeWhitespace(raw)
            if (!text) return null
            return { unit: 'paragraph', text, word: null, sentence: text, range, block }
          }

          const offset = offsetAtPoint(doc, block, event.clientX, event.clientY)
          const word = wordAtOffset(raw, offset)
          if (word) {
            const range = rangeFromOffsets(doc, block, word.start, word.end)
            if (range) {
              const sentenceSpan = findSentenceAt(raw, offset)
              return {
                unit: 'word',
                text: word.text,
                word: word.text,
                sentence: normalizeWhitespace(raw.slice(sentenceSpan.start, sentenceSpan.end)),
                range,
                block
              }
            }
          }

          // 中文没有分词器：退化成"光标所在的这一句"
          const span = findSentenceAt(raw, offset)
          const range = rangeFromOffsets(doc, block, span.start, span.end)
          const text = normalizeWhitespace(raw.slice(span.start, span.end))
          if (!range || !text) return null
          return { unit: 'sentence', text, word: null, sentence: text, range, block }
        }

        const showHover = (doc: Document, event: MouseEvent): void => {
          const win = doc.defaultView
          if (!win) return
          const resolved = resolveAt(doc, event)
          if (!resolved) {
            if (highlightViewRef.current) {
              setNamedHighlight(highlightViewRef.current, HOVER_WORD_HIGHLIGHT, null)
              setNamedHighlight(highlightViewRef.current, HOVER_BLOCK_HIGHLIGHT, null)
            }
            return
          }
          const isBlock = resolved.unit === 'paragraph'
          setNamedHighlight(win, isBlock ? HOVER_BLOCK_HIGHLIGHT : HOVER_WORD_HIGHLIGHT, resolved.range)
          setNamedHighlight(win, isBlock ? HOVER_WORD_HIGHLIGHT : HOVER_BLOCK_HIGHLIGHT, null)
          highlightViewRef.current = win
        }

        const openMenuFor = (doc: Document, index: number, event: MouseEvent): void => {
          const resolved = resolveAt(doc, event)
          if (!resolved) {
            setMenu(null)
            return
          }

          // 打开菜单时清掉悬停高亮：否则"整段"的底色会残留在菜单旁边，
          // 看起来像选错了范围
          if (highlightViewRef.current) clearAllHighlights(highlightViewRef.current)
          highlightViewRef.current = null

          // 菜单渲染在主窗口里，坐标要从 iframe 坐标系换算成窗口坐标系
          const frame = doc.defaultView?.frameElement as HTMLElement | null
          const frameRect = frame?.getBoundingClientRect()
          const x = (frameRect?.left ?? 0) + event.clientX
          const y = (frameRect?.top ?? 0) + event.clientY

          let cfi: string | null = null
          try {
            const range = doc.createRange()
            range.selectNodeContents(resolved.block)
            cfi = viewRef.current?.getCFI(index, range) ?? null
          } catch {
            cfi = null
          }

          const before = (resolved.block.previousElementSibling?.textContent ?? '')
            .trim()
            .replace(/\s+/g, ' ')
            .slice(-160)
          const after = (resolved.block.nextElementSibling?.textContent ?? '')
            .trim()
            .replace(/\s+/g, ' ')
            .slice(0, 160)

          setMenu({
            x,
            y,
            unit: resolved.unit,
            text: resolved.text.slice(0, 3000),
            word: resolved.word,
            sentence: resolved.sentence.slice(0, 3000),
            cfi,
            before,
            after
          })
          setShowToc(false)
          setShowSettings(false)
        }

        view.addEventListener('load', (event: Event) => {
          const detail = (event as CustomEvent<{ doc?: Document; index?: number }>).detail
          const doc = detail?.doc
          if (!doc) return
          const index = detail?.index ?? 0
          doc.addEventListener('keydown', onKeydown)

          // 悬停：用 rAF 节流，避免每个 mousemove 都重设一次高亮
          let pending: MouseEvent | null = null
          let frame = 0
          doc.addEventListener('mousemove', (e) => {
            pending = e as MouseEvent
            if (frame) return
            frame = requestAnimationFrame(() => {
              frame = 0
              if (pending) showHover(doc, pending)
              pending = null
            })
          })
          doc.addEventListener('mouseleave', () => {
            if (highlightViewRef.current) {
              setNamedHighlight(highlightViewRef.current, HOVER_WORD_HIGHLIGHT, null)
              setNamedHighlight(highlightViewRef.current, HOVER_BLOCK_HIGHLIGHT, null)
              highlightViewRef.current = null
            }
          })

          // 点击：拖动超过 4px 视为原生选词，不弹菜单
          let downAt: { x: number; y: number } | null = null
          doc.addEventListener('mousedown', (e) => {
            const mouse = e as MouseEvent
            downAt = { x: mouse.clientX, y: mouse.clientY }
          })
          doc.addEventListener('click', (e) => {
            const mouse = e as MouseEvent
            if (mouse.button !== 0) return
            if (downAt && Math.hypot(mouse.clientX - downAt.x, mouse.clientY - downAt.y) > 4) return
            const target = mouse.target as Element | null
            // 书内链接照常跳转，不抢它的点击
            if (target?.closest('a[href]')) return
            if (!target?.closest(BLOCK_SELECTOR)) return
            mouse.preventDefault()
            mouse.stopPropagation()
            openMenuFor(doc, index, mouse)
          })

          doc.addEventListener('contextmenu', (e) => {
            const mouse = e as MouseEvent
            if (!(mouse.target as Element | null)?.closest(BLOCK_SELECTOR)) return
            mouse.preventDefault()
            mouse.stopPropagation()
            openMenuFor(doc, index, mouse)
          })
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
  }, [bookId, initialCfi, onKeydown])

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
      clearAllHighlights(highlightViewRef.current)
      highlightViewRef.current = null
    }
  }

  // ---- 划词菜单的动作 ----

  const openDict = useCallback((word: string) => {
    setDictTarget(word)
    setAiTarget(null)
    setMenu(null)
  }, [])

  const sendToAi = useCallback(() => {
    if (!menu) return
    const isWord = menu.unit === 'word' && Boolean(menu.word)
    setAiTarget({
      text: isWord ? menu.sentence : menu.text,
      word: isWord ? (menu.word ?? undefined) : undefined,
      mode: isWord ? 'word' : 'passage',
      cfi: menu.cfi,
      before: menu.before,
      after: menu.after
    })
    setDictTarget(null)
    setMenu(null)
  }, [menu])

  const collectFromMenu = useCallback(async () => {
    if (!menu) return
    let definition: string | null = null
    if (menu.word) {
      try {
        const result = await window.api.dict.lookup(menu.word)
        const html = result.entries[0]?.html
        if (html) definition = htmlToText(html).slice(0, 300)
      } catch {
        definition = null
      }
    }
    try {
      await window.api.vocab.add({
        term: menu.word ?? menu.text,
        definition,
        sentence: menu.sentence,
        bookId,
        bookTitle: title,
        cfi: menu.cfi,
        source: 'manual'
      })
    } finally {
      setMenu(null)
    }
  }, [menu, bookId, title])

  const copyFromMenu = useCallback(async () => {
    if (!menu) return
    try {
      await navigator.clipboard.writeText(menu.text)
    } catch {
      // 剪贴板被拒时不打扰用户
    }
    setMenu(null)
  }, [menu])

  const speakFromMenu = useCallback(async () => {
    if (!menu) return
    const text = menu.word ?? menu.text
    setMenu(null)

    // 优先用词典自带的真人发音，取不到再退回系统 TTS
    if (menu.word) {
      try {
        const result = await window.api.dict.lookup(menu.word)
        const sound = result.entries[0]?.html.match(/data-sound="([^"]+)"/)?.[1]
        if (sound) {
          const dataUrl = await window.api.dict.audio(sound)
          if (dataUrl) {
            await new Audio(dataUrl).play()
            return
          }
        }
      } catch {
        // 落回系统 TTS
      }
    }

    const utterance = new SpeechSynthesisUtterance(text)
    utterance.lang = 'en-US'
    window.speechSynthesis.speak(utterance)
  }, [menu])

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
        <span className="reader__hint">
          悬停选词 · 按住{' '}
          {interaction.paragraphModifier === 'Control' ? 'Ctrl' : interaction.paragraphModifier} 选整段 ·
          点击出菜单
        </span>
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
          <button className="btn btn--ghost" onClick={() => setShowAiSettings(true)}>
            设置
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
            word={aiTarget.word}
            mode={aiTarget.mode}
            contextBefore={aiTarget.before}
            contextAfter={aiTarget.after}
            bookTitle={title}
            onClose={closeAi}
            onOpenSettings={() => setShowAiSettings(true)}
          />
        )}

        {dictTarget && (
          <DictPanel
            word={dictTarget}
            onClose={() => setDictTarget(null)}
            onOpenSettings={() => setShowAiSettings(true)}
            onPickWord={(next) => setDictTarget(next)}
          />
        )}

        {menu && (
          <SelectionMenu
            x={menu.x}
            y={menu.y}
            unit={menu.unit}
            text={menu.text}
            canLookup={Boolean(menu.word)}
            onClose={closeMenu}
            onLookup={() => {
              if (menu.word) openDict(menu.word)
            }}
            onAskAi={sendToAi}
            onCollect={() => void collectFromMenu()}
            onCopy={() => void copyFromMenu()}
            onSpeak={() => void speakFromMenu()}
          />
        )}
      </div>

      {showAiSettings && (
        <SettingsDialog
          onClose={() => {
            setShowAiSettings(false)
            refreshInteraction()
          }}
        />
      )}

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
