import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
} from 'react'
import {
  ArrowRight,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Highlighter,
  Keyboard,
  MapPin,
  MousePointer2,
  Plus,
  Quote,
  Sparkles,
  Volume2,
  X,
} from 'lucide-react'
import { Prose } from '../components/Prose'
import { SectionHead } from '../components/SectionHead'
import {
  LOOKUP_PARAGRAPHS,
  PARAGRAPHS,
  occurrencesFor,
  resolveEntry,
  type DictEntry,
  type Occurrence,
} from '../data/chapter'
import { demoStore, useDemoStore } from '../lib/demo-store'
import { scrollTo } from '../lib/scroll'
import { speakWord } from '../lib/speech'
import { useTypewriter } from '../lib/useTypewriter'
import './lookup.css'

type AltTip = { text: string; x: number; y: number }
type DictView = 'dict' | 'ai'
type Sentence = { text: string; translation: string; id: string }

const TRANSLATIONS: Record<string, string> = {
  p1: '“伊丽莎白·班纳特小姐！”宾利小姐重复道。“我可真是惊讶。她什么时候成了这么受宠的人？请问我什么时候该向你道喜？”',
  p2: '“这正是我料想你会问的问题。一位女士的想象力非常迅速；它在一瞬间就从仰慕跳到爱情，又从爱情跳到婚姻。我就知道你会向我道喜。”',
  p3: '“哎呀，你要是这么当真，那我就把这事当作完全定下来了。你确实会有个迷人的岳母，当然，她会一直住在彭伯里。”',
  p5: '班纳特先生的财产几乎全部来自每年两千镑的产业；不幸的是，由于没有男性继承人，这份产业被限定由一位远亲继承；他太太的财产虽然足以应付她的生活，却难以弥补他的亏空。',
  p7: '朗博恩村离梅里顿只有一英里；对年轻的小姐们来说，这是个再方便不过的距离，她们通常每周被吸引去三四次，去给姨妈请安，再去街对面的女帽店逛逛。',
}

const GUIDE = [
  {
    icon: MousePointer2,
    title: '点一个词',
    desc: '本地词库立刻给出音标、义项、词频与本书出现位置。',
    key: '点击',
  },
  {
    icon: Keyboard,
    title: '按住 Alt 扫过去',
    desc: '只浮出一行释义，不打开面板，也不打断阅读。',
    key: 'Alt',
  },
  {
    icon: Sparkles,
    title: 'Shift + 点句子',
    desc: '免 Key 必应/有道即时译句，也可切到 AI 精读或拖出为独立伴读窗。',
    key: 'Shift',
  },
  {
    icon: Plus,
    title: '加入复习',
    desc: '这个词会进 FSRS 队列，在忘记之前再遇见。',
    key: 'A',
  },
]

const COGNATES: Record<string, string> = {
  imagination: 'imagine',
  matrimony: 'matrimonial',
}

