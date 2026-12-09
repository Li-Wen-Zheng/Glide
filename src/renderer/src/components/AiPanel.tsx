import { useEffect, useRef, useState } from 'react'
import type { MutableRefObject } from 'react'
import { AI_FONT_SIZE_MAX, AI_FONT_SIZE_MIN, type PanelHistoryNavInfo } from '@core/types'
import { clamp } from '@core/utils'
import { formatBinding } from '@core/shortcuts'
import { cleanAiTerm, isAddableEnglishTerm, resolveSourceSentenceForTerm } from '@core/ai/terms'
import { countEntryWords } from '@core/text/cardKind'
import { offsetAtPoint, wordAtOffset } from '../lib/selection'
import { useShortcuts } from '../lib/shortcuts-store'
import {
  AI_FOLLOW_UP_MAX_ROUNDS,
  useAiExplain,
  useAiFollowUp
} from '../lib/use-ai-explain'
import { useQuoteSpeech } from '../lib/use-quote-speech'
import type { QuoteSpeechPhase } from '../lib/use-quote-speech'
import { useTtsSlot } from '../lib/use-tts-slot'
import {
  FLOATING_RESIZE_DIRS,
  useFloatingPanel,
  type DragOutAnchor
} from '../lib/use-floating-panel'
import { Icon } from './Icon'
import AiMarkdownView, { type AiLookupAnchor, type AiReviewTermRequest } from './AiMarkdownView'

/** 弹窗里右键一个单词或选中词组时抛给阅读器的内容：坐标 + 词/词组 + 自动匹配到的文章原句 */
export interface AiWordHit {
  x: number
  y: number
  word: string
  /** 是否为多词词组 */
  isPhrase?: boolean
  /** 自动联动匹配到的文章原句 */
  sentence: string
  hitStart?: number
  hitEnd?: number
}

export interface PanelHistoryControls extends PanelHistoryNavInfo {
  onBack: () => void
  onForward: () => void
}

