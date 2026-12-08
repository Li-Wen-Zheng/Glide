import { useMemo, useState, type CSSProperties } from 'react'
import {
  ArrowRight,
  Bookmark,
  BookOpen,
  Check,
  Columns2,
  Command,
  Download,
  FileDown,
  GitBranch,
  Keyboard,
  Languages,
  PanelRight,
  Pencil,
  Plus,
  Search,
  Sparkles,
} from 'lucide-react'
import { SectionHead } from '../components/SectionHead'
import { downloadFile } from '../lib/download'
import './details.css'

const LINES = [
  'A lady’s imagination is very rapid; it jumps from admiration to love…',
  'The village of Longbourn was only one mile from Meryton…',
  '…a most convenient distance for the young ladies, who were usually tempted thither…',
]

const KEYS: Array<{ key: string; label: string }> = [
  { key: '←', label: '上一页' },
  { key: '→', label: '下一页' },
  { key: 'M', label: '加 / 取消书签' },
  { key: 'A', label: '一键收入复习' },
  { key: 'S', label: '单词 / 词组发音' },
  { key: 'W', label: '整句发音' },
  { key: '空格', label: '下一页（可改）' },
  { key: 'Ctrl + F', label: '搜索本书' },
]

const SPINES = ['Treasure Island', 'Jane Eyre', 'Moby-Dick', 'Dracula', 'Frankenstein', 'Dorian Gray']

type CompanionMode = 'right' | 'left' | 'float' | 'pin'
const COMPANION_MODES: Array<{ id: CompanionMode; label: string; hint: string }> = [
  { id: 'right', label: '吸附右侧', hint: '紧贴主窗口右缘，随移动与缩放实时同步' },
  { id: 'left', label: '吸附左侧', hint: '紧贴主窗口左缘，换一边也不遮正文' },
  { id: 'float', label: '自由悬浮', hint: '拉远自动解吸，八向调宽并记住位置' },
  { id: 'pin', label: '置顶固定', hint: '固定在屏幕一侧，跨窗口对照阅读' },
]

type TranslateEngine = 'bing' | 'youdao' | 'ai'
const TRANSLATE_ENGINES: Array<{ id: TranslateEngine; label: string; badge: string; output: string }> = [
  {
    id: 'bing',
    label: '必应（主）',
    badge: '免 Key · 直连',
    output: '一位女士的想象力非常迅速；它在一瞬间就从仰慕跳到爱情，又从爱情跳到婚姻。',
  },
  {
    id: 'youdao',
    label: '有道（备）',
    badge: '免 Key · 兜底',
    output: '女人的想象力非常敏锐；它转眼之间就从钦佩跃升到爱慕，再从爱慕跳到婚姻。',
  },
  {
    id: 'ai',
    label: 'AI 精读',
    badge: '自带 Key · 流式',
    output: '主干是 A lady’s imagination is very rapid，后半句用三连递进调侃社交场上的闪电联姻。',
  },
]

