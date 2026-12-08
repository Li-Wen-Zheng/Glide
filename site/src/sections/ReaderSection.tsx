import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
} from 'react'
import {
  ArrowLeft,
  Bookmark,
  Check,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Highlighter,
  Keyboard,
  ListTree,
  MousePointer2,
  Search,
  Type,
  Volume2,
  X,
} from 'lucide-react'
import { Prose } from '../components/Prose'
import { SectionHead } from '../components/SectionHead'
import {
  ALL_PARAGRAPH_IDS,
  BOOK,
  PARAGRAPHS,
  SPREADS,
  resolveEntry,
  type DictEntry,
} from '../data/chapter'
import { demoStore } from '../lib/demo-store'
import { scrollTo } from '../lib/scroll'
import { speakWord } from '../lib/speech'
import { useMediaQuery } from '../lib/useMediaQuery'
import { useReducedMotion } from '../lib/useReducedMotion'
import './reader.css'

type ReaderTheme = 'light' | 'sepia' | 'dark'
type LayoutMode = 'single' | 'double'
type TurnStyle = 'curl' | 'slide' | 'instant'
type PanelId = 'toc' | 'search' | 'notes' | 'type' | null

const TOTAL_PAGES = SPREADS.length * 2

const PAGE_OF: Record<string, number> = {}
SPREADS.forEach((spread, index) => {
  spread.left.forEach((id) => {
    PAGE_OF[id] = index * 2
  })
  spread.right.forEach((id) => {
    PAGE_OF[id] = index * 2 + 1
  })
})

const TOC = [
  { no: 'I', title: 'I hope Mr. Bingley will like it.' },
  { no: 'II', title: 'He rode a black horse.' },
  { no: 'III', title: 'A note for Miss Bennet.' },
  { no: 'IV', title: 'Mrs. Bennet and her two youngest girls.' },
  { no: 'V', title: 'Piling up the fire.' },
  { no: 'VI', title: 'The ladies of Longbourn.' },
  { no: 'VII', title: 'A note for Miss Bennet.' },
  { no: 'VIII', title: 'Covering a screen.' },
  { no: 'IX', title: 'A walk to Meryton.' },
  { no: 'X', title: 'The assembly rooms.' },
  { no: 'XI', title: 'A letter from Netherfield.' },
  { no: 'XII', title: 'The carriage.' },
]

const THEMES: Array<{ id: ReaderTheme; label: string; dot: string }> = [
  { id: 'light', label: '白纸', dot: '#fbf7ef' },
  { id: 'sepia', label: '米黄', dot: '#f8eedb' },
  { id: 'dark', label: '夜间', dot: '#1b1e24' },
]

const TURN_STYLES: Array<{ id: TurnStyle; label: string }> = [
  { id: 'curl', label: '仿真' },
  { id: 'slide', label: '平滑' },
  { id: 'instant', label: '直接' },
]

type Flip = {
  pageIndex: number
  mode: LayoutMode
  dir: 1 | -1
  style: TurnStyle
  key: number
}

type Peek = { entry: DictEntry; x: number; y: number }

type SearchHit = { id: string; page: number; text: string; index: number; query: string }