interface AiPanelProps {
  bookId: string | null
  cfi: string | null
  text: string
  /** 词模式下的那个词 */
  word?: string
  mode?: 'word' | 'passage' | 'translate'
  /** 免费翻译模式下，是否已配置自定义 AI Key（决定是否显示「转 AI 精读」入口） */
  hasAiKey?: boolean
  onSwitchToAi?: () => void
  contextBefore?: string
  contextAfter?: string
  bookTitle?: string
  /** 弹窗正文的字号（px）；按书保存，改完立刻生效 */
  fontSize: number
  onFontSize: (next: number) => void
  /**
   * 弹窗里右键某个单词/选中词组。解释里出现的生词或固定搭配同样值得查一下或加入复习，
   * 查词/加词/朗读的逻辑都在阅读器里，这里负责报位置与自动匹配好的文章原句。
   */
  onWordMenu?: (hit: AiWordHit) => void
  /** 在 AI 解释里点击词/固定搭配的「+ 复习」或拖选词组加入复习 */
  onAddTermToReview?: (req: AiReviewTermRequest) => void
  /** 在 AI 解释里点击「查词」弹出贴词查词小窗 */
  onLookupTerm?: (word: string, sentence: string, anchor?: AiLookupAnchor) => void
  /** 固定在侧边分栏或伴读独立窗时的前后查询历史切换 */
  historyNav?: PanelHistoryControls
  speechRef?: MutableRefObject<{ speakWord: () => void; speakSentence: () => void } | null>
  onClose: () => void
  onOpenSettings: () => void
  /**
   * 大屏右侧固定分栏（item 8）：pinned 时不再是舞台右缘的浮层，
   * 改成占满阅读器右侧 dock 的静态卡片（宽度/高度/位置都由分栏给）。
   */
  pinned?: boolean
  /** 头部「固定到右侧」按钮：窗口 ≥ 1200px 且设置里打开宽屏固定分栏时才传 true */
  pinnable?: boolean
  onTogglePin?: () => void
  /** 是否渲染在独立伴读窗口中 */
  detached?: boolean
  /** 是否允许移出到独立伴读窗口（桌面版为 true，浏览器预览为 false） */
  detachable?: boolean
  onDetach?: () => void
  onDragOutStart?: (anchor: DragOutAnchor) => void
  onDragOutMove?: () => void
  onDragOutEnd?: (commit: boolean) => void
  companionHeaderControls?: React.ReactNode
  onCompanionHeaderPointerDown?: (e: React.PointerEvent<HTMLElement>) => void
  onCompanionHeaderPointerMove?: (e: React.PointerEvent<HTMLElement>) => void
  onCompanionHeaderPointerUp?: (e: React.PointerEvent<HTMLElement>) => void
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
 * 朗读按钮的文案与提示。合成中也允许看提示（按钮此时是禁用的），
 * 失败时把原因塞进 title —— 面板里再挂一条错误条会把解释挤得没地方。
 */
function describeSpeech(
  phase: QuoteSpeechPhase,
  error: string | null,
  replayable: boolean
): { label: string; title: string } {
  if (phase === 'loading') return { label: '正在合成朗读音频', title: '正在合成音频…' }
  if (phase === 'playing') return { label: '暂停朗读', title: '暂停朗读' }
  if (phase === 'paused') return { label: '继续朗读', title: '继续朗读' }
  if (phase === 'error') {
    return { label: '朗读失败，点击重试', title: error ? `朗读失败：${error}（点击重试）` : '朗读失败（点击重试）' }
  }
  if (replayable) return { label: '重播原文', title: '重播原文（不用重新合成）' }
  return { label: '朗读原文', title: '朗读原文' }
}

/** 右键位置 → 英文单词或已选中的英文词组；中文没有分词器，返回 null */
function termUnderPoint(
  x: number,
  y: number,
  container: HTMLElement | null
): { term: string; isPhrase: boolean } | null {
  // 优先认用户刚拖选的英文词或固定搭配
  const sel = window.getSelection()
  if (container && sel && !sel.isCollapsed && sel.rangeCount > 0) {
    const range = sel.getRangeAt(0)
    if (container.contains(range.commonAncestorContainer)) {
      const selected = sel.toString()
      if (isAddableEnglishTerm(selected)) {
        const term = cleanAiTerm(selected)
        return { term, isPhrase: countEntryWords(term) >= 2 }
      }
    }
  }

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
  return { term: word.text, isPhrase: false }
}

const QUOTE_HEIGHT_STORAGE_KEY = 'glide.panel.ai.quote-height'
const QUOTE_MIN_HEIGHT = 48

function readStoredQuoteHeight(): number | null {
  try {
    const raw = localStorage.getItem(QUOTE_HEIGHT_STORAGE_KEY)
    const n = raw ? Number(raw) : NaN
    return Number.isFinite(n) && n >= QUOTE_MIN_HEIGHT ? Math.round(n) : null
  } catch {
    return null
  }
}

export default function AiPanel(props: AiPanelProps): React.JSX.Element {
  const {
    bookId,
    cfi,
    text,
    word,
    mode = 'passage',
    hasAiKey = false,
    onSwitchToAi,
    contextBefore,
    contextAfter,
    bookTitle,
    fontSize,
    onFontSize,
    onWordMenu,
    onAddTermToReview,
    onLookupTerm,
    historyNav,
    speechRef,
    onClose,
    onOpenSettings,
    pinned = false,
    pinnable = false,
    onTogglePin,
    detached = false,
    detachable = false,
    onDetach,
    onDragOutStart,
    onDragOutMove,
    onDragOutEnd,
    companionHeaderControls,
    onCompanionHeaderPointerDown,
    onCompanionHeaderPointerMove,
    onCompanionHeaderPointerUp
  } = props

  const sceneRef = useRef<HTMLDivElement | null>(null)
  const panelRef = useRef<HTMLElement | null>(null)
  const quoteWrapRef = useRef<HTMLDivElement | null>(null)
  const quoteSelectionRef = useRef<HTMLDivElement | null>(null)
  const [quotePill, setQuotePill] = useState<{
    term: string
    left: number
    top: number
    below: boolean
    clientX: number
    clientY: number
  } | null>(null)
  const [quoteMaxHeight, setQuoteMaxHeight] = useState<number | null>(readStoredQuoteHeight)
  const quoteMaxHeightRef = useRef<number | null>(quoteMaxHeight)
  quoteMaxHeightRef.current = quoteMaxHeight
  const [quoteResizing, setQuoteResizing] = useState(false)
  const quoteResizeRef = useRef<{
    pointerId: number
    startY: number
    startHeight: number
    maxHeight: number
  } | null>(null)

  const onQuoteResizePointerDown = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (event.pointerType === 'mouse' && event.button !== 0) return
    const selEl = quoteSelectionRef.current
    const panelEl = panelRef.current
    if (!selEl || !panelEl) return
    event.preventDefault()
    event.stopPropagation()
    try {
      event.currentTarget.setPointerCapture(event.pointerId)
    } catch {
      // ignore
    }
    const startHeight = Math.round(selEl.getBoundingClientRect().height)
    const panelHeight = panelEl.getBoundingClientRect().height
    const maxHeight = Math.max(QUOTE_MIN_HEIGHT + 40, Math.floor(panelHeight * 0.65))
    quoteResizeRef.current = {
      pointerId: event.pointerId,
      startY: event.clientY,
      startHeight,
      maxHeight
    }
    setQuoteResizing(true)
  }

  const onQuoteResizePointerMove = (event: React.PointerEvent<HTMLDivElement>): void => {
    const session = quoteResizeRef.current
    if (!session || event.pointerId !== session.pointerId) return
    const next = Math.round(
      clamp(session.startHeight + (event.clientY - session.startY), QUOTE_MIN_HEIGHT, session.maxHeight)
    )
    setQuoteMaxHeight(next)
  }

