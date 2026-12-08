import { useEffect, useRef, useState, type CSSProperties } from 'react'
import {
  ArrowUp,
  Check,
  Copy,
  RotateCcw,
  Sparkles,
  Volume2,
} from 'lucide-react'
import { SectionHead } from '../components/SectionHead'
import {
  AI_CACHE_NOTE,
  AI_FOLLOW_UPS,
  AI_QUOTE,
  AI_TEMPLATES,
  type AiTemplate,
} from '../data/chapter'
import { speakWord } from '../lib/speech'
import { useTypewriter } from '../lib/useTypewriter'
import './ai.css'

const LEADS: Record<AiTemplate, string> = {
  close:
    '女士的想象力总是跑得飞快，一瞬间就从仰慕跳到爱情，又从爱情跳到婚姻。',
  backbone:
    '主干只有一句：A lady’s imagination is very rapid——一位女士的想象力非常迅速。后面整段都在证明这个「快」。',
  word: 'matrimony 在这里取「婚姻」这个结果义，不是「婚礼仪式」。它和 admiration、love 构成一条递进链。',
}

type Turn = { q: string; a: string }

export function AiSection() {
  const panelRef = useRef<HTMLDivElement>(null)
  const [active, setActive] = useState(false)
  const [tab, setTab] = useState<AiTemplate>('close')
  const [run, setRun] = useState(0)
  const [input, setInput] = useState('')
  const [rounds, setRounds] = useState<Turn[]>([])
  const [pending, setPending] = useState(false)
  const [toast, setToast] = useState<string | null>(null)

  const pendingTimer = useRef<number | null>(null)
  const toastTimer = useRef<number | null>(null)

  const { typed, done } = useTypewriter(LEADS[tab], active, 14, `${tab}-${run}`)

  useEffect(() => {
    const node = panelRef.current
    if (!node) return
    const io = new IntersectionObserver(
      (entries) => {
        if (!entries[0]?.isIntersecting) return
        setActive(true)
        io.disconnect()
      },
      { threshold: 0.22 },
    )
    io.observe(node)
    return () => io.disconnect()
  }, [])

  useEffect(
    () => () => {
      if (pendingTimer.current) window.clearTimeout(pendingTimer.current)
      if (toastTimer.current) window.clearTimeout(toastTimer.current)
    },
    [],
  )

  const notify = (message: string) => {
    if (toastTimer.current) window.clearTimeout(toastTimer.current)
    setToast(message)
    toastTimer.current = window.setTimeout(() => setToast(null), 2000)
  }

  const resetFollowUps = () => {
    if (pendingTimer.current) {
      window.clearTimeout(pendingTimer.current)
      pendingTimer.current = null
    }
    setRounds([])
    setInput('')
    setPending(false)
  }

  const chooseTab = (next: AiTemplate) => {
    if (next === tab) return
    setTab(next)
    setRun((value) => value + 1)
    resetFollowUps()
  }

  const ask = (question: string) => {
    const q = question.trim()
    if (!q || pending || rounds.length >= 2) return
    setInput('')
    setPending(true)
    if (pendingTimer.current) window.clearTimeout(pendingTimer.current)
    pendingTimer.current = window.setTimeout(() => {
      const canned =
        AI_FOLLOW_UPS.find((item) => item.q === q)?.a ??
        '换个角度看：先把主干拿出来，再问每个修饰语在回答什么。桌面版里可以继续追问，最多两轮。'
      setRounds((current) => [...current, { q, a: canned }])
      setPending(false)
    }, 720)
  }

  const copyAnswer = async () => {
    const text = `${AI_QUOTE}\n\n${LEADS[tab]}`
    try {
      await navigator.clipboard.writeText(text)
      notify('已复制这次解释')
    } catch {
      notify('浏览器没有授予剪贴板权限')
    }
  }

  return (
    <section className="section ai" id="ai">
      <div className="page">
        <SectionHead
          no="04"
          label="AI 精读 · Reading"
          title={
            <>
              不是翻译一遍，
              <br />
              是把这句话拆开给你看。
            </>
          }
          lede="翻译、结构分析、分句逐层拆解，一段一段流出来。模型用你自己的接口，答案缓存在本地。"
          aside={
            <div className="ai__quick">
              <span className="status-dot" />
              流式输出 · 自己的 Key · 本地缓存
            </div>
          }
        />

        <div className="ai__grid">
          <aside className="ai__side">
            <ol className="ai__steps">
              <li>
                <b className="num">01</b>
                <div>
                  <strong>先给翻译</strong>
                  <p>不要术语，先知道这句话在说什么。</p>
                </div>
              </li>
              <li>
                <b className="num">02</b>
                <div>
                  <strong>再拆结构</strong>
                  <p>主语、谓语、从句、平行结构，一层层剥开。</p>
                </div>
              </li>
              <li>
                <b className="num">03</b>
                <div>
                  <strong>最后逐词</strong>
                  <p>哪个词是关键、为什么用这个而不是那个。</p>
                </div>
              </li>
            </ol>

            <div className="ai__config">
              <header>
                <span>模型设置</span>
                <span className="ai__config-badge">OpenAI 兼容</span>
              </header>
              <dl>
                <div>
                  <dt>接口地址</dt>
                  <dd className="num">https://api.deepseek.com</dd>
                </div>
                <div>
                  <dt>模型</dt>
                  <dd className="num">deepseek-chat</dd>
                </div>
                <div>
                  <dt>API Key</dt>
                  <dd className="num">sk-••••••••••••</dd>
                </div>
              </dl>
              <p>Key 用系统安全存储加密，不进数据库、不进日志、不进备份。</p>
            </div>

            <div className="ai__context">
              <p className="eyebrow">发给模型的上下文</p>
              <dl>
                <div>
                  <dt>选区</dt>
                  <dd>from love to matrimony</dd>
                </div>
                <div>
                  <dt>整句</dt>
                  <dd>A lady’s imagination is very rapid…</dd>
                </div>
                <div>
                  <dt>前一句</dt>
                  <dd>“Miss Elizabeth Bennet!” repeated Miss Bingley…</dd>
                </div>
                <div>
                  <dt>书名</dt>
                  <dd>Pride and Prejudice · 第七章</dd>
                </div>
              </dl>
            </div>

            <p className="ai__cache-note">{AI_CACHE_NOTE}</p>
          </aside>

          <div className="ai__panel" ref={panelRef}>
            <header className="ai__head">
              <span className="ai__badge">
                <Sparkles size={13} strokeWidth={1.8} />
                AI 精读
              </span>
              <span className="ai__word">matrimony</span>
              <span className="ai__model">deepseek-chat</span>
              <span className="ai__time num">1.3s</span>
              <div className="ai__actions">
                <button type="button" onClick={() => speakWord(AI_QUOTE)} title="朗读原文">
                  <Volume2 size={13} strokeWidth={1.8} />
                </button>
                <button type="button" onClick={copyAnswer} title="复制这次解释">
                  <Copy size={13} strokeWidth={1.8} />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setRun((value) => value + 1)
                    resetFollowUps()
                    notify('重新生成了一次')
                  }}
                  title="重新生成"
                >
                  <RotateCcw size={13} strokeWidth={1.8} />
                </button>
              </div>
            </header>

            <blockquote className="ai__quote">
              <span className="ai__quote-mark" aria-hidden>
                “
              </span>
              {AI_QUOTE}
            </blockquote>

            <div className="ai__tabs" role="tablist" aria-label="解释模板">
              {AI_TEMPLATES.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={tab === item.id}
                  className={tab === item.id ? 'is-active' : ''}
                  onClick={() => chooseTab(item.id)}
                >
                  <span>{item.label}</span>
                  <small>{item.hint}</small>
                </button>
              ))}
            </div>

            <div className={`ai__content${done ? ' is-done' : ''}`} key={`${tab}-${run}`}>
              <div className="ai__block" style={{ '--i': 0 } as CSSProperties}>
                <h4>翻译</h4>
                <p className="ai__trans">
                  {typed}
                  {!done && <i className="stream-caret" />}
                </p>
              </div>

              {tab === 'close' && (
                <>
                  <div className="ai__block" style={{ '--i': 1 } as CSSProperties}>
                    <h4>1. 结构分析</h4>
                    <p>
                      这是一个主谓结构：主语是 <b>A lady’s imagination</b>，谓语是 <b>is very rapid</b>
                      ；后面用分号接一个补充分句，用三个 from … to … 的平行结构把「快」具体画出来。
                    </p>
                  </div>
                  <div className="ai__block" style={{ '--i': 2 } as CSSProperties}>
                    <h4>2. 分句逐层拆解</h4>
                    <ul className="ai__tree">
                      <li>
                        <b>A lady’s imagination is very rapid</b>
                        <ul>
                          <li>
                            <em>A lady’s</em>：名词所有格，「一位女士的」，泛指
                          </li>
                          <li>
                            <em>imagination</em>：名词，「想象力」，不可数
                          </li>
                          <li>
                            <em>is very rapid</em>：系表结构，「非常迅速」，比 fast 更书面
                          </li>
                        </ul>
                      </li>
                      <li>
                        <b>it jumps from admiration to love</b>
                        <ul>
                          <li>
                            <em>it</em>：代词，指回前面的 imagination
                          </li>
                          <li>
                            <em>jumps</em>：动词，「跳」，现在时表示一种常态
                          </li>
                          <li>
                            <em>from admiration to love</em>：从仰慕到爱情，介词短语作状语
                          </li>
                        </ul>
                      </li>
                      <li>
                        <b>from love to matrimony, in a moment</b>
                        <ul>
                          <li>
                            <em>matrimony</em>：名词，「婚姻」，比 marriage 更正式
                          </li>
                          <li>
                            <em>in a moment</em>：状语，「一瞬间」，把速度推到极端
                          </li>
                        </ul>
                      </li>
                    </ul>
                  </div>
                </>
              )}

              {tab === 'backbone' && (
                <>
                  <div className="ai__block" style={{ '--i': 1 } as CSSProperties}>
                    <h4>1. 主干</h4>
                    <p className="ai__formula">
                      A lady’s imagination <span>is</span> very rapid
                    </p>
                    <p>
                      主语中心词是 <b>imagination</b>，系动词 <b>is</b>，表语 <b>very rapid</b>
                      。把定语和状语全部拿掉，骨架仍然完整。
                    </p>
                  </div>
                  <div className="ai__block" style={{ '--i': 2 } as CSSProperties}>
                    <h4>2. 修饰</h4>
                    <p>
                      <b>A lady’s</b> 限定「谁的想象力」；<b>very</b> 加强程度；后半句用三个
                      <b> from … to … </b>
                      把「快」拆成三级跳。修饰语不是在补充信息，而是在制造节奏。
                    </p>
                  </div>
                  <div className="ai__block" style={{ '--i': 3 } as CSSProperties}>
                    <h4>3. 一句话结论</h4>
                    <p>主干是「想象力很快」，其余部分都在证明「快」到底有多快。</p>
                  </div>
                </>
              )}

              {tab === 'word' && (
                <>
                  <div className="ai__block" style={{ '--i': 1 } as CSSProperties}>
                    <h4>1. 在这里取哪一层意思</h4>
                    <p>
                      <b>matrimony</b> 是名词，指「婚姻」这个状态或结果，偏书面、偏仪式化；不是指婚礼本身。
                      在这句里，它是三级跳的最后一格：仰慕 → 爱情 → 婚姻。
                    </p>
                  </div>
                  <div className="ai__block" style={{ '--i': 2 } as CSSProperties}>
                    <h4>2. 为什么不用 marriage</h4>
                    <p>
                      marriage 更中性、更日常；matrimony 带一点宗教与仪式的色彩，正好符合宾利小姐半开玩笑、
                      又故意把话说得很正式的语气。换成 marriage，句子会更平。
                    </p>
                  </div>
                  <div className="ai__block" style={{ '--i': 3 } as CSSProperties}>
                    <h4>3. 记忆钩子</h4>
                    <p className="ai__formula">
                      matrimony <span>≈</span> marriage <span>+</span> 仪式感
                    </p>
                  </div>
                </>
              )}
            </div>

            <div className="ai__follow">
              {rounds.length > 0 && (
                <ul className="ai__turns">
                  {rounds.map((turn, index) => (
                    <li key={`${turn.q}-${index}`}>
                      <p className="ai__turn-q">
                        <span>你</span>
                        {turn.q}
                      </p>
                      <p className="ai__turn-a">
                        <span>AI</span>
                        {turn.a}
                      </p>
                    </li>
                  ))}
                </ul>
              )}

              {pending && (
                <p className="ai__pending">
                  <i className="stream-caret" />
                  AI 正在回答…
                </p>
              )}

              <form
                className="ai__ask"
                onSubmit={(event) => {
                  event.preventDefault()
                  ask(input)
                }}
              >
                <input
                  value={input}
                  onChange={(event) => setInput(event.target.value)}
                  placeholder={
                    rounds.length >= 2 ? '已问满 2 轮，换个词再试试' : '追问这张卡片，Enter 发送'
                  }
                  disabled={rounds.length >= 2 || pending}
                  aria-label="追问 AI"
                />
                <span className="ai__ask-count num">{rounds.length} / 2</span>
                <button type="submit" disabled={!input.trim() || rounds.length >= 2 || pending} aria-label="发送追问">
                  <ArrowUp size={14} strokeWidth={2} />
                </button>
              </form>

              {rounds.length === 0 && (
                <div className="ai__suggestions">
                  {AI_FOLLOW_UPS.map((item) => (
                    <button key={item.q} type="button" onClick={() => ask(item.q)}>
                      {item.q}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <footer className="ai__foot">
              <span>
                <i className={done ? 'status-dot' : 'status-dot is-live'} />
                {done ? '回答完成' : '流式输出中'}
              </span>
              <span className="num">1,284 tokens · 缓存命中</span>
            </footer>

            {toast && (
              <div className="ai__toast" role="status">
                <Check size={12} strokeWidth={2.2} />
                {toast}
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  )
}
