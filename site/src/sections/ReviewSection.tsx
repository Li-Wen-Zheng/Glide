import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from 'react'
import {
  Check,
  ChevronLeft,
  Download,
  Layers,
  Search,
  Undo2,
  Volume2,
  X,
} from 'lucide-react'
import { SectionHead } from '../components/SectionHead'
import {
  REVIEW_CARDS,
  cardFromAdded,
  type ReviewCardData,
} from '../data/chapter'
import { demoStore, useDemoStore } from '../lib/demo-store'
import { downloadFile } from '../lib/download'
import { scrollTo } from '../lib/scroll'
import { speakWord } from '../lib/speech'
import './review.css'

type Grade = 'again' | 'know'
type Tab = 'word' | 'sentence'
type Filter = 'all' | 'today' | 'learning' | 'mastered'

const WEEK = [
  { day: '一', h: 44 },
  { day: '二', h: 68 },
  { day: '三', h: 36 },
  { day: '四', h: 82 },
  { day: '五', h: 58 },
  { day: '六', h: 94 },
  { day: '日', h: 62 },
]

const INTERVALS = ['3 天后再见', '5 天后再见', '8 天后再见']

export function ReviewSection() {
  const demo = useDemoStore()
  const [completed, setCompleted] = useState<string[]>([])
  const [tab, setTab] = useState<Tab>('word')
  const [phase, setPhase] = useState<'front' | 'back'>('front')
  const [grade, setGrade] = useState<Grade | null>(null)
  const [leaving, setLeaving] = useState<'left' | 'right' | null>(null)
  const [tilt, setTilt] = useState({ x: 0, y: 0 })
  const [toast, setToast] = useState<string | null>(null)
  const [catalog, setCatalog] = useState(false)
  const [catalogQuery, setCatalogQuery] = useState('')
  const [catalogFilter, setCatalogFilter] = useState<Filter>('all')

  const toastTimer = useRef<number | null>(null)
  const leaveTimer = useRef<number | null>(null)

  const deck = useMemo<ReviewCardData[]>(() => {
    const added = demo.added.map((item) => cardFromAdded(item.word))
    return [...added, ...REVIEW_CARDS.filter((card) => !added.some((item) => item.word === card.word))]
  }, [demo.added])

  const wordCards = deck.filter((card) => card.kind === 'word')
  const sentenceCards = deck.filter((card) => card.kind === 'sentence')
  const visibleDeck = tab === 'word' ? wordCards : sentenceCards
  const current = visibleDeck.find((card) => !completed.includes(card.id)) ?? null
  const visibleDone = visibleDeck.filter((card) => completed.includes(card.id)).length
  const visibleTotal = visibleDeck.length
  const globalDone = completed.length
  const globalTotal = deck.length

  useEffect(
    () => () => {
      if (toastTimer.current) window.clearTimeout(toastTimer.current)
      if (leaveTimer.current) window.clearTimeout(leaveTimer.current)
    },
    [],
  )

  useEffect(() => {
    if (!catalog) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setCatalog(false)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [catalog])

  const notify = (message: string) => {
    if (toastTimer.current) window.clearTimeout(toastTimer.current)
    setToast(message)
    toastTimer.current = window.setTimeout(() => setToast(null), 2300)
  }

  const choose = (value: Grade) => {
    if (phase === 'front') {
      setGrade(value)
      setPhase('back')
      return
    }
    if (value !== grade) {
      setGrade(value)
      notify('已改判，按新的评分记录')
    }
  }

  const next = () => {
    if (!current || !grade || leaving) return
    setLeaving(grade === 'again' ? 'left' : 'right')
    const card = current
    const selectedGrade = grade
    leaveTimer.current = window.setTimeout(() => {
      setCompleted((value) => (value.includes(card.id) ? value : [...value, card.id]))
      setPhase('front')
      setGrade(null)
      setLeaving(null)
      if (card.kind === 'sentence') {
        notify('已记录 · 句子卡按 D+1 推进')
      } else if (selectedGrade === 'again') {
        notify('已记录 · 10 分钟后再见')
      } else {
        notify(`已记录 · ${INTERVALS[globalDone % INTERVALS.length]}`)
      }
    }, 420)
  }

  const undo = () => {
    if (completed.length === 0) {
      notify('还没有可撤销的评分')
      return
    }
    const lastId = completed[completed.length - 1]
    const lastCard = deck.find((card) => card.id === lastId)
    setCompleted((value) => value.slice(0, -1))
    if (lastCard) setTab(lastCard.kind === 'word' ? 'word' : 'sentence')
    setPhase('front')
    setGrade(null)
    setLeaving(null)
    notify('已撤销，回到上一张')
  }

  const changeTab = (nextTab: Tab) => {
    setTab(nextTab)
    setPhase('front')
    setGrade(null)
    setLeaving(null)
  }

  const onKeyDown = (event: ReactKeyboardEvent) => {
    const target = event.target as HTMLElement
    if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA') return
    if (event.key === '1') {
      event.preventDefault()
      if (phase === 'front') choose('again')
      else next()
    } else if (event.key === '2' || event.key === ' ') {
      event.preventDefault()
      if (phase === 'front') choose('know')
      else next()
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault()
      undo()
    }
  }

  const goToSource = (card: ReviewCardData) => {
    const word = card.kind === 'word' ? card.word : 'matrimony'
    demoStore.highlightWord(word)
    scrollTo('#lookup', -16)
  }

  const exportCards = (format: 'csv' | 'tsv' | 'md') => {
    const rows = deck.map((card) => ({
      word: card.kind === 'sentence' ? card.sentence ?? card.word : card.word,
      kind: card.kind === 'word' ? '单词' : '句子',
      gloss: card.gloss,
      translation: card.translation,
      source: card.source,
    }))
    if (format === 'md') {
      const content = [
        '| 词条 | 类型 | 释义 | 译文 | 出处 |',
        '| --- | --- | --- | --- | --- |',
        ...rows.map(
          (row) =>
            `| ${row.word.replace(/\|/g, '\\|')} | ${row.kind} | ${row.gloss} | ${row.translation.replace(/\|/g, '\\|')} | ${row.source} |`,
        ),
      ].join('\n')
      downloadFile('glide-review-demo.md', content, 'text/markdown;charset=utf-8')
    } else {
      const divider = format === 'csv' ? ',' : '\t'
      const content = [
        ['词条', '类型', '释义', '译文', '出处'].join(divider),
        ...rows.map((row) =>
          [row.word, row.kind, row.gloss, row.translation, row.source]
            .map((cell) => `"${cell.replace(/"/g, '""')}"`)
            .join(divider),
        ),
      ].join('\n')
      downloadFile(
        `glide-review-demo.${format}`,
        content,
        format === 'csv' ? 'text/csv;charset=utf-8' : 'text/tab-separated-values;charset=utf-8',
      )
    }
    notify(`已导出 ${deck.length} 张卡片（${format.toUpperCase()}）`)
  }

  const catalogRows = useMemo(() => {
    const q = catalogQuery.trim().toLowerCase()
    return deck.filter((card) => {
      const text = `${card.word} ${card.gloss} ${card.translation}`.toLowerCase()
      if (q && !text.includes(q)) return false
      if (catalogFilter === 'learning') return card.tags?.includes('学习中')
      if (catalogFilter === 'mastered') return false
      return true
    })
  }, [deck, catalogQuery, catalogFilter])

  const otherTab: Tab = tab === 'word' ? 'sentence' : 'word'
  const otherRemaining = (otherTab === 'word' ? wordCards : sentenceCards).some(
    (card) => !completed.includes(card.id),
  )

  return (
    <section className="section review" id="review">
      <div className="page">
        <SectionHead
          no="06"
          label="复习 · Remember"
          title={
            <>
              在你忘记之前，
              <br />
              再遇见一次。
            </>
          }
          lede="查过的词、划过的句子自动进队列。FSRS 算好下一次出现的时间，你只负责认识或不认识。下面这副卡可以真的评。"
          aside={
            <div className="review__quick">
              <span className="status-dot" />
              单词卡 FSRS · 句子卡 D+1 / D+7 / D+30
            </div>
          }
        />

        <div className="review__grid">
          <div className="review__stage-col">
            {demo.added.length > 0 && (
              <div className="review__added">
                <span className="review__added-dot" />
                来自刚才的划词 · {demo.added.length} 张刚加入
                <span className="review__added-words">
                  {demo.added.slice(-3).map((item) => (
                    <b key={item.word}>{item.word}</b>
                  ))}
                </span>
              </div>
            )}

            <div
              className="review__stage"
              tabIndex={0}
              role="region"
              aria-label="复习卡片演示：1 不认识，2 或空格认识，← 撤销"
              onKeyDown={onKeyDown}
            >
              <div className="review__top">
                <div className="review__tabs" role="tablist" aria-label="复习队列">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={tab === 'word'}
                    className={tab === 'word' ? 'is-active' : ''}
                    onClick={() => changeTab('word')}
                  >
                    单词 / 词组 <b>{wordCards.length}</b>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={tab === 'sentence'}
                    className={tab === 'sentence' ? 'is-active' : ''}
                    onClick={() => changeTab('sentence')}
                  >
                    句子 <b>{sentenceCards.length}</b>
                  </button>
                </div>

                <div className="review__top-tools">
                  <span className="review__count num">
                    {current ? `${visibleDone + 1} / ${visibleTotal}` : `${visibleDone} / ${visibleTotal}`}
                  </span>
                  <button type="button" onClick={undo} disabled={completed.length === 0}>
                    <Undo2 size={12} strokeWidth={1.8} />
                    撤销
                  </button>
                  <button type="button" onClick={() => setCatalog(true)}>
                    <Layers size={12} strokeWidth={1.8} />
                    全部卡片
                  </button>
                </div>
              </div>

              <div className={`review__card-stage${leaving ? ` is-leaving-${leaving}` : ''}`}>
                {current ? (
                  <div
                    className="review__tilt"
                    style={{ '--rx': `${tilt.x}deg`, '--ry': `${tilt.y}deg` } as CSSProperties}
                    onMouseMove={(event: ReactMouseEvent<HTMLDivElement>) => {
                      const rect = event.currentTarget.getBoundingClientRect()
                      const dx = (event.clientX - rect.left) / rect.width - 0.5
                      const dy = (event.clientY - rect.top) / rect.height - 0.5
                      setTilt({ x: Number((-dy * 7).toFixed(2)), y: Number((dx * 9).toFixed(2)) })
                    }}
                    onMouseLeave={() => setTilt({ x: 0, y: 0 })}
                  >
                    <div className={`review__card${phase === 'back' ? ' is-back' : ''}`}>
                      <div className="review__card-inner">
                        <div className="review__face review__face--front">
                          <div className="review__meta">
                            <span className="review__badge">{current.label}</span>
                            {current.tags?.map((tag) => (
                              <span key={tag} className="review__badge review__badge--quiet">
                                {tag}
                              </span>
                            ))}
                            <span className="review__badge review__badge--score">
                              今日 {visibleDone} / {visibleTotal}
                            </span>
                          </div>

                          {current.kind === 'word' ? (
                            <p className="review__context">
                              {current.contextBefore}
                              <b>{current.hit}</b>
                              {current.contextAfter}
                            </p>
                          ) : (
                            <blockquote className="review__sentence">{current.sentence}</blockquote>
                          )}

                          <div className="review__sounds">
                            {current.kind === 'word' && (
                              <button
                                type="button"
                                onClick={() => speakWord(current.word)}
                              >
                                <Volume2 size={12} strokeWidth={1.8} />
                                单词读音
                                <kbd>S</kbd>
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() =>
                                speakWord(
                                  current.kind === 'sentence'
                                    ? current.sentence ?? ''
                                    : `${current.contextBefore ?? ''}${current.hit ?? ''}${current.contextAfter ?? ''}`,
                                )
                              }
                            >
                              <Volume2 size={12} strokeWidth={1.8} />
                              句子读音
                              <kbd>W</kbd>
                            </button>
                          </div>

                          <p className="review__hint">先判断你是否认识，再翻开看释义。</p>

                          <div className="review__actions">
                            <button
                              type="button"
                              className="review__btn"
                              onClick={() => choose('again')}
                            >
                              <kbd>1</kbd>
                              <span>
                                <b>{current.kind === 'sentence' ? '没想起来' : '不认识'}</b>
                                <small>显示意思</small>
                              </span>
                            </button>
                            <button
                              type="button"
                              className="review__btn review__btn--know"
                              onClick={() => choose('know')}
                            >
                              <kbd>空格</kbd>
                              <span>
                                <b>{current.kind === 'sentence' ? '想起来了' : '认识'}</b>
                                <small>显示意思核对</small>
                              </span>
                            </button>
                          </div>
                        </div>

                        <div className="review__face review__face--back">
                          <div className="review__meta">
                            <span className="review__badge">{current.label}</span>
                            {current.tags?.map((tag) => (
                              <span key={tag} className="review__badge review__badge--quiet">
                                {tag}
                              </span>
                            ))}
                            <span className="review__badge review__badge--score">
                              今日 {visibleDone} / {visibleTotal}
                            </span>
                            <button
                              type="button"
                              className="review__source"
                              onClick={() => goToSource(current)}
                            >
                              <ChevronLeft size={11} strokeWidth={2} />
                              回书中原位
                            </button>
                          </div>

                          <div className="review__gloss">
                            <span>{current.kind === 'sentence' ? '句卡精读' : '句中释义'}</span>
                            <b>{current.gloss}</b>
                          </div>

                          <div className="review__trans">
                            <span>整句翻译</span>
                            <p>{current.translation}</p>
                          </div>

                          <div className={`review__picked${grade === 'again' ? ' is-again' : ''}`}>
                            <Check size={12} strokeWidth={2.2} />
                            已选「{grade === 'again' ? (current.kind === 'sentence' ? '没想起来' : '不认识') : current.kind === 'sentence' ? '想起来了' : '认识'}」
                            <em>{grade === 'again' ? '10 分钟后再见' : '按 FSRS 安排下一次'}</em>
                          </div>

                          <div className="review__actions">
                            {grade === 'know' && (
                              <button type="button" className="review__btn" onClick={() => choose('again')}>
                                <kbd>1</kbd>
                                <span>
                                  <b>选错了</b>
                                  <small>记为不认识，分数清零</small>
                                </span>
                              </button>
                            )}
                            <button
                              type="button"
                              className="review__btn review__btn--know"
                              onClick={next}
                            >
                              <kbd>空格</kbd>
                              <span>
                                <b>{grade === 'again' ? '下一个' : '下一个词'}</b>
                                <small>确认评分，继续</small>
                              </span>
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="review__done">
                    <span className="review__done-mark">
                      <Check size={22} strokeWidth={2} />
                    </span>
                    <h3>这一轮完成了</h3>
                    <p>
                      已复习 {visibleTotal} 张。按 FSRS，它们会在该出现的时候回来；
                      句子卡按 D+1 / D+7 / D+30 推进。
                    </p>
                    <div>
                      <button type="button" className="review__done-btn" onClick={() => setCompleted([])}>
                        再来一轮
                      </button>
                      {otherRemaining && (
                        <button
                          type="button"
                          className="review__done-btn review__done-btn--ghost"
                          onClick={() => changeTab(otherTab)}
                        >
                          去{otherTab === 'word' ? '单词' : '句子'}卡
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>

              <p className="review__keys">
                <span>
                  <kbd>1</kbd> 不认识 / 选错了
                </span>
                <span>
                  <kbd>2</kbd> 认识
                </span>
                <span>
                  <kbd>空格</kbd> 认识 / 下一个
                </span>
                <span>
                  <kbd>←</kbd> 撤销
                </span>
              </p>
            </div>
          </div>

          <aside className="review__side">
            <div className="review__progress-card">
              <div
                className="review__ring"
                style={{ '--p': globalTotal === 0 ? 0 : globalDone / globalTotal } as CSSProperties}
              >
                <span>
                  <b className="num">{globalDone}</b>
                  <small>/{globalTotal}</small>
                </span>
              </div>
              <div className="review__progress-copy">
                <p>今日进度</p>
                <strong>{globalDone === globalTotal ? '全部完成' : '正在复习'}</strong>
                <span>单词卡 FSRS · 句子卡按天</span>
              </div>
            </div>

            <div className="review__mini-stats">
              <span>
                <b className="num">348</b>
                已掌握
              </span>
              <span>
                <b className="num">12</b>
                连续天数
              </span>
              <span>
                <b className="num">86%</b>
                今日正确率
              </span>
            </div>

            <div className="review__week">
              <header>
                <span>最近 7 天</span>
                <span className="num">共 214 张</span>
              </header>
              <div className="review__bars">
                {WEEK.map((item, index) => (
                  <div key={item.day}>
                    <i
                      style={{ height: `${Math.round((item.h / 100) * 68)}px` }}
                      className={index === 5 ? 'is-today' : ''}
                    />
                    <span>{item.day}</span>
                  </div>
                ))}
              </div>
            </div>

            <div className="review__why">
              <p className="eyebrow">为什么是这张卡</p>
              <p>
                不认识的卡 10 分钟后再来；认识的卡按 FSRS 推到 3–8 天后。后文再遇见的词，会拿到一点额外加成。
              </p>
              <ul>
                <li>
                  <b>再来</b>
                  10 分钟
                </li>
                <li>
                  <b>困难</b>
                  1 天
                </li>
                <li>
                  <b>良好</b>
                  3–5 天
                </li>
                <li>
                  <b>简单</b>
                  8 天+
                </li>
              </ul>
            </div>

            <div className="review__side-actions">
              <button type="button" onClick={() => setCatalog(true)}>
                <Layers size={13} strokeWidth={1.8} />
                全部卡片
              </button>
              <button type="button" onClick={() => exportCards('csv')}>
                <Download size={13} strokeWidth={1.8} />
                导出 CSV
              </button>
            </div>
          </aside>
        </div>
      </div>

      {catalog && (
        <div className="review-catalog" role="dialog" aria-modal="true" aria-label="全部复习卡片">
          <div className="review-catalog__scrim" onClick={() => setCatalog(false)} />
          <div className="review-catalog__panel">
            <header className="review-catalog__head">
              <div>
                <span className="eyebrow">全部卡片</span>
                <h3>共 {deck.length} 张 · 今天到期 {deck.length} 张</h3>
              </div>
              <div className="review-catalog__actions">
                <button type="button" onClick={() => exportCards('csv')}>
                  CSV
                </button>
                <button type="button" onClick={() => exportCards('tsv')}>
                  TSV
                </button>
                <button type="button" onClick={() => exportCards('md')}>
                  Markdown
                </button>
                <button type="button" className="is-close" onClick={() => setCatalog(false)} aria-label="关闭">
                  <X size={14} strokeWidth={1.8} />
                </button>
              </div>
            </header>

            <div className="review-catalog__filters">
              <div className="review-catalog__search">
                <Search size={13} strokeWidth={1.8} />
                <input
                  value={catalogQuery}
                  onChange={(event) => setCatalogQuery(event.target.value)}
                  placeholder="搜单词、释义或原句"
                  aria-label="搜索卡片"
                />
                {catalogQuery && (
                  <button type="button" onClick={() => setCatalogQuery('')} aria-label="清空">
                    <X size={12} strokeWidth={1.8} />
                  </button>
                )}
              </div>
              {(
                [
                  ['all', '全部状态'],
                  ['today', '今天到期'],
                  ['learning', '学习中'],
                  ['mastered', '已掌握'],
                ] as Array<[Filter, string]>
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  className={catalogFilter === id ? 'is-active' : ''}
                  onClick={() => setCatalogFilter(id)}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="review-catalog__table">
              <div className="review-catalog__row review-catalog__row--head">
                <span>词条</span>
                <span>释义 / 译文</span>
                <span>状态</span>
                <span>到期</span>
              </div>
              {catalogRows.length === 0 ? (
                <p className="review-catalog__empty">这个筛选下没有卡片。</p>
              ) : (
                catalogRows.map((card) => (
                  <div className="review-catalog__row" key={card.id}>
                    <span className="review-catalog__word">
                      <i>{card.kind === 'word' ? '单词' : '句子'}</i>
                      <b>{card.kind === 'word' ? card.word : card.sentence?.slice(0, 36) + '…'}</b>
                    </span>
                    <span className="review-catalog__gloss">
                      <b>{card.gloss}</b>
                      <small>{card.translation}</small>
                    </span>
                    <span>
                      <em className={card.tags?.includes('学习中') ? 'is-learning' : ''}>
                        {card.tags?.[0] ?? '新卡'}
                      </em>
                    </span>
                    <span className="review-catalog__due">
                      今天
                      <button
                        type="button"
                        onClick={() => {
                          setCatalog(false)
                          goToSource(card)
                        }}
                      >
                        原位
                      </button>
                    </span>
                  </div>
                ))
              )}
            </div>

            <p className="review-catalog__foot">
              共 1 个分组 · 点「原位」回到书里那一页 · 导出格式对 Anki 友好
            </p>
          </div>
        </div>
      )}

      {toast && (
        <div className="review__toast" role="status">
          <Check size={12} strokeWidth={2.2} />
          {toast}
        </div>
      )}
    </section>
  )
}