  const onQuoteResizePointerUp = (event: React.PointerEvent<HTMLDivElement>): void => {
    const session = quoteResizeRef.current
    if (!session || event.pointerId !== session.pointerId) return
    quoteResizeRef.current = null
    setQuoteResizing(false)
    try {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId)
      }
    } catch {
      // ignore
    }
    if (quoteMaxHeightRef.current !== null) {
      try {
        localStorage.setItem(QUOTE_HEIGHT_STORAGE_KEY, String(quoteMaxHeightRef.current))
      } catch {
        // ignore
      }
    }
  }

  const resetQuoteHeight = (): void => {
    setQuoteMaxHeight(null)
    try {
      localStorage.removeItem(QUOTE_HEIGHT_STORAGE_KEY)
    } catch {
      // ignore
    }
  }
  const {
    pos,
    customSize,
    dragging,
    draggingOut,
    interacting,
    onHeaderPointerDown,
    onResizePointerDown,
    onDragPointerMove,
    onDragPointerUp
  } = useFloatingPanel({
    sceneRef,
    pinned,
    disabled: detached,
    placement: 'right-edge',
    minWidth: 300,
    defaultWidth: 440,
    storageKey: 'glide.panel.ai.size',
    canDragOut: Boolean(detachable && onDragOutStart),
    onDragOutStart,
    onDragOutMove,
    onDragOutEnd
  })

  const [nonce, setNonce] = useState(0)
  const [copied, setCopied] = useState(false)
  const [fontMenuOpen, setFontMenuOpen] = useState(false)
  const fontWrapRef = useRef<HTMLDivElement | null>(null)
  /** 独立伴读窗内的右键快捷菜单（主窗口走 Reader 的 SelectionMenu，外窗自备轻量菜单） */
  const [localMenu, setLocalMenu] = useState<{
    x: number
    y: number
    clientX: number
    clientY: number
    term: string
    sentence: string
    hitStart: number
    hitEnd: number
  } | null>(null)
  const localMenuRef = useRef<HTMLDivElement | null>(null)
  /**
   * 整句模式的快捷指令：backboneKey = 点「拆分句子主干」时那张卡片的身份。
   *
   * 这里不存 boolean 而存「属于哪张卡片」：选区/模式一变，旧 key 立刻不等于新 key，
   * instruction 当帧就回到普通解释——否则首次渲染会先用旧 backbone 给新选区发一次请求，
   * 随后重置 effect 才改回来（多发一次调用、旧请求也可能来不及 cancel，R2-F2）。
   */
  const [backboneKey, setBackboneKey] = useState<string | null>(null)
  /** 追问草稿：Enter 发送，发出去就清空 */
  const [followUpDraft, setFollowUpDraft] = useState('')
  /** 解释请求的身份：与 useAiExplain 的依赖一一对应；主干开关只对同一个 key 生效 */
  const selectionKey = JSON.stringify([
    bookId,
    cfi,
    text,
    word ?? null,
    mode,
    contextBefore ?? null,
    contextAfter ?? null,
    bookTitle ?? null
  ])
  const backbone = backboneKey === selectionKey
  const bodyRef = useRef<HTMLDivElement | null>(null)
  const shortcuts = useShortcuts()
  /** 原文朗读：面板一开就和解释并行合成，按钮负责暂停 / 继续 / 重播 */
  const speech = useQuoteSpeech(text, mode === 'word' ? 'word' : 'selection')
  const wordAudio = useTtsSlot(mode === 'word' ? (word?.trim() ?? '') : '', 'word', 'ai-word')
  const speechActionsRef = useRef({
    speakWord: () => {},
    speakSentence: () => {}
  })
  speechActionsRef.current = {
    speakWord: () => {
      if (mode === 'word' && word?.trim()) {
        wordAudio.toggle()
        return
      }
      if (text.trim() && !text.trim().includes(' ')) {
        speech.toggle()
      }
    },
    speakSentence: () => {
      if (text.trim()) speech.toggle()
    }
  }
  useEffect(() => {
    if (!speechRef) return
    speechRef.current = {
      speakWord: () => speechActionsRef.current.speakWord(),
      speakSentence: () => speechActionsRef.current.speakSentence()
    }
    return () => {
      if (speechRef) speechRef.current = null
    }
  }, [speechRef])
  const isTranslate = mode === 'translate'
  const bypassNextTranslateRef = useRef(false)
  const [translateState, setTranslateState] = useState<{
    phase: 'loading' | 'done' | 'error'
    text: string
    providerLabel?: string
    fromCache?: boolean
    latencyMs?: number
    error?: string
  }>({ phase: 'loading', text: '' })

  useEffect(() => {
    if (!isTranslate) return
    let cancelled = false
    const bypassCache = bypassNextTranslateRef.current
    bypassNextTranslateRef.current = false
    setTranslateState({ phase: 'loading', text: '' })
    void (async () => {
      try {
        const res = await window.api.translate.sentence({
          text,
          bookId,
          cfi,
          bypassCache
        })
        if (cancelled) return
        if (res.ok && res.translation) {
          setTranslateState({
            phase: 'done',
            text: res.translation,
            providerLabel: res.providerLabel,
            fromCache: res.fromCache,
            latencyMs: res.latencyMs
          })
        } else {
          setTranslateState({
            phase: 'error',
            text: '',
            providerLabel: res.providerLabel,
            error: res.message || '免费翻译暂时不可用'
          })
        }
      } catch (err) {
        if (cancelled) return
        setTranslateState({
          phase: 'error',
          text: '',
          error: err instanceof Error ? err.message : '免费翻译请求失败'
        })
      }
    })()
    return () => {
      cancelled = true
    }
  }, [isTranslate, text, bookId, cfi, nonce])

  const aiResult = useAiExplain(
    isTranslate
      ? null
      : {
          bookId,
          cfi,
          text,
          word,
          mode,
          contextBefore,
          contextAfter,
          bookTitle,
          instruction: backbone ? 'backbone' : undefined
        },
    nonce
  )

  /**
   * 追问（1–2 轮）。与首轮解释共用同一个接口与流式通道，
   * 但状态是独立的：追问的答案接在首轮回答后面，不能把首轮顶掉。
   */
  const followUp = useAiFollowUp({
    bookId,
    cfi,
    text,
    word,
    mode: isTranslate ? 'passage' : mode,
    contextBefore,
    contextAfter,
    bookTitle
  })

  const phase = isTranslate ? translateState.phase : aiResult.phase
  const content = isTranslate ? translateState.text : aiResult.content
  const error = isTranslate ? (translateState.error ?? null) : aiResult.error
  const reasoningChars = isTranslate ? 0 : aiResult.reasoningChars
  const meta = isTranslate
    ? {
        model: translateState.providerLabel || '免 Key 翻译',
        fromCache: translateState.fromCache,
        latencyMs: translateState.latencyMs,
        outputTokens: undefined,
        aborted: false
      }
    : aiResult.meta
  const busy = isTranslate ? translateState.phase === 'loading' : aiResult.busy
  const stop = aiResult.stop

  // 换了选区 / 换了模式 = 换了一张卡片：追问历史、主干开关、复制提示全部归零
  useEffect(() => {
    setCopied(false)
    setBackboneKey(null)
    setFollowUpDraft('')
    setLocalMenu(null)
    setQuotePill(null)
    followUp.reset()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reset 只读写 ref，不必进依赖
  }, [bookId, cfi, text, word, mode, contextBefore, contextAfter, bookTitle])

  useEffect(() => {
    if (!quotePill) return
    const dismiss = (): void => setQuotePill(null)
    const onSelectionChange = (): void => {
      const sel = window.getSelection()
      if (!sel || sel.isCollapsed) setQuotePill(null)
    }
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        window.getSelection()?.removeAllRanges()
        setQuotePill(null)
      }
    }
    document.addEventListener('selectionchange', onSelectionChange)
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('scroll', dismiss, true)
    return () => {
      document.removeEventListener('selectionchange', onSelectionChange)
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('scroll', dismiss, true)
    }
  }, [quotePill])

  const handleQuoteMouseUp = (): void => {
    if (!onAddTermToReview && !onLookupTerm) {
      setQuotePill(null)
      return
    }
    const wrap = quoteWrapRef.current
    const selBox = quoteSelectionRef.current
    const sel = window.getSelection()
    if (!wrap || !selBox || !sel || sel.isCollapsed || sel.rangeCount === 0) {
      setQuotePill(null)
      return
    }
    const range = sel.getRangeAt(0)
    if (!selBox.contains(range.commonAncestorContainer)) {
      setQuotePill(null)
      return
    }
    const rawText = sel.toString()
    if (!isAddableEnglishTerm(rawText)) {
      setQuotePill(null)
      return
    }
    const term = cleanAiTerm(rawText)
    const rect = range.getBoundingClientRect()
    const wrapRect = wrap.getBoundingClientRect()
    if (!rect.width && !rect.height) {
      setQuotePill(null)
      return
    }
    const centerX = rect.left - wrapRect.left + rect.width / 2
    const topY = rect.top - wrapRect.top
    const below = topY < 32
    const clampedLeft = Math.max(72, Math.min(Math.max(72, wrapRect.width - 72), centerX))
    setQuotePill({
      term,
      left: Math.round(clampedLeft),
      top: Math.round(below ? rect.bottom - wrapRect.top : topY),
      below,
      clientX: Math.round(rect.left + rect.width / 2),
      clientY: Math.round(rect.bottom)
    })
  }

  useEffect(() => {
    if (!localMenu) return
    const onPointerDown = (e: MouseEvent): void => {
      if (localMenuRef.current?.contains(e.target as Node)) return
      setLocalMenu(null)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        setLocalMenu(null)
      }
    }
    window.addEventListener('mousedown', onPointerDown, true)
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('mousedown', onPointerDown, true)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [localMenu])

  // 重新生成（含「拆分句子主干」触发的重跑）清追问与「已复制」标签，不动当前模式
  useEffect(() => {
    setCopied(false)
    setFollowUpDraft('')
    followUp.reset()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 同上
  }, [nonce])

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

  /**
   * 追问：Enter 发送。首轮解释完成后才有输入行；
   * 问满 {@link AI_FOLLOW_UP_MAX_ROUNDS} 轮或正在回答时输入框禁用（不弹提示、不报错）。
   */
  const canAsk = !isTranslate && phase === 'done' && !followUp.busy && !followUp.full
  const askFollowUp = (event: React.FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    const question = followUpDraft.trim()
    if (!question || !canAsk) return
    followUp.ask(question)
    setFollowUpDraft('')
    // 新的一问一答落在内容末尾：滚到底让人看见。不用 smooth，reduced-motion 下行为一致。
    requestAnimationFrame(() => {
      const body = bodyRef.current
      if (body) body.scrollTop = body.scrollHeight
    })
  }

  /** 只有最后一轮能重试：更早轮次的回答已经被后续轮次带进 history（R2-F1） */
  const canRetryTurn = (index: number): boolean => index === followUp.turns.length - 1

  /**
   * 「拆分句子主干」：用 instruction=backbone 重跑（模板 id 独立，缓存也独立）。
   * 「重新生成」则回到普通整句解释——两条入口共用 nonce，靠 backboneKey 区分。
   */
  const runBackbone = (): void => {
    setBackboneKey(selectionKey)
    setNonce((n) => n + 1)
  }
  const regenerate = (): void => {
    if (isTranslate) {
      bypassNextTranslateRef.current = true
    } else {
      setBackboneKey(null)
    }
    setNonce((n) => n + 1)
  }

  const speak = describeSpeech(speech.phase, speech.error, speech.replayable)
  const speakBinding =
    mode === 'word' && !text.trim().includes(' ')
      ? shortcuts.reviewSpeakWord
      : shortcuts.reviewSpeakSentence
  const speakKey = speakBinding ? formatBinding(speakBinding) : null
  const speakTitle = speakKey ? `${speak.title}（${speakKey}）` : speak.title
  const speakClass = [
    'ai-panel__speak',
    speech.phase === 'playing' ? 'is-active' : '',
    speech.phase === 'error' ? 'is-error' : ''
  ]
    .filter(Boolean)
    .join(' ')

  /** 字号每点一下存一次（阅读器那边按书落库 + 250ms 节流） */
  const changeFont = (delta: number): void => {
    const next = Math.max(AI_FONT_SIZE_MIN, Math.min(AI_FONT_SIZE_MAX, fontSize + delta))
    if (next !== fontSize) onFontSize(next)
  }

  useEffect(() => {
    if (!fontMenuOpen) return
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target as Node | null
      if (fontWrapRef.current && target && fontWrapRef.current.contains(target)) return
      setFontMenuOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        setFontMenuOpen(false)
      }
    }
    window.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [fontMenuOpen])

  /**
   * 右键取词 / 取词组。自动把词条联动匹配到本次查询的文章原句（而非 AI 解释 Markdown 行）；
   * 主窗口交给阅读器 SelectionMenu，独立伴读窗则在面板内弹出轻量菜单（支持加入复习 / 查词 / 复制）。
   */
  const handleContextMenu = (event: React.MouseEvent<HTMLElement>): void => {
    if (!onWordMenu && !onAddTermToReview && !onLookupTerm) return
    const picked = termUnderPoint(event.clientX, event.clientY, panelRef.current)
    if (!picked) return
    const resolved = resolveSourceSentenceForTerm(picked.term, text, {
      contextBefore,
      contextAfter
    })
    event.preventDefault()

    if (detached) {
      const panelRect = panelRef.current?.getBoundingClientRect()
      const relX = panelRect ? event.clientX - panelRect.left : event.clientX
      const relY = panelRect ? event.clientY - panelRect.top : event.clientY
      const maxX = Math.max(8, (panelRect?.width ?? 320) - 148)
      const maxY = Math.max(8, (panelRect?.height ?? 320) - 112)
      setLocalMenu({
        x: Math.max(8, Math.min(maxX, Math.round(relX))),
        y: Math.max(8, Math.min(maxY, Math.round(relY))),
        clientX: Math.round(event.clientX),
        clientY: Math.round(event.clientY),
        term: picked.term,
        sentence: resolved.sentence,
        hitStart: resolved.hitStart,
        hitEnd: resolved.hitEnd
      })
      return
    }

    onWordMenu?.({
      x: event.clientX,
      y: event.clientY,
      word: picked.term,
      isPhrase: picked.isPhrase,
      sentence: resolved.sentence,
      hitStart: resolved.hitStart,
      hitEnd: resolved.hitEnd
    })
  }

  const showHistoryNav = Boolean((pinned || detached) && historyNav)

  const handlePanelMouseUp = (event: React.MouseEvent<HTMLElement>): void => {
    if (!showHistoryNav || !historyNav) return
    if (event.button === 3 && historyNav.canBack) {
      event.preventDefault()
      historyNav.onBack()
    } else if (event.button === 4 && historyNav.canForward) {
      event.preventDefault()
      historyNav.onForward()
    }
  }

  const headerPointerDown = detached ? onCompanionHeaderPointerDown : onHeaderPointerDown
  const headerPointerMove = detached ? onCompanionHeaderPointerMove : onDragPointerMove
  const headerPointerUp = detached ? onCompanionHeaderPointerUp : onDragPointerUp

  return (
    <div
      ref={sceneRef}
      className={`ai-panel-scene${interacting ? ' is-interacting' : ''}${
        pinned ? ' ai-panel-scene--pinned' : ''
      }${detached ? ' ai-panel-scene--detached' : ''}${
        draggingOut ? ' is-dragging-out' : ''
      }`}
      data-pinned={pinned ? 'true' : 'false'}
      data-detached={detached ? 'true' : 'false'}
      style={
        pinned || detached
          ? undefined
          : {
              left: pos?.left ?? 0,
              top: pos?.top ?? 0,
              width: customSize ? `${customSize.width}px` : undefined,
              height: customSize?.height ? `${customSize.height}px` : undefined,
              visibility: pos ? 'visible' : 'hidden'
            }
      }
    >
      <aside
        ref={panelRef}
        className={`ai-panel${pinned ? ' ai-panel--pinned' : ''}${
          detached ? ' ai-panel--detached' : ''
        }${interacting || quoteResizing ? ' is-interacting' : ''}`}
        data-pinned={pinned ? 'true' : 'false'}
        data-detached={detached ? 'true' : 'false'}
        style={{ '--ai-fs': `${fontSize}px` } as React.CSSProperties}
        onContextMenu={handleContextMenu}
        onMouseUp={handlePanelMouseUp}
      >
        <header
          className={`ai-panel__header${dragging ? ' is-dragging' : ''}${
            pinned && detachable ? ' is-drag-out-ready' : ''
          }`}
          onPointerDown={headerPointerDown}
          onPointerMove={headerPointerMove}
          onPointerUp={headerPointerUp}
          onPointerCancel={headerPointerUp}
          title={
            detached
              ? '拖动可移动窗口；拖近主窗口左右边缘可吸附，拖入主窗口内可收回'
              : pinned
                ? detachable
                  ? '已固定到右侧分栏；按住拖出窗口外可变为独立小窗'
                  : '已固定到右侧分栏'
                : detachable
                  ? '拖动可移动；拖出窗口外可变为独立小窗'
                  : '拖动可移动面板，边缘可调节宽度'
          }
        >
          <span className="ai-panel__glyph" aria-hidden="true">
            <Icon name="sparkles" size={14} />
          </span>
          <span className="ai-panel__title">
            {mode === 'translate' ? '句子翻译' : mode === 'word' ? 'AI 词义' : 'AI 精读'}
          </span>
          {showHistoryNav && historyNav && (
            <div
              className="ai-panel__history"
              role="group"
              aria-label="查询历史前后切换"
              onPointerDown={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                className="ai-panel__history-btn"
                data-panel-history="back"
                disabled={!historyNav.canBack}
                onClick={historyNav.onBack}
                title={
                  historyNav.canBack
                    ? `上一条：${historyNav.backLabel ?? ''}（Alt+←）`
                    : '没有更早的查询记录'
                }
                aria-label="上一条查询记录"
              >
                <Icon name="chevron-left" size={13} />
              </button>
              <button
                type="button"
                className="ai-panel__history-btn"
                data-panel-history="forward"
                disabled={!historyNav.canForward}
                onClick={historyNav.onForward}
                title={
                  historyNav.canForward
                    ? `下一条：${historyNav.forwardLabel ?? ''}（Alt+→）`
                    : '已是最新一条'
                }
                aria-label="下一条查询记录"
              >
                <Icon name="chevron-right" size={13} />
              </button>
            </div>
          )}
          <div className="ai-panel__right">
            {detached && companionHeaderControls}
            {!detached && detachable && onDetach && (
              <button
                type="button"
                className="ai-panel__tool-btn"
                onClick={onDetach}
                data-companion-detach
                title="移出为独立小窗（可吸附边缘或固定屏幕）"
                aria-label="移出为独立小窗"
              >
                <Icon name="pop-out" size={13} />
              </button>
            )}
            {/* 宽屏固定分栏：把这张卡片停靠到正文右侧（同一时间只停靠一个面板） */}
            {!detached && pinnable && onTogglePin && (
              <button
                type="button"
                className={`ai-panel__pin${pinned ? ' is-active' : ''}`}
                onClick={onTogglePin}
                data-pin-toggle={pinned ? 'unpin' : 'pin'}
                aria-pressed={pinned}
                title={pinned ? '取消固定，回到浮层' : '固定到右侧分栏（宽屏）'}
              >
                {pinned ? '取消固定' : '固定到右侧'}
              </button>
            )}
            <div
              className="ai-panel__font-wrap"
              ref={fontWrapRef}
              onPointerDown={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                className={`ai-panel__tool-btn ai-panel__font-trigger${fontMenuOpen ? ' is-active' : ''}`}
                onClick={() => setFontMenuOpen((open) => !open)}
                aria-expanded={fontMenuOpen}
                aria-label="调整字号"
                title={`调整解释字号（当前 ${fontSize}px）`}
              >
                Aa
              </button>
              <div
                className={`ai-panel__font-popover${fontMenuOpen ? ' is-open' : ''}`}
                role="group"
                aria-label="解释字号"
                aria-hidden={!fontMenuOpen}
              >
                <div className="ai-panel__font">
                  <button
                    type="button"
                    className="ai-panel__font-btn"
                    tabIndex={fontMenuOpen ? 0 : -1}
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
                    type="button"
                    className="ai-panel__font-btn"
                    tabIndex={fontMenuOpen ? 0 : -1}
                    onClick={() => changeFont(1)}
                    disabled={fontSize >= AI_FONT_SIZE_MAX}
                    title="字号增大"
                    aria-label="字号增大"
                  >
                    A+
                  </button>
                </div>
              </div>
            </div>
            <button
              type="button"
              className="btn btn--ghost btn--small ai-panel__close"
              onClick={onClose}
              title="关闭（Esc）"
              aria-label="关闭"
            >
              <Icon name="close" size={14} />
              <span className="ai-panel__sr-only">关闭</span>
            </button>
          </div>
        </header>

      {/* 顶部固定区：答案里不再复述原文，原文只在这里展示一次；右侧直接提供原文朗读与快捷键提示 */}
      <div className="ai-panel__quote" ref={quoteWrapRef}>
        <div className="ai-panel__quote-head">
          <span className="ai-panel__quote-label">原文</span>
          <button
            type="button"
            className={speakClass}
            onClick={speech.toggle}
            disabled={!text.trim() || speech.phase === 'loading'}
            title={speakTitle}
            aria-label={speak.label}
          >
            {speech.phase === 'loading' ? (
              <span className="ai-panel__speak-spin" aria-hidden="true" />
            ) : (
              <Icon name={speech.phase === 'playing' ? 'pause' : 'speaker'} size={13} />
            )}
            <span className="ai-panel__speak-text">
              {speech.phase === 'playing'
                ? '暂停'
                : speech.phase === 'paused'
                  ? '继续'
                  : '朗读'}
            </span>
            {speakKey && <kbd className="ai-panel__speak-kbd">{speakKey}</kbd>}
          </button>
        </div>
        <div
          ref={quoteSelectionRef}
          className="ai-panel__selection"
          style={quoteMaxHeight !== null ? { maxHeight: `${quoteMaxHeight}px` } : undefined}
          title={text}
          onMouseUp={handleQuoteMouseUp}
        >
          {text}
        </div>
        {quotePill && (
          <div
            className={`ai-selection-bar${quotePill.below ? ' ai-selection-bar--below' : ''}`}
            role="toolbar"
            aria-label="选中原文词条操作"
            style={{
              left: `${quotePill.left}px`,
              top: `${quotePill.top}px`
            }}
            onMouseDown={(e) => {
              e.preventDefault()
              e.stopPropagation()
            }}
          >
            {onAddTermToReview && (
              <button
                type="button"
                className="ai-selection-bar__btn ai-selection-bar__btn--primary"
                onClick={() => {
                  const resolved = resolveSourceSentenceForTerm(quotePill.term, text, {
                    contextBefore,
                    contextAfter
                  })
                  onAddTermToReview({
                    term: quotePill.term,
                    gloss: '',
                    sentence: resolved.sentence,
                    hitStart: resolved.hitStart,
                    hitEnd: resolved.hitEnd,
                    cfi,
                    contextBefore,
                    contextAfter
                  })
                  window.getSelection()?.removeAllRanges()
                  setQuotePill(null)
                }}
                title={`将「${quotePill.term}」加入复习（自动联动文章原句）`}
              >
                <Icon name="plus" size={11} />
                加入复习
              </button>
            )}
            {onLookupTerm && (
              <button
                type="button"
                className="ai-selection-bar__btn"
                onClick={() => {
                  const resolved = resolveSourceSentenceForTerm(quotePill.term, text, {
                    contextBefore,
                    contextAfter
                  })
                  onLookupTerm(quotePill.term, resolved.sentence, {
                    x: quotePill.clientX,
                    y: quotePill.clientY
                  })
                  window.getSelection()?.removeAllRanges()
                  setQuotePill(null)
                }}
                title={`查词：${quotePill.term}`}
              >
                <Icon name="dict" size={11} />
                查词
              </button>
            )}
          </div>
        )}
        <div
          className={`ai-panel__quote-resizer${quoteResizing ? ' is-dragging' : ''}`}
          role="separator"
          aria-orientation="horizontal"
          aria-label="上下拖动调整原文区高度"
          title="上下拖动调整原文区高度，双击恢复默认"
          onPointerDown={onQuoteResizePointerDown}
          onPointerMove={onQuoteResizePointerMove}
          onPointerUp={onQuoteResizePointerUp}
          onPointerCancel={onQuoteResizePointerUp}
          onDoubleClick={resetQuoteHeight}
        />
      </div>

      <div className="ai-panel__body" ref={bodyRef}>
        {phase === 'error' ? (
          <div className="ai-error">
            <p className="ai-error__title">{isTranslate ? '翻译失败' : '解释失败'}</p>
            <p className="ai-error__message">{error}</p>
            <div className="ai-error__actions">
              {(isTranslate ||
                error?.includes('API Key') ||
                /HTTP (400|401|402|403|404)/.test(error ?? '')) && (
                <button className="btn btn--small" onClick={onOpenSettings}>
                  {isTranslate ? '去模型设置' : error?.includes('API Key') ? '去设置 Key' : '去模型设置'}
                </button>
              )}
              {isTranslate && hasAiKey && onSwitchToAi && (
                <button className="btn btn--small" onClick={onSwitchToAi}>
                  改用 AI 精读
                </button>
              )}
              <button className="btn btn--small" onClick={() => setNonce((n) => n + 1)}>
                重试
              </button>
            </div>
          </div>
        ) : (
          <>
            {(phase === 'loading' || phase === 'preparing' || phase === 'reasoning') && !content && (
              <div className="ai-thinking">
                <span className="ai-thinking__orb" aria-hidden="true">
                  <Icon name="sparkles" size={14} />
                </span>
                <span className="ai-thinking__label">
                  {isTranslate
                    ? '正在翻译…'
                    : phase === 'reasoning'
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

            {content &&
              (isTranslate ? (
                <div className="ai-markdown">
                  <blockquote>
                    {content.split(/\r?\n/).map((line, i) => (
                      <p key={i}>{line || '\u00a0'}</p>
                    ))}
                  </blockquote>
                </div>
              ) : (
                <AiMarkdownView
                  content={content}
                  streaming={phase === 'streaming'}
                  sourceText={text}
                  cfi={cfi}
                  contextBefore={contextBefore}
                  contextAfter={contextAfter}
                  onAddTermToReview={onAddTermToReview}
                  onLookupTerm={onLookupTerm}
                />
              ))}

            {/*
             * 追问的问答块：接在首轮解释后面，同一张卡片里往下排。
             * 问句单独一行（可回看自己问过什么），答句复用 .ai-markdown 的排版，
             * 所以右键取词、复制、字号都跟主答案一致。
             */}
            {followUp.turns.length > 0 && (
              <div className="ai-followup">
                {followUp.turns.map((turn, index) => (
                  <div className="ai-followup__turn" key={`${index}-${turn.question}`}>
                    <p className="ai-followup__ask">
                      <span className="ai-followup__tag">问</span>
                      <span className="ai-followup__question">{turn.question}</span>
                    </p>
                    <div className="ai-followup__answer">
                      <span className="ai-followup__tag ai-followup__tag--answer">答</span>
                      <div className="ai-followup__content">
                        {turn.phase === 'error' ? (
                          <p className="ai-followup__error">
                            <span className="ai-followup__error-text">
                              {turn.error || '这次追问没有成功'}
                            </span>
                            {turn.error?.includes('API Key') && (
                              <button className="btn btn--small" onClick={onOpenSettings}>
                                去设置 Key
                              </button>
                            )}
                            {canRetryTurn(index) && (
                              <button
                                className="btn btn--small"
                                onClick={() => followUp.retry(index)}
                              >
                                重试
                              </button>
                            )}
                          </p>
                        ) : turn.content ? (
                          <>
                            <AiMarkdownView
                              content={turn.content}
                              streaming={turn.phase === 'streaming'}
                              sourceText={text}
                              cfi={cfi}
                              contextBefore={contextBefore}
                              contextAfter={contextAfter}
                              onAddTermToReview={onAddTermToReview}
                              onLookupTerm={onLookupTerm}
                            />
                            {turn.phase === 'aborted' && (
                              <p className="ai-followup__pending">
                                已停止
                                {canRetryTurn(index) && (
                                  <button
                                    className="ai-followup__retry"
                                    onClick={() => followUp.retry(index)}
                                  >
                                    重试
                                  </button>
                                )}
                              </p>
                            )}
                          </>
                        ) : (
                          <p className="ai-followup__pending">
                            {turn.phase === 'streaming'
                              ? '正在回答…'
                              : turn.phase === 'aborted'
                                ? '已停止'
                                : '没有收到回答'}
                            {turn.phase === 'aborted' && canRetryTurn(index) && (
                              <button
                                className="ai-followup__retry"
                                onClick={() => followUp.retry(index)}
                              >
                                重试
                              </button>
                            )}
                          </p>
                        )}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </div>

      {/* 追问输入行：首轮解释完成后才出现；免费机器翻译模式不支持多轮追问 */}
      {!isTranslate && phase === 'done' && (
        <form className="ai-panel__ask" onSubmit={askFollowUp}>
          <input
            className="ai-panel__ask-input"
            value={followUpDraft}
            onChange={(event) => setFollowUpDraft(event.target.value)}
            onKeyDown={(event) => {
              // 中文输入法用 Enter 选词时不能当成"发送"
              if (event.key === 'Enter' && event.nativeEvent.isComposing) event.preventDefault()
            }}
            placeholder={
              followUp.full
                ? `已问满 ${AI_FOLLOW_UP_MAX_ROUNDS} 轮，重新划词可以继续追问`
                : followUp.busy
                  ? '正在回答…'
                  : '追问这张卡片，Enter 发送'
            }
            disabled={!canAsk}
            maxLength={200}
            aria-label="追问这张解释卡片"
          />
          <span className="ai-panel__ask-hint">
            {followUp.busy
              ? '回答中'
              : followUp.full
                ? `已满 ${AI_FOLLOW_UP_MAX_ROUNDS} 轮`
                : `${followUp.turns.length}/${AI_FOLLOW_UP_MAX_ROUNDS} 轮`}
          </span>
          <button
            type="submit"
            className="btn btn--small"
            disabled={!canAsk || !followUpDraft.trim()}
          >
            追问
          </button>
        </form>
      )}

      <footer className="ai-panel__footer">
        <span className="ai-panel__meta" title={meta.model || undefined}>
          {isTranslate && phase === 'loading' && '正在翻译…'}
          {!isTranslate && backbone && '主干拆解 · '}
          {meta.model && `${meta.model}${meta.fromCache || typeof meta.latencyMs === 'number' || meta.outputTokens ? ' · ' : ''}`}
          {meta.fromCache && '来自缓存'}
          {meta.fromCache && meta.outputTokens ? ' · ' : ''}
          {typeof meta.latencyMs === 'number' && !meta.fromCache && `${(meta.latencyMs / 1000).toFixed(1)}s${meta.outputTokens ? ' · ' : ''}`}
          {meta.outputTokens ? `${meta.outputTokens} tokens` : ''}
          {meta.aborted ? ' · 已取消' : ''}
        </span>
        <div className="ai-panel__actions">
          {followUp.busy ? (
            <button className="btn btn--small" onClick={followUp.stop}>
              停止
            </button>
          ) : !isTranslate && busy ? (
            <button className="btn btn--small" onClick={stop}>
              停止
            </button>
          ) : !busy ? (
            isTranslate ? (
              <>
                {hasAiKey && onSwitchToAi && (
                  <button
                    className="btn btn--small"
                    onClick={onSwitchToAi}
                    title="改用已配置的 AI 模型做整句精读"
                  >
                    AI 精读
                  </button>
                )}
                <button className="btn btn--small" onClick={regenerate}>
                  重新翻译
                </button>
              </>
            ) : (
              <>
                {mode === 'passage' && (
                  <button
                    className={`btn btn--small${backbone ? ' is-active' : ''}`}
                    onClick={runBackbone}
                    title={
                      backbone
                        ? '当前显示的是主干拆解；点「重新生成」回到整句解析'
                        : '只给主干（主谓宾 / 表语）与从句修饰关系'
                    }
                  >
                    拆分句子主干
                  </button>
                )}
                <button className="btn btn--small" onClick={regenerate}>
                  重新生成
                </button>
              </>
            )
          ) : null}
          <button className="btn btn--small" onClick={() => void copy()} disabled={!content}>
            {copied ? '已复制' : '复制'}
          </button>
        </div>
      </footer>

      {localMenu && (
        <div
          ref={localMenuRef}
          className="ai-local-menu"
          role="menu"
          style={{ left: `${localMenu.x}px`, top: `${localMenu.y}px` }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <div className="ai-local-menu__head" title={localMenu.term}>
            {localMenu.term}
          </div>
          {onAddTermToReview && (
            <button
              type="button"
              className="ai-local-menu__item"
              role="menuitem"
              onClick={() => {
                onAddTermToReview({
                  term: localMenu.term,
                  gloss: '',
                  sentence: localMenu.sentence,
                  hitStart: localMenu.hitStart,
                  hitEnd: localMenu.hitEnd,
                  cfi,
                  contextBefore,
                  contextAfter
                })
                setLocalMenu(null)
              }}
            >
              <Icon name="check" size={13} />
              加入复习
            </button>
          )}
          {onLookupTerm && (
            <button
              type="button"
              className="ai-local-menu__item"
              role="menuitem"
              onClick={() => {
                onLookupTerm(localMenu.term, localMenu.sentence, {
                  x: localMenu.clientX,
                  y: localMenu.clientY
                })
                setLocalMenu(null)
              }}
            >
              <Icon name="dict" size={13} />
              查词（本地）
            </button>
          )}
          <button
            type="button"
            className="ai-local-menu__item"
            role="menuitem"
            onClick={() => {
              void navigator.clipboard?.writeText?.(localMenu.term).catch(() => {})
              setLocalMenu(null)
            }}
          >
            <Icon name="copy" size={13} />
            复制
          </button>
        </div>
      )}
      </aside>

      {!pinned &&
        !detached &&
        FLOATING_RESIZE_DIRS.map((dir) => (
          <div
            key={dir}
            className={`ai-panel__resize ai-panel__resize--${dir}`}
            aria-hidden="true"
            onPointerDown={(e) => onResizePointerDown(dir, e)}
            onPointerMove={onDragPointerMove}
            onPointerUp={onDragPointerUp}
            onPointerCancel={onDragPointerUp}
          />
        ))}
    </div>
  )
}