export function LookupSection() {
  const demo = useDemoStore()
  const [selected, setSelected] = useState<DictEntry | null>(null)
  const [view, setView] = useState<DictView>('dict')
  const [dictKey, setDictKey] = useState(0)
  const [scale, setScale] = useState(1)
  const [occurrencesOpen, setOccurrencesOpen] = useState(false)
  const [jumped, setJumped] = useState<Occurrence | null>(null)
  const [altTip, setAltTip] = useState<AltTip | null>(null)
  const [sentence, setSentence] = useState<Sentence | null>(null)
  const [personal, setPersonal] = useState<Record<string, string>>({
    milliner: '做女帽的人；本书里指街角那家女帽店。',
  })
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [toast, setToast] = useState<string | null>(null)
  const [aiRun, setAiRun] = useState(0)

  const toastTimer = useRef<number | null>(null)
  const aiBodyRef = useRef<HTMLDivElement>(null)

  const occ = selected ? occurrencesFor(selected.lemma) : []
  const added = demo.added.some((item) => item.word === selected?.lemma)

  const personalText = selected ? personal[selected.lemma] ?? selected.personal ?? '' : ''

  const contextSentence = useMemo(() => {
    if (!selected) return ''
    const re = new RegExp(`\\b${selected.lemma}\\w*\\b`, 'i')
    for (const id of LOOKUP_PARAGRAPHS) {
      if (re.test(PARAGRAPHS[id])) return PARAGRAPHS[id]
    }
    return ''
  }, [selected])

  const wordAiText = useMemo(() => {
    if (!selected) return ''
    const sense = selected.senses[0]
    if (selected.lemma === 'matrimony') {
      return 'matrimony 在这里是名词，指「婚姻」这个结果，而不是婚礼仪式。它和前面的 admiration、love 组成一条递进链：仰慕 → 爱情 → 婚姻，用三个 from…to… 的平行结构把「想象力的速度」具体化。\n\n如果换成 marriage，意思相近，但 matrimony 更书面、更仪式化，也更符合宾利小姐半开玩笑的语气。'
    }
    return `${selected.lemma} 在这句话里是${sense.pos}，意思是「${sense.cn}」。结合上下文看，它承接的是这句话里最具体的那个动作或状态；把周围的修饰语拿掉，主干仍然成立。\n\n本书里的这个词出现 ${occ.length} 次，属于${occ.length > 3 ? '会反复遇到的枢纽词' : '偶尔出现的过客词'}。先把这一层意思记住就够了。`
  }, [selected, occ.length])

  const sentenceTyped = useTypewriter(sentence?.translation ?? '', Boolean(sentence), 18)

  const showToast = (message: string) => {
    if (toastTimer.current) window.clearTimeout(toastTimer.current)
    setToast(message)
    toastTimer.current = window.setTimeout(() => setToast(null), 2200)
  }

  useEffect(
    () => () => {
      if (toastTimer.current) window.clearTimeout(toastTimer.current)
    },
    [],
  )

  useEffect(() => {
    if (!demo.highlight) return
    const entry = resolveEntry(demo.highlight)
    if (!entry) return
    setSelected(entry)
    setView('dict')
    setOccurrencesOpen(false)
    setJumped(null)
    setEditing(false)
    setDictKey((value) => value + 1)
  }, [demo.highlight])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (editing) {
        setEditing(false)
        return
      }
      if (sentence) {
        setSentence(null)
        return
      }
      setSelected(null)
      setView('dict')
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [editing, sentence])

  useEffect(() => {
    if (view === 'ai' && aiBodyRef.current) {
      aiBodyRef.current.scrollTop = 0
    }
  }, [view, aiRun])

  const openWord = (raw: string, event: ReactMouseEvent<HTMLElement>) => {
    const entry = resolveEntry(raw)
    if (!entry) return
    if (event.shiftKey) {
      const prose = (event.currentTarget.closest('.prose') as HTMLElement | null)?.textContent?.trim() ?? ''
      const id = Object.entries(PARAGRAPHS).find(([, text]) => text.trim() === prose)?.[0] ?? 'p2'
      setSelected(null)
      setSentence({ text: prose, translation: TRANSLATIONS[id] ?? '这句话的结构和语气，交给下一节的 AI 精读拆开看。', id })
      return
    }
    setSelected(entry)
    setView('dict')
    setOccurrencesOpen(false)
    setJumped(null)
    setEditing(false)
    setDraft(personal[entry.lemma] ?? entry.personal ?? '')
    setScale(1)
    setDictKey((value) => value + 1)
  }

  const addToReview = () => {
    if (!selected) return
    if (added) {
      showToast('这个词已经在复习队列里了')
      return
    }
    demoStore.addCard({
      word: selected.lemma,
      gloss: `${selected.senses[0].pos}. ${selected.senses[0].cn}`,
      context: contextSentence,
    })
    showToast('已加入复习 · 3 天后再见')
  }

  const savePersonal = () => {
    if (!selected) return
    setPersonal((current) => ({ ...current, [selected.lemma]: draft.trim() }))
    setEditing(false)
    showToast(draft.trim() ? '个人释义已保存' : '已清空个人释义')
  }

  const sentenceWords = useMemo(() => {
    if (!sentence) return []
    const seen = new Set<string>()
    const out: Array<{ word: string; gloss: string }> = []
    for (const raw of sentence.text.split(/\s+/)) {
      const entry = resolveEntry(raw)
      if (!entry || seen.has(entry.lemma)) continue
      seen.add(entry.lemma)
      out.push({ word: entry.lemma, gloss: `${entry.senses[0].pos} ${entry.senses[0].cn}` })
      if (out.length >= 4) break
    }
    return out
  }, [sentence])

  return (
    <section className="section lookup" id="lookup">
      <div className="page">
        <SectionHead
          no="03"
          label="划词 · Lookup"
          title={
            <>
              点一下，词就懂了；
              <br />
              再点一下，句也懂了。
            </>
          }
          lede="91,429 条本地词条，断网也能查。词在本书里出现过几次、下一次在哪、值不值得复习，都一并告诉你。"
          aside={
            <div className="lookup__quick">
              <span className="status-dot" />
              91,429 词条 · 44,226 条发音 · 零联网
            </div>
          }
        />

        <div className="lookup__grid">
          <aside className="lookup__guide">
            <div className="lookup__queue">
              <div>
                <span>复习队列</span>
                <b className="num">{demo.added.length} 张</b>
              </div>
              <button type="button" onClick={() => scrollTo('#review', -16)}>
                去复习
                <ArrowRight size={12} strokeWidth={2} />
              </button>
            </div>

            <ol className="lookup__legend">
              {GUIDE.map((item) => {
                const Icon = item.icon
                return (
                  <li key={item.title}>
                    <span className="lookup__legend-icon">
                      <Icon size={14} strokeWidth={1.7} />
                    </span>
                    <div>
                      <b>{item.title}</b>
                      <p>{item.desc}</p>
                    </div>
                    <span className="lookup__key">{item.key}</span>
                  </li>
                )
              })}
            </ol>

            <div className="lookup__coverage">
              <p className="eyebrow">离线词库</p>
              <div className="lookup__coverage-grid">
                <span>
                  <b className="num">91,429</b>词条
                </span>
                <span>
                  <b className="num">131,917</b>义项
                </span>
                <span>
                  <b className="num">99.93%</b>中文释义
                </span>
                <span>
                  <b className="num">44,226</b>离线发音
                </span>
              </div>
              <p className="lookup__source">Open English WordNet 2025 · CC BY 4.0</p>
            </div>
          </aside>

          <div
            className={`lookup__stage${selected ? ' has-dict' : ''}`}
            onClick={(event) => {
              const target = event.target as HTMLElement
              if (
                !target.closest('.lookup__dict') &&
                !target.closest('.prose__w') &&
                !target.closest('.lookup__sentence')
              ) {
                setSelected(null)
              }
            }}
          >
            <article className="lookup__page">
              <header className="lookup__page-head">
                <div>
                  <p className="eyebrow">查词演示</p>
                  <h3>第七章 · A note for Miss Bennet</h3>
                </div>
                <span className="lookup__page-hint">
                  <Highlighter size={12} strokeWidth={1.8} />
                  带虚线的词可以点
                </span>
              </header>

              <div className="lookup__prose">
                {LOOKUP_PARAGRAPHS.map((id) => (
                  <Prose
                    key={id}
                    text={PARAGRAPHS[id]}
                    highlight={demo.highlight}
                    onWordClick={openWord}
                    onAltHover={setAltTip}
                  />
                ))}
              </div>

              <footer className="lookup__page-foot">
                <span>Pride and Prejudice · Jane Austen</span>
                <span>第 3–4 页 / 共 720 页</span>
              </footer>
            </article>

            {selected && (
              <div
                className="lookup__dict-scrim"
                aria-hidden
                onClick={() => setSelected(null)}
              />
            )}

            {selected && (
              <aside
                key={`${selected.lemma}-${dictKey}`}
                className={`lookup__dict${view === 'ai' ? ' is-ai' : ''}`}
                style={{ '--ds': scale } as CSSProperties}
                onClick={(event) => event.stopPropagation()}
              >
                <header className="lookup__dict-head">
                  {view === 'ai' ? (
                    <button type="button" className="lookup__dict-back" onClick={() => setView('dict')}>
                      <ChevronLeft size={13} strokeWidth={1.9} />
                      返回
                    </button>
                  ) : (
                    <span className="lookup__dict-kicker">查词 · Open English WordNet</span>
                  )}
                  <div className="lookup__dict-actions">
                    <button
                      type="button"
                      aria-label="缩小字号"
                      onClick={() => setScale((value) => Math.max(0.86, Number((value - 0.07).toFixed(2))))}
                    >
                      A−
                    </button>
                    <button
                      type="button"
                      aria-label="放大字号"
                      onClick={() => setScale((value) => Math.min(1.28, Number((value + 0.07).toFixed(2))))}
                    >
                      A+
                    </button>
                    <button
                      type="button"
                      aria-label="关闭查词面板"
                      onClick={() => setSelected(null)}
                    >
                      <X size={13} strokeWidth={1.8} />
                    </button>
                  </div>
                </header>

                {view === 'dict' ? (
                  <div className="lookup__dict-body">
                    <div className="lookup__word">
                      <h3>{selected.lemma}</h3>
                      <button
                        type="button"
                        className="lookup__sound"
                        aria-label={`试听 ${selected.lemma}`}
                        onClick={() => speakWord(selected.lemma)}
                      >
                        <Volume2 size={14} strokeWidth={1.8} />
                      </button>
                    </div>
                    <p className="lookup__phon">
                      {selected.phonetic}
                      <span>美</span>
                    </p>

                    {COGNATES[selected.lemma] && (
                      <p className="lookup__cognate">
                        与已掌握的 <b>{COGNATES[selected.lemma]}</b> 同源 · 可共用一张卡
                      </p>
                    )}

                    {(personalText || editing) && (
                      <section className="lookup__personal">
                        <header>
                          <span>个人释义</span>
                          {!editing && (
                            <button
                              type="button"
                              onClick={() => {
                                setDraft(personalText)
                                setEditing(true)
                              }}
                            >
                              编辑
                            </button>
                          )}
                        </header>
                        {editing ? (
                          <div className="lookup__personal-edit">
                            <textarea
                              value={draft}
                              onChange={(event) => setDraft(event.target.value)}
                              rows={2}
                              placeholder="写一句只有你看得懂的释义…"
                              onKeyDown={(event) => event.stopPropagation()}
                            />
                            <div>
                              <button type="button" onClick={savePersonal}>
                                保存
                              </button>
                              <button type="button" onClick={() => setEditing(false)}>
                                取消
                              </button>
                            </div>
                          </div>
                        ) : (
                          <p>{personalText}</p>
                        )}
                      </section>
                    )}

                    <ol className="lookup__senses">
                      {selected.senses.map((sense, index) => (
                        <li key={`${sense.pos}-${index}`}>
                          <span className="lookup__pos">{sense.pos}</span>
                          <span>{sense.cn}</span>
                          <i className="num">{index + 1}</i>
                        </li>
                      ))}
                    </ol>

                    {!personalText && !editing && (
                      <button
                        type="button"
                        className="lookup__add-personal"
                        onClick={() => {
                          setDraft('')
                          setEditing(true)
                        }}
                      >
                        <Plus size={11} strokeWidth={2} />
                        添加个人释义
                      </button>
                    )}

                    <section className="lookup__occ">
                      <button
                        type="button"
                        className="lookup__occ-head"
                        onClick={() => setOccurrencesOpen((value) => !value)}
                        aria-expanded={occurrencesOpen}
                      >
                        <span className="lookup__occ-title">
                          <MapPin size={12} strokeWidth={1.8} />
                          本书出现 <b className="num">{occ.length}</b> 次
                        </span>
                        <span className="lookup__occ-note">
                          {occ.length <= 1 ? '后续不再出现' : `后续还会出现 ${occ.length - 1} 次`}
                          <ChevronDown
                            size={12}
                            strokeWidth={2}
                            className={occurrencesOpen ? 'is-open' : ''}
                          />
                        </span>
                      </button>

                      {occurrencesOpen && (
                        <ul className="lookup__occ-list">
                          {occ.map((item, index) => (
                            <li key={`${item.chapter}-${index}`}>
                              <button
                                type="button"
                                onClick={() => {
                                  setJumped(item)
                                  demoStore.highlightWord(selected.lemma)
                                  showToast(`已定位到${item.chapter}`)
                                }}
                              >
                                <span>{item.chapter}</span>
                                <p>{item.text}</p>
                              </button>
                            </li>
                          ))}
                        </ul>
                      )}

                      {jumped && (
                        <div className="lookup__jump">
                          <span>{jumped.chapter} · 定位预览</span>
                          <p>{jumped.text}</p>
                          <button type="button" onClick={() => setJumped(null)}>
                            回到第 7 章
                          </button>
                        </div>
                      )}

                      <p className="lookup__occ-foot">
                        {occ.length <= 1
                          ? '过客词 · 后文不再复现，按需轻量了解即可'
                          : '枢纽词 · 后文反复出现，值得收进复习'}
                      </p>
                    </section>

                    <p className="lookup__rank">词频 #{selected.freqRank ?? '—'} · 释义按义项顺序排列</p>
                  </div>
                ) : (
                  <div className="lookup__dict-body lookup__ai-body" ref={aiBodyRef}>
                    <div className="lookup__ai-head">
                      <Sparkles size={12} strokeWidth={1.8} />
                      AI 词义 · {selected.lemma}
                      <span>deepseek-chat</span>
                    </div>
                    <blockquote className="lookup__ai-quote">
                      <Quote size={11} strokeWidth={1.8} />
                      {contextSentence}
                    </blockquote>
                    <AiStream key={aiRun} text={wordAiText} />
                    <div className="lookup__ai-foot">
                      <span>缓存命中 · 1.2s</span>
                      <button type="button" onClick={() => setAiRun((value) => value + 1)}>
                        重新生成
                      </button>
                    </div>
                  </div>
                )}

                <footer className="lookup__dict-foot">
                  <button
                    type="button"
                    className={`lookup__review-btn${added ? ' is-added' : ''}`}
                    onClick={addToReview}
                  >
                    {added ? <Check size={13} strokeWidth={2.2} /> : <Plus size={13} strokeWidth={2} />}
                    {added ? '已加入复习' : '加入复习'}
                  </button>
                  {view === 'dict' && (
                    <button
                      type="button"
                      className="lookup__ai-btn"
                      onClick={() => {
                        setView('ai')
                        setAiRun((value) => value + 1)
                      }}
                    >
                      <Sparkles size={13} strokeWidth={1.8} />
                      问 AI（此处意思）
                    </button>
                  )}
                </footer>
              </aside>
            )}

            {sentence && (
              <>
                <div className="lookup__scrim" onClick={() => setSentence(null)} />
                <div
                  className="lookup__sentence"
                  onClick={(event) => event.stopPropagation()}
                >
                  <header>
                    <span>
                      <Sparkles size={13} strokeWidth={1.8} />
                      整句问 AI · Shift + 点击
                    </span>
                    <button type="button" onClick={() => setSentence(null)} aria-label="关闭整句 AI">
                      <X size={14} strokeWidth={1.8} />
                    </button>
                  </header>
                  <blockquote>{sentence.text}</blockquote>
                  <div className="lookup__sentence-section">
                    <span>翻译</span>
                    <p>
                      {sentenceTyped.typed}
                      {!sentenceTyped.done && <i className="stream-caret" />}
                    </p>
                  </div>
                  <div className="lookup__sentence-words">
                    {sentenceWords.map((item) => (
                      <span key={item.word}>
                        <b>{item.word}</b>
                        {item.gloss}
                      </span>
                    ))}
                  </div>
                  <footer>
                    <button
                      type="button"
                      onClick={() => {
                        setSentence(null)
                        scrollTo('#ai', -16)
                      }}
                    >
                      看完整的 AI 精读
                      <ChevronRight size={12} strokeWidth={2} />
                    </button>
                    <button
                      type="button"
                      onClick={() => speakWord(sentence.text)}
                    >
                      <Volume2 size={12} strokeWidth={1.8} />
                      朗读原句
                    </button>
                  </footer>
                </div>
              </>
            )}

            {toast && (
              <div className="lookup__toast" role="status">
                <Check size={12} strokeWidth={2.2} />
                {toast}
              </div>
            )}
          </div>
        </div>
      </div>

      {altTip && (
        <div className="lookup__alt" style={{ left: altTip.x, top: altTip.y - 42 }}>
          {altTip.text}
        </div>
      )}
    </section>
  )
}

function AiStream({ text }: { text: string }) {
  const { typed, done } = useTypewriter(text, true, 14)
  return (
    <p className="lookup__ai-text">
      {typed}
      {!done && <i className="stream-caret" />}
    </p>
  )
}