export function DetailsSection() {
  const [silent, setSilent] = useState(0)
  const [personal, setPersonal] = useState('婚姻；结合（本书里特指「娶/嫁」这件事）')
  const [personalSaved, setPersonalSaved] = useState(false)
  const [spread, setSpread] = useState(true)
  const [query, setQuery] = useState('')
  const [highlightColor, setHighlightColor] = useState<'gold' | 'jade' | 'accent'>('gold')
  const [activeKey, setActiveKey] = useState('M')
  const [exported, setExported] = useState<string | null>(null)
  const [companionMode, setCompanionMode] = useState<CompanionMode>('right')
  const [translateEngine, setTranslateEngine] = useState<TranslateEngine>('bing')

  const results = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return LINES
    return LINES.filter((line) => line.toLowerCase().includes(q))
  }, [query])

  const exportMarkdown = () => {
    downloadFile(
      'glide-notes-demo.md',
      [
        '# Pride and Prejudice · 笔记',
        '',
        '## 高亮',
        '- A lady’s imagination is very rapid…',
        '- …a most convenient distance for the young ladies…',
        '',
        '## 阅读时长',
        '- 2026-12-05 · 48 分钟',
        '- 2026-12-04 · 41 分钟',
        '',
      ].join('\n'),
      'text/markdown;charset=utf-8',
    )
    setExported('Markdown')
  }

  const exportAnki = () => {
    downloadFile(
      'glide-anki-demo.tsv',
      [
        'matrimony\t婚姻；结合\tA lady’s imagination is very rapid; it jumps from admiration to love, from love to matrimony, in a moment.',
        'tempted\t诱使；吸引\tThe young ladies were usually tempted thither three or four times a week.',
      ].join('\n'),
      'text/tab-separated-values;charset=utf-8',
    )
    setExported('Anki TSV')
  }

  return (
    <section className="section details" id="details">
      <div className="page">
        <SectionHead
          no="08"
          label="细节 · Details"
          title={
            <>
              好用，藏在那些
              <br />
              你迟早会注意到的角落。
            </>
          }
          lede="下面这些小东西，是每天读二十页之后才会发现的设计。每一张卡都能动手试一下。"
          aside={
            <div className="details__quick">
              <span className="status-dot" />
              全部来自真实实现
            </div>
          }
        />

        <div className="details__grid">
          <article className="detail-card detail-card--third" data-reveal>
            <header className="detail-card__head">
              <span className="detail-card__icon">
                <Keyboard size={14} strokeWidth={1.7} />
              </span>
              <h3>Alt 悬停，一行释义</h3>
              <span className="detail-card__tag">阅读</span>
            </header>
            <p>不打开面板，不离开这一行。按住 Alt，鼠标扫过去就行。</p>
            <div className="detail-alt">
              <p>
                A lady’s{' '}
                <span className="detail-alt__word" tabIndex={0}>
                  imagination
                  <span className="detail-alt__bubble">
                    <b>imagination</b> 名 · 想象力；想象
                  </span>
                </span>{' '}
                is very rapid…
              </p>
              <span className="detail-alt__hint">
                <kbd className="kbd">Alt</kbd> + 悬停
              </span>
            </div>
          </article>

          <article className="detail-card detail-card--third" data-reveal style={{ '--d': 1 } as CSSProperties}>
            <header className="detail-card__head">
              <span className="detail-card__icon detail-card__icon--jade">
                <GitBranch size={14} strokeWidth={1.7} />
              </span>
              <h3>「再遇见」的虚线下划线</h3>
              <span className="detail-card__tag">复习</span>
            </header>
            <p>后文再遇到正在复习的词，正文会给一条虚线。不是提醒你背，是提醒你「又见面了」。</p>
            <div className="detail-reencounter">
              <p>
                …the young ladies, who were usually{' '}
                <span className="detail-reencounter__word">
                  tempted
                  <span className="detail-reencounter__badge">再遇见 +1</span>
                </span>{' '}
                thither…
              </p>
            </div>
          </article>

          <article className="detail-card detail-card--third" data-reveal style={{ '--d': 2 } as CSSProperties}>
            <header className="detail-card__head">
              <span className="detail-card__icon detail-card__icon--gold">
                <Plus size={14} strokeWidth={1.8} />
              </span>
              <h3>静默收词</h3>
              <span className="detail-card__tag">零打扰</span>
            </header>
            <p>按 A 收词，只在角落闪一下角标。不弹窗，不打断这一页。</p>
            <div className="detail-silent">
              <button
                type="button"
                className="detail-silent__word"
                onClick={() => setSilent((value) => Math.min(3, value + 1))}
              >
                matrimony
                <span>按 A 收入</span>
              </button>
              <span className={`detail-silent__badge${silent > 0 ? ' is-on' : ''}`}>
                <Sparkles size={10} strokeWidth={2} />
                复习 +{silent}
              </span>
              <span className="detail-silent__note">
                {silent === 0 ? '点一下试试' : silent >= 3 ? '已收 3 个 · 不再重复' : '收下了，继续读'}
              </span>
            </div>
          </article>

          <article className="detail-card detail-card--half" data-reveal>
            <header className="detail-card__head">
              <span className="detail-card__icon">
                <Pencil size={14} strokeWidth={1.7} />
              </span>
              <h3>个人释义，比词典更懂你</h3>
              <span className="detail-card__tag">查词</span>
            </header>
            <p>同一个词，你在这一本书里理解的那层意思，可以自己写一条，永远排在词库释义上面。</p>
            <div className="detail-personal">
              <div className="detail-personal__head">
                <b>matrimony</b>
                <span>个人释义</span>
              </div>
              <input
                value={personal}
                onChange={(event) => {
                  setPersonal(event.target.value)
                  setPersonalSaved(false)
                }}
                aria-label="编辑个人释义"
              />
              <button
                type="button"
                onClick={() => setPersonalSaved(true)}
              >
                {personalSaved ? <Check size={12} strokeWidth={2.2} /> : <Pencil size={12} strokeWidth={1.8} />}
                {personalSaved ? '已保存' : '保存这一条'}
              </button>
            </div>
          </article>

          <article className="detail-card detail-card--half" data-reveal style={{ '--d': 1 } as CSSProperties}>
            <header className="detail-card__head">
              <span className="detail-card__icon detail-card__icon--jade">
                <GitBranch size={14} strokeWidth={1.7} />
              </span>
              <h3>同源词，共用一张卡</h3>
              <span className="detail-card__tag">迁移</span>
            </header>
            <p>已经认识 imagine，遇见 imagination 就不该从零开始。词根会提示「可共用一张卡」。</p>
            <div className="detail-cognate">
              <span className="detail-cognate__card">
                <b>imagine</b>
                <small>已掌握</small>
              </span>
              <span className="detail-cognate__line" aria-hidden />
              <span className="detail-cognate__card detail-cognate__card--new">
                <b>imagination</b>
                <small>可共用</small>
              </span>
            </div>
          </article>

          <article className="detail-card detail-card--half" data-reveal>
            <header className="detail-card__head">
              <span className="detail-card__icon detail-card__icon--gold">
                <BookOpen size={14} strokeWidth={1.7} />
              </span>
              <h3>书能开，也能合</h3>
              <span className="detail-card__tag">动效</span>
            </header>
            <p>纸页、墨染、穿页三种开合动画，设置里选一套，开书和合书是同一套的正反放。</p>
            <div className="detail-motions">
              <div className="detail-motion detail-motion--paper">
                <span />
                <b>纸页</b>
              </div>
              <div className="detail-motion detail-motion--ink">
                <span />
                <b>墨染</b>
              </div>
              <div className="detail-motion detail-motion--dive">
                <span />
                <b>穿页</b>
              </div>
            </div>
          </article>

          <article className="detail-card detail-card--half" data-reveal style={{ '--d': 1 } as CSSProperties}>
            <header className="detail-card__head">
              <span className="detail-card__icon">
                <Columns2 size={14} strokeWidth={1.7} />
              </span>
              <h3>单页 / 双页，随窗口变</h3>
              <span className="detail-card__tag">排版</span>
            </header>
            <p>宽屏自动双页摊开，窄屏收回单页；也可以手动锁死。切回来时，位置还停在那一句。</p>
            <div className={`detail-spread${spread ? ' is-double' : ''}`}>
              <div className="detail-spread__page">
                <i />
                <i />
                <i />
                <i />
              </div>
              <div className="detail-spread__page">
                <i />
                <i />
                <i />
                <i />
              </div>
              <button type="button" onClick={() => setSpread((value) => !value)}>
                {spread ? '双页' : '单页'}
                <ArrowRight size={11} strokeWidth={2} />
              </button>
            </div>
          </article>

          <article className="detail-card detail-card--third" data-reveal>
            <header className="detail-card__head">
              <span className="detail-card__icon">
                <Search size={14} strokeWidth={1.7} />
              </span>
              <h3>全文搜索，段落落点</h3>
              <span className="detail-card__tag">搜索</span>
            </header>
            <p>不是只有章节标题。MiniSearch 建到段落，点结果直接落在那一页。</p>
            <div className="detail-search">
              <label>
                <Search size={12} strokeWidth={1.8} />
                <input
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="搜一句…"
                  aria-label="搜索示例文本"
                />
                <span>{results.length} 处</span>
              </label>
              <ul>
                {results.map((line) => (
                  <li key={line}>{line}</li>
                ))}
                {results.length === 0 && <li className="is-empty">没有找到，试试 imagination</li>}
              </ul>
            </div>
          </article>

          <article className="detail-card detail-card--third" data-reveal style={{ '--d': 1 } as CSSProperties}>
            <header className="detail-card__head">
              <span className="detail-card__icon detail-card__icon--gold">
                <Bookmark size={14} strokeWidth={1.7} />
              </span>
              <h3>书签与高亮，六色四样式</h3>
              <span className="detail-card__tag">标记</span>
            </header>
            <p>下划线、底色、波浪、虚线配六种纸感色；高亮与笔记带前后文校验，改字号后仍找得回原位。</p>
            <div className="detail-mark">
              <span className="detail-mark__ribbon" />
              <p>
                A lady’s{' '}
                <span className={`detail-mark__hl detail-mark__hl--${highlightColor}`}>imagination</span> is very
                rapid…
              </p>
              <div className="detail-mark__dots">
                {(['gold', 'jade', 'accent'] as const).map((color) => (
                  <button
                    key={color}
                    type="button"
                    className={`is-${color}${highlightColor === color ? ' is-active' : ''}`}
                    aria-label={`使用${color}高亮`}
                    onClick={() => setHighlightColor(color)}
                  />
                ))}
              </div>
            </div>
          </article>

          <article className="detail-card detail-card--third" data-reveal style={{ '--d': 2 } as CSSProperties}>
            <header className="detail-card__head">
              <span className="detail-card__icon detail-card__icon--jade">
                <FileDown size={14} strokeWidth={1.7} />
              </span>
              <h3>导出 Markdown / Anki</h3>
              <span className="detail-card__tag">带走</span>
            </header>
            <p>笔记、高亮、阅读时长可以单独勾选导出；复习卡有 CSV / TSV / Markdown 三种格式。</p>
            <div className="detail-export">
              <button type="button" onClick={exportMarkdown}>
                <Download size={12} strokeWidth={1.8} />
                Markdown
              </button>
              <button type="button" onClick={exportAnki}>
                <Download size={12} strokeWidth={1.8} />
                Anki TSV
              </button>
              <span>{exported ? `已生成 ${exported} 示例` : '点一下，真的会下载'}</span>
            </div>
          </article>

          <article className="detail-card detail-card--half" data-reveal>
            <header className="detail-card__head">
              <span className="detail-card__icon">
                <Command size={14} strokeWidth={1.7} />
              </span>
              <h3>快捷键，全部可改</h3>
              <span className="detail-card__tag">键盘</span>
            </header>
            <p>翻页、搜索、书签、收词、发音各绑一个键，冲突时会告诉你谁的键被拿走了。</p>
            <div className="detail-keys">
              <div className="detail-keys__row">
                {KEYS.map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    className={`kbd${activeKey === item.key ? ' is-pressed' : ''}`}
                    onMouseEnter={() => setActiveKey(item.key)}
                    onClick={() => setActiveKey(item.key)}
                  >
                    {item.key}
                  </button>
                ))}
              </div>
              <p>
                <b>{KEYS.find((item) => item.key === activeKey)?.label}</b>
                <span> · 设置 → 界面 → 快捷键</span>
              </p>
            </div>
          </article>

          <article className="detail-card detail-card--half" data-reveal style={{ '--d': 1 } as CSSProperties}>
            <header className="detail-card__head">
              <span className="detail-card__icon detail-card__icon--gold">
                <BookOpen size={14} strokeWidth={1.7} />
              </span>
              <h3>18 本公版书，打开就有书读</h3>
              <span className="detail-card__tag">开箱</span>
            </header>
            <p>《傲慢与偏见》《了不起的盖茨比》《变形记》……首次启动自动归入「经典公版书」分组，立刻开读。</p>
            <div className="detail-spines" tabIndex={0}>
              {SPINES.map((title, index) => (
                <span key={title} style={{ '--i': index } as CSSProperties} title={title}>
                  {title}
                </span>
              ))}
            </div>
          </article>

          <article className="detail-card detail-card--half" data-reveal>
            <header className="detail-card__head">
              <span className="detail-card__icon">
                <PanelRight size={14} strokeWidth={1.7} />
              </span>
              <h3>独立伴读窗，磁吸贴边</h3>
              <span className="detail-card__tag">v0.5</span>
            </header>
            <p>查词、翻译与 AI 共用独立外窗，从主窗拖出即可贴合左右边缘跟随移动，拖回主窗即还原。</p>
            <div className="detail-companion">
              <div className={`detail-companion__stage is-${companionMode}`}>
                <span className="detail-companion__main">
                  <b>主阅读窗</b>
                  <i />
                  <i />
                </span>
                <span className="detail-companion__side">
                  <b>伴读窗</b>
                  <small>{companionMode === 'pin' ? '置顶' : '词 / 译 / AI'}</small>
                </span>
              </div>
              <div className="detail-companion__bar">
                {COMPANION_MODES.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className={companionMode === item.id ? 'is-active' : undefined}
                    onClick={() => setCompanionMode(item.id)}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
              <p className="detail-companion__hint">
                {COMPANION_MODES.find((item) => item.id === companionMode)?.hint}
              </p>
            </div>
          </article>

          <article className="detail-card detail-card--half" data-reveal style={{ '--d': 1 } as CSSProperties}>
            <header className="detail-card__head">
              <span className="detail-card__icon detail-card__icon--jade">
                <Languages size={14} strokeWidth={1.7} />
              </span>
              <h3>免 Key 翻译，零门槛开读</h3>
              <span className="detail-card__tag">v0.5</span>
            </header>
            <p>内置国内直连的必应与有道句子翻译，支持自动分块与本地缓存；没配 AI Key 也能点句即译。</p>
            <div className="detail-translate">
              <div className="detail-translate__tabs" role="tablist" aria-label="翻译引擎">
                {TRANSLATE_ENGINES.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    role="tab"
                    aria-selected={translateEngine === item.id}
                    className={translateEngine === item.id ? 'is-active' : undefined}
                    onClick={() => setTranslateEngine(item.id)}
                  >
                    {item.label}
                  </button>
                ))}
                <span className="detail-translate__badge">
                  {TRANSLATE_ENGINES.find((item) => item.id === translateEngine)?.badge}
                </span>
              </div>
              <p className="detail-translate__out">
                {TRANSLATE_ENGINES.find((item) => item.id === translateEngine)?.output}
              </p>
            </div>
          </article>
        </div>
      </div>
    </section>
  )
}