export function ReaderSection() {
  const [page, setPage] = useState(0)
  const [theme, setTheme] = useState<ReaderTheme>('sepia')
  const [layout, setLayout] = useState<LayoutMode>('double')
  const [turnStyle, setTurnStyle] = useState<TurnStyle>('curl')
  const [font, setFont] = useState<'serif' | 'sans'>('serif')
  const [size, setSize] = useState(16.5)
  const [leading, setLeading] = useState(1.72)
  const [panel, setPanel] = useState<PanelId>(null)
  const [flip, setFlip] = useState<Flip | null>(null)
  const [bookmark, setBookmark] = useState(false)
  const [peek, setPeek] = useState<Peek | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [highlight, setHighlight] = useState<string | null>(null)

  const stageRef = useRef<HTMLDivElement>(null)
  const frameRef = useRef<HTMLDivElement>(null)
  const flipLock = useRef(false)
  const noticeTimer = useRef<number | null>(null)
  const highlightTimer = useRef<number | null>(null)

  const reduced = useReducedMotion()
  const narrow = useMediaQuery('(max-width: 860px)')
  const mode: LayoutMode = narrow ? 'single' : layout

  useEffect(
    () => () => {
      if (noticeTimer.current) window.clearTimeout(noticeTimer.current)
      if (highlightTimer.current) window.clearTimeout(highlightTimer.current)
    },
    [],
  )

  const currentLabel =
    mode === 'double'
      ? `第 ${page + 1}–${page + 2} 页`
      : `第 ${page + 1} 页`
  const maxPage = mode === 'double' ? TOTAL_PAGES - 2 : TOTAL_PAGES - 1
  const progress = Math.min(1, (page + (mode === 'double' ? 2 : 1)) / TOTAL_PAGES)

  const toast = (message: string) => {
    if (noticeTimer.current) window.clearTimeout(noticeTimer.current)
    setNotice(message)
    noticeTimer.current = window.setTimeout(() => setNotice(null), 2200)
  }

  const flash = (word: string) => {
    if (highlightTimer.current) window.clearTimeout(highlightTimer.current)
    setHighlight(word.toLowerCase())
    highlightTimer.current = window.setTimeout(() => setHighlight(null), 2400)
  }

  const turn = (dir: 1 | -1) => {
    if (flipLock.current) return
    const step = mode === 'double' ? 2 : 1
    const maxPage = mode === 'double' ? TOTAL_PAGES - 2 : TOTAL_PAGES - 1
    const next = Math.min(maxPage, Math.max(0, page + dir * step))
    if (next === page) return
    setPeek(null)
    if (turnStyle === 'instant' || reduced) {
      setPage(next)
      return
    }
    setFlip({ pageIndex: page, mode, dir, style: turnStyle, key: Date.now() })
    setPage(next)
    flipLock.current = true
    window.setTimeout(() => {
      setFlip(null)
      flipLock.current = false
    }, 820)
  }

  const changeLayout = (next: LayoutMode) => {
    if (narrow) return
    setLayout(next)
    if (next === 'double') setPage((current) => (current % 2 === 0 ? current : current - 1))
  }

  const onWordClick = (raw: string, event: ReactMouseEvent<HTMLElement>) => {
    const entry = resolveEntry(raw)
    if (!entry || !stageRef.current) return
    const rect = stageRef.current.getBoundingClientRect()
    const width = 232
    const x = Math.min(Math.max(10, event.clientX - rect.left - width / 2), rect.width - width - 10)
    const y = Math.min(Math.max(10, event.clientY - rect.top + 18), rect.height - 150)
    setPeek({ entry, x, y })
  }

  const onKeyDown = (event: React.KeyboardEvent) => {
    const target = event.target as HTMLElement
    if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA') return
    if (event.key === 'ArrowRight') {
      event.preventDefault()
      turn(1)
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault()
      turn(-1)
    } else if (event.key === 'm' || event.key === 'M') {
      event.preventDefault()
      setBookmark((value) => !value)
      toast(bookmark ? '已取消书签' : '已加书签 · 按 M 可取消')
    } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
      event.preventDefault()
      setPanel('search')
    } else if (event.key === 'Escape') {
      setPanel(null)
      setPeek(null)
    }
  }

  const results = useMemo<SearchHit[]>(() => {
    const q = query.trim().toLowerCase()
    if (q.length < 2) return []
    const hits: SearchHit[] = []
    for (const id of ALL_PARAGRAPH_IDS) {
      const text = PARAGRAPHS[id]
      const index = text.toLowerCase().indexOf(q)
      if (index < 0) continue
      hits.push({ id, page: PAGE_OF[id] ?? 0, text, index, query: q })
    }
    return hits.slice(0, 6)
  }, [query])

  const jumpTo = (targetPage: number, message: string) => {
    setPage(mode === 'double' ? targetPage - (targetPage % 2) : targetPage)
    setPanel(null)
    toast(message)
  }

  return (
    <section className="section reader" id="reader">
      <div className="page">
        <SectionHead
          no="02"
          label="阅读 · Reader"
          title={
            <>
              这不是一张网页，
              <br />
              是一本书。
            </>
          }
          lede="单页或双页，仿真、平滑、直接三种翻页；字号、行距、字体、纸色都能调。下面这张书页是真的，去翻翻看。"
          aside={
            <div className="reader__live">
              <span className="status-dot" />
              真实文本 · 可直接翻页
            </div>
          }
        />

        <div className="reader__stage" data-reveal="scale">
          <div
            className="rd-frame"
            ref={frameRef}
            tabIndex={0}
            role="region"
            aria-label="阅读器演示：方向键翻页，M 加书签"
            onKeyDown={onKeyDown}
            onClick={(event) => {
              const target = event.target as HTMLElement
              if (!target.closest('.prose__w') && !target.closest('.rd-peek')) setPeek(null)
            }}
          >
            <div className="rd-chrome">
              <button
                type="button"
                className="rd-back"
                onClick={() => scrollTo('#library', -16)}
                title="回到书库"
              >
                <ArrowLeft size={14} strokeWidth={1.7} />
                书库
              </button>

              <div className="rd-title">
                <b>{BOOK.title}</b>
                <span>
                  第 7 章 · {BOOK.chapterNo}
                </span>
              </div>

              <div className="rd-tools">
                <button
                  type="button"
                  className={panel === 'search' ? 'is-active' : ''}
                  onClick={() => setPanel(panel === 'search' ? null : 'search')}
                >
                  <Search size={13} strokeWidth={1.8} />
                  <span>搜索</span>
                </button>
                <button
                  type="button"
                  className={panel === 'notes' ? 'is-active' : ''}
                  onClick={() => setPanel(panel === 'notes' ? null : 'notes')}
                >
                  <Highlighter size={13} strokeWidth={1.8} />
                  <span>高亮</span>
                  <b className="rd-badge">3</b>
                </button>
                <button
                  type="button"
                  className={panel === 'toc' ? 'is-active' : ''}
                  onClick={() => setPanel(panel === 'toc' ? null : 'toc')}
                >
                  <ListTree size={13} strokeWidth={1.8} />
                  <span>目录</span>
                </button>
                <button
                  type="button"
                  className={panel === 'type' ? 'is-active' : ''}
                  onClick={() => setPanel(panel === 'type' ? null : 'type')}
                >
                  <Type size={13} strokeWidth={1.8} />
                  <span>排版</span>
                </button>
              </div>
            </div>

            <div className="rd-stage" ref={stageRef}>
              <BookPages
                pageIndex={page}
                mode={mode}
                theme={theme}
                font={font}
                size={size}
                leading={leading}
                highlight={highlight}
                onWordClick={onWordClick}
              />

              {flip && (
                <div
                  key={flip.key}
                  className={`rd-flip rd-flip--${flip.style} ${flip.dir > 0 ? 'is-next' : 'is-prev'}`}
                  aria-hidden
                >
                  <BookPages
                    pageIndex={flip.pageIndex}
                    mode={flip.mode}
                    theme={theme}
                    font={font}
                    size={size}
                    leading={leading}
                    interactive={false}
                  />
                </div>
              )}

              {bookmark && <span className="rd-ribbon" aria-hidden />}

              {peek && (
                <div
                  className="rd-peek"
                  style={{ left: peek.x, top: peek.y }}
                  onClick={(event) => event.stopPropagation()}
                >
                  <div className="rd-peek__head">
                    <b>{peek.entry.lemma}</b>
                    <button
                      type="button"
                      aria-label={`试听 ${peek.entry.lemma}`}
                      onClick={() => speakWord(peek.entry.lemma)}
                    >
                      <Volume2 size={13} strokeWidth={1.8} />
                    </button>
                  </div>
                  <div className="rd-peek__phon">
                    {peek.entry.phonetic}
                    <span>{peek.entry.senses[0].pos}</span>
                    {peek.entry.senses[0].cn}
                  </div>
                  <button
                    type="button"
                    className="rd-peek__go"
                    onClick={() => {
                      demoStore.highlightWord(peek.entry.lemma)
                      scrollTo('#lookup', -16)
                    }}
                  >
                    去划词章节看完整词条
                    <ChevronRight size={12} strokeWidth={2} />
                  </button>
                </div>
              )}

              {panel === 'toc' && (
                <div className="rd-panel rd-panel--toc" onClick={(event) => event.stopPropagation()}>
                  <header className="rd-panel__head">
                    <span>目录</span>
                    <button type="button" onClick={() => setPanel(null)} aria-label="关闭目录">
                      <X size={13} strokeWidth={1.8} />
                    </button>
                  </header>
                  <ol className="rd-toc">
                    {TOC.map((item) => (
                      <li key={item.no}>
                        <button
                          type="button"
                          className={item.no === 'VII' ? 'is-active' : ''}
                          onClick={() =>
                            toast(item.no === 'VII' ? '你正在第七章' : '演示只节选了第七章')
                          }
                        >
                          <span>{item.no}</span>
                          {item.title}
                        </button>
                      </li>
                    ))}
                  </ol>
                  <p className="rd-panel__foot">书签挂在目录树里，点 M 可以随手加一个。</p>
                </div>
              )}

              {panel === 'search' && (
                <div className="rd-panel rd-panel--search" onClick={(event) => event.stopPropagation()}>
                  <header className="rd-panel__head">
                    <span>搜索本书</span>
                    <button type="button" onClick={() => setPanel(null)} aria-label="关闭搜索">
                      <X size={13} strokeWidth={1.8} />
                    </button>
                  </header>
                  <div className="rd-search">
                    <Search size={13} strokeWidth={1.8} />
                    <input
                      autoFocus
                      value={query}
                      onChange={(event) => setQuery(event.target.value)}
                      placeholder="试试 matrimony、officers、note…"
                      aria-label="搜索书内文本"
                      onKeyDown={(event) => event.stopPropagation()}
                    />
                    {query && (
                      <button
                        type="button"
                        aria-label="清空搜索"
                        onClick={() => setQuery('')}
                      >
                        <X size={12} strokeWidth={1.8} />
                      </button>
                    )}
                  </div>
                  {query.trim().length < 2 ? (
                    <p className="rd-panel__empty">输入至少两个字母，全文索引在本地。</p>
                  ) : results.length === 0 ? (
                    <p className="rd-panel__empty">这一节里没有找到「{query}」。</p>
                  ) : (
                    <ul className="rd-results">
                      {results.map((hit) => (
                        <li key={hit.id}>
                          <button
                            type="button"
                            onClick={() => {
                              jumpTo(hit.page, `已定位到第 7 章 · 第 ${hit.page + 1} 页`)
                              const lemma = resolveEntry(hit.query)?.lemma
                              if (lemma) flash(lemma)
                            }}
                          >
                            <span className="rd-results__no">第 7 章</span>
                            <span className="rd-results__text">
                              {hit.text.slice(Math.max(0, hit.index - 30), hit.index)}
                              <mark>{hit.text.slice(hit.index, hit.index + hit.query.length)}</mark>
                              {hit.text.slice(hit.index + hit.query.length, hit.index + hit.query.length + 42)}…
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                  <p className="rd-panel__foot">MiniSearch 索引 · 段落粒度 · 点结果直接落页</p>
                </div>
              )}

              {panel === 'notes' && (
                <div className="rd-panel rd-panel--notes" onClick={(event) => event.stopPropagation()}>
                  <header className="rd-panel__head">
                    <span>高亮 3</span>
                    <button type="button" onClick={() => setPanel(null)} aria-label="关闭高亮">
                      <X size={13} strokeWidth={1.8} />
                    </button>
                  </header>
                  <ul className="rd-notes">
                    <li>
                      <span className="rd-notes__dot" style={{ background: 'var(--gold)' }} />
                      <p>“A lady’s imagination is very rapid…”</p>
                      <span>第 3 页 · 12:32 · 这句是本节题眼</span>
                    </li>
                    <li>
                      <span className="rd-notes__dot" style={{ background: 'var(--jade)' }} />
                      <p>“a most convenient distance for the young ladies”</p>
                      <span>第 4 页 · 12:43 · convenient 的语气很妙</span>
                    </li>
                    <li>
                      <span className="rd-notes__dot" style={{ background: 'var(--accent)' }} />
                      <p>“without thinking highly either of men or of matrimony”</p>
                      <span>第 7 章 · 昨天 · 和 7 章的 matrimony 对照</span>
                    </li>
                  </ul>
                  <p className="rd-panel__foot">高亮带前后文校验，改字号后仍然找得回原位。</p>
                </div>
              )}

              {panel === 'type' && (
                <div className="rd-panel rd-panel--type" onClick={(event) => event.stopPropagation()}>
                  <header className="rd-panel__head">
                    <span>排版</span>
                    <button type="button" onClick={() => setPanel(null)} aria-label="关闭排版">
                      <X size={13} strokeWidth={1.8} />
                    </button>
                  </header>

                  <div className="rd-field">
                    <label htmlFor="rd-size">字号</label>
                    <input
                      id="rd-size"
                      type="range"
                      min={14}
                      max={23}
                      step={0.5}
                      value={size}
                      onChange={(event) => setSize(Number(event.target.value))}
                    />
                    <b>{size.toFixed(1)}px</b>
                  </div>
                  <div className="rd-field">
                    <label htmlFor="rd-leading">行距</label>
                    <input
                      id="rd-leading"
                      type="range"
                      min={1.45}
                      max={2.05}
                      step={0.01}
                      value={leading}
                      onChange={(event) => setLeading(Number(event.target.value))}
                    />
                    <b>{leading.toFixed(2)}</b>
                  </div>

                  <div className="rd-field rd-field--stack">
                    <span>英文字体</span>
                    <div className="rd-seg">
                      <button
                        type="button"
                        className={font === 'serif' ? 'is-active' : ''}
                        onClick={() => setFont('serif')}
                      >
                        Literata
                      </button>
                      <button
                        type="button"
                        className={font === 'sans' ? 'is-active' : ''}
                        onClick={() => setFont('sans')}
                      >
                        Inter
                      </button>
                    </div>
                  </div>

                  <div className="rd-field rd-field--stack">
                    <span>纸色</span>
                    <div className="rd-dots">
                      {THEMES.map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          className={theme === item.id ? 'is-active' : ''}
                          onClick={() => setTheme(item.id)}
                          aria-pressed={theme === item.id}
                        >
                          <i style={{ background: item.dot }} />
                          {item.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="rd-field rd-field--stack">
                    <span>双页显示</span>
                    <div className="rd-seg">
                      <button
                        type="button"
                        className={mode === 'single' ? 'is-active' : ''}
                        onClick={() => changeLayout('single')}
                        disabled={narrow}
                      >
                        单页
                      </button>
                      <button
                        type="button"
                        className={mode === 'double' ? 'is-active' : ''}
                        onClick={() => changeLayout('double')}
                        disabled={narrow}
                      >
                        双页
                      </button>
                    </div>
                    {narrow && <p className="rd-field__hint">窄屏下自动单页，桌面端可双页摊开。</p>}
                  </div>

                  <div className="rd-field rd-field--stack">
                    <span>翻页动画</span>
                    <div className="rd-seg">
                      {TURN_STYLES.map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          className={turnStyle === item.id ? 'is-active' : ''}
                          onClick={() => setTurnStyle(item.id)}
                        >
                          {item.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {notice && (
                <div className="rd-toast" role="status">
                  <Check size={12} strokeWidth={2.2} />
                  {notice}
                </div>
              )}
            </div>

            <div className="rd-foot">
              <button
                type="button"
                className="rd-page-btn"
                onClick={() => turn(-1)}
                aria-label="上一页"
                disabled={page === 0}
              >
                <ChevronLeft size={15} strokeWidth={1.9} />
              </button>
              <div className="rd-progress">
                <span style={{ width: `${progress * 100}%` }} />
                <i style={{ left: `${progress * 100}%` }} />
              </div>
              <span className="rd-count">
                {currentLabel}
                <b>/ 共 6 页</b>
              </span>
              <span className="rd-percent num">
                {Math.round(progress * 100)}%
              </span>
              <button
                type="button"
                className="rd-page-btn"
                onClick={() => turn(1)}
                aria-label="下一页"
                disabled={page >= maxPage}
              >
                <ChevronRight size={15} strokeWidth={1.9} />
              </button>
            </div>
          </div>
        </div>

        <div className="reader__hints" data-reveal>
          <span>
            <MousePointer2 size={12} strokeWidth={1.8} />
            点一个词，看释义与发音
          </span>
          <span>
            <Keyboard size={12} strokeWidth={1.8} />
            ← → 翻页 · M 书签 · Ctrl+F 搜索
          </span>
          <span>
            <Bookmark size={12} strokeWidth={1.8} />
            书签挂在目录树里
          </span>
          <span>
            <Columns2 size={12} strokeWidth={1.8} />
            单页 / 双页自动适应
          </span>
        </div>

        <p className="reader__note" data-reveal>
          书页文字取自《傲慢与偏见》第七章公版原文。翻页、排版、搜索、书签都是真的；
          真实 App 里还有仿真卷页、双页中缝和每本书独立的排版记忆。
        </p>
      </div>
    </section>
  )
}

/* ------------------------------------------------------------------ */

type BookPagesProps = {
  pageIndex: number
  mode: LayoutMode
  theme: ReaderTheme
  font: 'serif' | 'sans'
  size: number
  leading: number
  interactive?: boolean
  highlight?: string | null
  onWordClick?: (word: string, event: ReactMouseEvent<HTMLElement>) => void
}

function BookPages({
  pageIndex,
  mode,
  theme,
  font,
  size,
  leading,
  interactive = true,
  highlight,
  onWordClick,
}: BookPagesProps) {
  const spreadIndex = Math.floor(pageIndex / 2)
  const spread = SPREADS[spreadIndex]
  const showLeft = mode === 'double' || pageIndex % 2 === 0
  const showRight = mode === 'double' || pageIndex % 2 === 1
  const head = Boolean(spread.rightHead) && spreadIndex === 0

  return (
    <div
      className={`rd-book rd-book--${mode} rd-theme-${theme}${font === 'sans' ? ' rd-font-sans' : ''}`}
      style={{ '--rd-size': `${size}px`, '--rd-leading': leading } as CSSProperties}
    >
      {showLeft && (
        <PageView
          ids={spread.left}
          side="left"
          no={spread.leftNo}
          interactive={interactive}
          highlight={highlight}
          onWordClick={onWordClick}
        />
      )}
      {showRight && (
        <PageView
          ids={spread.right}
          side="right"
          no={spread.rightNo}
          head={head}
          interactive={interactive}
          highlight={highlight}
          onWordClick={onWordClick}
        />
      )}
    </div>
  )
}

function PageView({
  ids,
  side,
  no,
  head = false,
  interactive,
  highlight,
  onWordClick,
}: {
  ids: string[]
  side: 'left' | 'right'
  no: string
  head?: boolean
  interactive?: boolean
  highlight?: string | null
  onWordClick?: (word: string, event: ReactMouseEvent<HTMLElement>) => void
}) {
  return (
    <div className={`rd-page rd-page--${side}${head ? ' has-head' : ''}`}>
      {head && (
        <header className="rd-page__head">
          <p className="rd-page__kicker">{BOOK.chapter}</p>
          <p className="rd-page__chapter">{BOOK.chapterNo}</p>
        </header>
      )}
      <div className="rd-page__body" data-lenis-prevent>
        {ids.map((id, index) => (
          <Prose
            key={id}
            text={PARAGRAPHS[id]}
            interactive={interactive}
            highlight={highlight}
            dropcap={head && index === 0}
            onWordClick={onWordClick}
            className={index === 0 ? 'is-first' : ''}
          />
        ))}
      </div>
      <span className="rd-page__no">{no}</span>
    </div>
  )
}
