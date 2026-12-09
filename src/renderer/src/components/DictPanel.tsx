import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { MutableRefObject } from 'react'
import { createPortal } from 'react-dom'
import type {
  DictEntry,
  DictLookupResult,
  DictSense,
  ExplainRequest,
  PanelHistoryNavInfo
} from '@core/types'
import { DEFAULT_READER_STYLE, DICT_FONT_SIZE_MAX, DICT_FONT_SIZE_MIN } from '@core/types'
import { cleanAiTerm, resolveSourceSentenceForTerm } from '@core/ai/terms'
import { normalizeEncounterWord } from '@core/text/encounter'
import { clamp } from '@core/utils'
import { formatBinding } from '@core/shortcuts'
import { Icon } from './Icon'
import SoundButton from './SoundButton'
import type { AiLookupAnchor, AiReviewTermRequest } from './AiMarkdownView'
import DictInlineAiSection from './dict/DictInlineAiSection'
import DictOccurrencesSection from './dict/DictOccurrencesSection'
import { resolveWordPackAudio, useTtsSlot, type WordPackResolution } from '../lib/use-tts-slot'
import { useAppearance } from '../lib/appearance'
import { useShortcuts } from '../lib/shortcuts-store'
import { useCardTilt } from '../lib/use-card-tilt'
import {
  FLOATING_RESIZE_DIRS,
  useFloatingPanel,
  type DragOutAnchor
} from '../lib/use-floating-panel'
import { useAiExplain } from '../lib/use-ai-explain'
import type { BookOccurrences, DictOccurrence, OccurrencePosition } from '../lib/dict-occurrences'
import '../styles/ai.css'
import '../styles/dict.css'

/**
 * 本地词库查词弹窗（D69 双通道，D71 贴词浮窗）。
 *
 * 与 AI 面板并列，同一套纸墨 token；支持与复习卡片一致的 3D 悬浮跟手质感（默认关闭，可在设置开启），
 * 可通过顶栏拖拽移动、通过四边与四角拖拽缩放，并直接在弹窗内展开「问 AI（此处意思）」的流式回答。
 */

/** 词性标签。OEWN 用 n/v/a/r，手写虚词另有 art/prep/pron/conj/det/aux/adv */
const POS_LABEL: Record<string, string> = {
  n: '名',
  v: '动',
  a: '形',
  r: '副',
  adv: '副',
  art: '冠',
  prep: '介',
  pron: '代',
  conj: '连',
  det: '限',
  aux: '助',
  num: '数'
}

const SOURCE_LABEL: Record<string, string> = {
  oewn: 'Open English WordNet',
  manual: '基础功能词（人工）'
}

/** 个人释义的来源（PersonalGloss.source）：手改 > AI > 词库首义，界面只做标注不做选择 */
const GLOSS_SOURCE_LABEL: Record<string, string> = {
  dict: '词库首义',
  ai: 'AI 生成',
  user: '我改过的'
}

/** 同一词性的一串义项（按词性并起来的「一组」） */
interface SenseGroup {
  /** 组头显示的词性标签；同义写法（r 与 adv）并成一组 */
  label: string
  senses: DictSense[]
}

/**
 * 义项按词性分组（D71）。
 *
 * 词库是按 OEWN 的义项顺序存的，同一个词常常「名 / 动 / 名 / 动」交替出现，
 * 想数清楚有几种词性得来回扫。这里按词性并组：组的先后 = 该词性第一次出现的先后，
 * 组内保持词库原顺序——读起来就是「名词这一串、动词那一串」。
 */
function groupSenses(senses: DictSense[]): SenseGroup[] {
  const groups: SenseGroup[] = []
  const byLabel = new Map<string, SenseGroup>()
  for (const sense of senses) {
    const label = POS_LABEL[sense.pos] ?? sense.pos
    let group = byLabel.get(label)
    if (!group) {
      group = { label, senses: [] }
      byLabel.set(label, group)
      groups.push(group)
    }
    group.senses.push(sense)
  }
  return groups
}

interface DictPanelProps {
  /** 要查的词；变化时重新查 */
  word: string
  /** 弹窗锚点（窗口坐标）：划词位置，弹窗贴着这个词展开 */
  x: number
  y: number
  onClose: () => void
  /** 快速加入复习（面板底部主按钮）；gloss 是本次能猜到的句中释义，猜不到传空字符串 */
  onAddToReview?: (gloss: string) => void
  /** 内嵌 AI 解释中的词/词组加入复习（自动联动文章原句） */
  onAddTermToReview?: (req: AiReviewTermRequest) => void
  /** 内嵌 AI 解释中点击查词 */
  onLookupTerm?: (word: string, sentence: string, anchor?: AiLookupAnchor) => void
  /** 是否作为叠加在 AI 精读 / 伴读窗 / 内嵌 AI 之上的轻量查词小窗 */
  overlay?: boolean
  /** 固定在侧边分栏或伴读独立窗时的前后查询历史切换 */
  historyNav?: PanelHistoryNavInfo & {
    onBack: () => void
    onForward: () => void
  }
  /** 弹窗内「问 AI（此处意思）」需要的书本与所在句上下文 */
  bookId?: string | null
  bookTitle?: string
  sentence?: string
  cfi?: string | null
  contextBefore?: string
  contextAfter?: string
  /** 缺少 AI Key 时跳转到模型设置 */
  onOpenSettings?: () => void
  /** 查词弹窗正文字号（px）；按书独立保存，改完立刻生效 */
  fontSize?: number
  onFontSize?: (next: number) => void
  /**
   * 「本书出现 N 次」索引（docs/15 §3 / docs/18 §3.8）。
   * 由阅读器在面板打开时后台构建；未就绪显示「统计中…」，绝不在这里扫全书。
   * 不传表示当前环境不支持（例如没有 foliate 视图）。
   */
  occurrences?: BookOccurrences | null
  /** 当前查词在全书索引中的位置，用来计算「后续还会出现 N 次」与过客词/枢纽词标签 */
  position?: OccurrencePosition | null
  /** 点某一次出现：阅读器负责 goTo 跳转与临时高亮 */
  onJump?: (occurrence: DictOccurrence) => void
  /** 当前已经停在某个出现位置上：给出「回到原处」的退路 */
  jumped?: boolean
  onReturn?: () => void
  /** 供阅读器同步触发查词发音快捷键 */
  speechRef?: MutableRefObject<{ speakWord: () => void } | null>
  /** 由「放置查词」鼠标悬停打开：静默显示释义，不自动朗读 */
  suppressAutoPlay?: boolean
  /**
   * 大屏右侧固定分栏（item 8）：pinned 时不再是浮窗——
   * 取消 floating-ui 定位、拖拽、四边缩放，改成占满阅读器右侧 dock 的静态卡片。
   */
  pinned?: boolean
  /** 头部「固定到右侧」按钮：窗口 ≥ 1200px 且设置里打开宽屏固定分栏时才传 true */
  pinnable?: boolean
  onTogglePin?: () => void
  /** 是否渲染在独立伴读窗口中（铺满整窗、不走窗内浮窗定位） */
  detached?: boolean
  /** 是否允许移出到独立伴读窗口（桌面版为 true，浏览器预览为 false） */
  detachable?: boolean
  onDetach?: () => void
  onDragOutStart?: (anchor: DragOutAnchor) => void
  onDragOutMove?: () => void
  onDragOutEnd?: (commit: boolean) => void
  /** 独立伴读窗口注入的顶栏按钮（吸附左/右、固定到屏幕、收回主窗） */
  companionHeaderControls?: React.ReactNode
  onCompanionHeaderPointerDown?: (e: React.PointerEvent<HTMLElement>) => void
  onCompanionHeaderPointerMove?: (e: React.PointerEvent<HTMLElement>) => void
  onCompanionHeaderPointerUp?: (e: React.PointerEvent<HTMLElement>) => void
}

export default function DictPanel(props: DictPanelProps): React.JSX.Element {
  const { word, x, y, onClose } = props
  const [result, setResult] = useState<DictLookupResult | null>(null)
  const [packAudio, setPackAudio] = useState<(WordPackResolution & { target: string }) | null>(null)
  const [loading, setLoading] = useState(() => Boolean(word.trim()))
  /** 点了同源词提示后临时改查的词根；null = 查外面传进来的词 */
  const [override, setOverride] = useState<string | null>(null)
  const seqRef = useRef(0)
  const sceneRef = useRef<HTMLDivElement | null>(null)
  const panelRef = useRef<HTMLElement | null>(null)
  const aiSectionRef = useRef<HTMLElement | null>(null)
  /** 当前实际在查的词：点开同源词根后是词根，否则是阅读器传进来的词 */
  const activeWord = override ?? word
  /** 查词弹窗内嵌 AI 回答：按当前词+语境键控制展开，切换词时首帧即同步收起 */
  const lookupKey = `${activeWord}\u0000${props.cfi ?? ''}\u0000${props.sentence ?? ''}`
  const [aiWordKey, setAiWordKey] = useState<string | null>(null)
  const aiOpen = aiWordKey === lookupKey
  const [aiNonce, setAiNonce] = useState(0)
  const [aiCopied, setAiCopied] = useState(false)
  const occurrences = props.occurrences
  const jumped = Boolean(props.jumped)

  const pinned = Boolean(props.pinned)
  const detached = Boolean(props.detached)
  const overlay = Boolean(props.overlay)
  /** 在当前查词卡的「问 AI（此处意思）」里继续查生词时，弹出独立子查词小窗，不顶掉原词与 AI 解释 */
  const [subLookup, setSubLookup] = useState<{
    word: string
    sentence: string
    x: number
    y: number
  } | null>(null)
  const subLookupRef = useRef(subLookup)
  subLookupRef.current = subLookup
  const { dictCardTilt, dictAutoPlay } = useAppearance()
  const shortcuts = useShortcuts()
  const wordKeyLabel = shortcuts.reviewSpeakWord ? formatBinding(shortcuts.reviewSpeakWord) : null

  const {
    pos,
    customSize,
    autoMaxHeight,
    dragging,
    draggingOut,
    interacting,
    clampAutoHeightForManualMove,
    onHeaderPointerDown,
    onResizePointerDown,
    onDragPointerMove,
    onDragPointerUp
  } = useFloatingPanel({
    sceneRef,
    x,
    y,
    pinned,
    disabled: detached,
    minWidth: overlay ? 240 : 280,
    storageKey: overlay ? undefined : 'glide.panel.dict.size',
    canDragOut: Boolean(!overlay && props.detachable && props.onDragOutStart),
    onDragOutStart: props.onDragOutStart,
    onDragOutMove: props.onDragOutMove,
    onDragOutEnd: props.onDragOutEnd
  })

  const { pointerHandlers: tiltHandlers } = useCardTilt({
    sceneRef,
    cardRef: panelRef,
    disabled: interacting || pinned || detached || !dictCardTilt
  })

  // 换一个词就收起临时改查的词根、子查词小窗与复制反馈；出现列表展开态由 DictOccurrencesSection key={word} 自动重置
  useEffect(() => {
    setAiCopied(false)
    setOverride(null)
    setSubLookup(null)
  }, [word])

  // 子查词小窗打开时，点小窗外面只关掉子小窗，不动外层查词卡与内嵌 AI 回答
  useEffect(() => {
    if (!subLookup) return
    const onPointerDown = (event: Event): void => {
      const target = event.target
      if (target instanceof Element) {
        if (target.closest('[data-dict-overlay="true"], .ai-selection-bar, .modal-backdrop')) {
          return
        }
      }
      setSubLookup(null)
    }
    window.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('mousedown', onPointerDown, true)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('mousedown', onPointerDown, true)
    }
  }, [subLookup])

  useEffect(() => {
    const revoke = packAudio?.preloaded?.revoke
    return () => {
      revoke?.()
    }
  }, [packAudio])

  useEffect(() => {
    const seq = ++seqRef.current
    if (!activeWord.trim()) {
      setResult(null)
      setPackAudio(null)
      setLoading(false)
      return
    }
    // 换词立刻清掉上一条旧释义，避免短暂停顿里看到上一个词的词头和义项
    setResult(null)
    setPackAudio(null)
    setLoading(true)
    void (async () => {
      try {
        const r = await window.api.dict.lookup(activeWord)
        if (seq !== seqRef.current) return
        const fallback = (r.query || activeWord).trim()
        const target =
          (r.found && r.entry?.lemma?.trim()) ||
          (fallback && !/[\u4e00-\u9fff]/.test(fallback) ? fallback : '')
        const resolved = target ? await resolveWordPackAudio(target) : null
        if (seq !== seqRef.current) return
        setPackAudio(resolved ? { target, ...resolved } : null)
        setResult(r)
        setLoading(false)
      } catch (error: unknown) {
        if (seq !== seqRef.current) return
        setPackAudio(null)
        setResult({
          available: true,
          found: false,
          query: activeWord,
          message: error instanceof Error ? error.message : String(error)
        })
        setLoading(false)
      }
    })()
  }, [activeWord])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        // 子查词小窗开着时，让子小窗先消费 Esc（避免按一次把外层查词卡一起关掉）
        if (subLookupRef.current) return
        e.stopPropagation()
        // 点开同源词根后，Esc 先回到刚才查的词（再按一次才关面板）
        if (override) {
          e.preventDefault()
          setOverride(null)
          return
        }
        // 跳到「本书出现」的某处之后，Esc 先回到跳转前的位置（再按一次才关面板）：
        // 这比"直接关掉面板、人却留在书的另一处"更符合 Esc 逐层往回退的直觉
        if (jumped && props.onReturn) {
          e.preventDefault()
          props.onReturn()
          return
        }
        onClose()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose, jumped, props.onReturn, override])

  const entry: DictEntry | undefined = result?.entry
  const changed = Boolean(entry && result && entry.lemma !== result.query)
  const groups = useMemo(() => groupSenses(entry?.senses ?? []), [entry])
  const askTargetWord = result?.query?.trim() || word.trim()

  const baseAiRequest = useMemo<ExplainRequest | null>(() => {
    if (!askTargetWord) return null
    return {
      bookId: props.bookId ?? null,
      cfi: props.cfi ?? null,
      text: props.sentence?.trim() || askTargetWord,
      word: askTargetWord,
      mode: 'word',
      contextBefore: props.contextBefore ?? '',
      contextAfter: props.contextAfter ?? '',
      bookTitle: props.bookTitle
    }
  }, [
    askTargetWord,
    props.bookId,
    props.cfi,
    props.sentence,
    props.contextBefore,
    props.contextAfter,
    props.bookTitle
  ])

  const aiRequest = useMemo<ExplainRequest | null>(
    () => (aiOpen && baseAiRequest ? baseAiRequest : null),
    [aiOpen, baseAiRequest]
  )

  // 这个词在当前语境下如果之前已经问过 AI（命中本地缓存），打开弹窗时自动展开 AI 区域
  useEffect(() => {
    if (loading || !baseAiRequest || aiOpen) return
    let alive = true
    void window.api.ai
      .explain({ ...baseAiRequest, cacheOnly: true })
      .then((res) => {
        if (alive && res.fromCache && res.cachedText) setAiWordKey(lookupKey)
      })
      .catch(() => {
        // 缓存探测失败不影响普通查词
      })
    return () => {
      alive = false
    }
  }, [loading, baseAiRequest, aiOpen, lookupKey])

  const ai = useAiExplain(aiRequest, aiNonce)

  const triggerAi = useCallback(() => {
    setAiCopied(false)
    clampAutoHeightForManualMove()
    if (!aiOpen) {
      setAiWordKey(lookupKey)
    } else if (!ai.busy) {
      setAiNonce((n) => n + 1)
    }
    window.requestAnimationFrame(() => {
      aiSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
    })
  }, [aiOpen, ai.busy, clampAutoHeightForManualMove, lookupKey])

  const fontSize = clamp(
    props.fontSize ?? DEFAULT_READER_STYLE.dictFontSize,
    DICT_FONT_SIZE_MIN,
    DICT_FONT_SIZE_MAX
  )
  const changeFont = (delta: number): void => {
    if (!props.onFontSize) return
    const next = clamp(fontSize + delta, DICT_FONT_SIZE_MIN, DICT_FONT_SIZE_MAX)
    if (next !== fontSize) props.onFontSize(next)
  }

  const copyAi = useCallback(async () => {
    if (!ai.content) return
    try {
      await navigator.clipboard.writeText(ai.content)
      setAiCopied(true)
      window.setTimeout(() => setAiCopied(false), 1500)
    } catch {
      // 剪贴板被拒时不打扰用户
    }
  }, [ai.content])

  // 发音优先走离线词包，未收录或「仅 TTS」回退现有 TTS（D83）
  const fallbackWord = (result?.query || word).trim()
  const wordAudioTarget =
    entry?.lemma?.trim() ||
    (!loading && result !== null && fallbackWord && !/[\u4e00-\u9fff]/.test(fallbackWord)
      ? fallbackWord
      : '')
  const activePack = packAudio && packAudio.target === wordAudioTarget ? packAudio : null
  const audio = useTtsSlot(
    wordAudioTarget,
    'word',
    'dict',
    activePack ? activePack.preloaded : undefined,
    activePack?.mode
  )

  const speakWordActionRef = useRef<() => void>(() => {})
  speakWordActionRef.current = () => {
    if (wordAudioTarget) audio.toggle()
  }
  useEffect(() => {
    if (!props.speechRef) return
    props.speechRef.current = {
      speakWord: () => speakWordActionRef.current()
    }
    return () => {
      if (props.speechRef) props.speechRef.current = null
    }
  }, [props.speechRef])

  const autoPlayedWordRef = useRef<string | null>(null)
  const playAudio = audio.play
  const prefetchAudio = audio.prefetch
  const suppressAutoPlay = Boolean(props.suppressAutoPlay)
  useEffect(() => {
    if (loading || !wordAudioTarget || suppressAutoPlay) return
    const key = `${word.trim().toLowerCase()}\u0000${wordAudioTarget}`
    if (dictAutoPlay && autoPlayedWordRef.current !== key) {
      const timer = window.setTimeout(() => {
        if (document.querySelector('.modal-backdrop')) return
        autoPlayedWordRef.current = key
        void playAudio({ silentError: true })
      }, 60)
      return () => window.clearTimeout(timer)
    }
    if (!activePack?.hit && activePack?.mode !== 'pack-only') {
      prefetchAudio(600)
    }
    return undefined
  }, [word, wordAudioTarget, loading, dictAutoPlay, suppressAutoPlay, activePack, playAudio, prefetchAudio])

  const occQuery = result?.query?.trim() || word.trim()

  /** 个人释义：用户自己存过的那一条（含出处与原句），排在义项列表上方 */
  const personalGloss = result?.personalGloss ?? null
  /** 只对「认识的词根」显示同源词提示；known=false 的同源词不渲染（保持克制） */
  const cognate = result?.cognate && result.cognate.known ? result.cognate : null

  const renderPersonalGloss = (): React.JSX.Element | null => {
    if (!personalGloss) return null
    const linkedLemma =
      personalGloss.lemma &&
      result?.query &&
      normalizeEncounterWord(personalGloss.lemma) !== normalizeEncounterWord(result.query)
        ? personalGloss.lemma
        : null
    return (
      <section className="dict-panel__personal" aria-label="我的释义">
        <p className="dict-panel__personal-head">
          <span className="dict-panel__personal-label">我的释义</span>
          <span className="dict-panel__personal-meta">
            {linkedLemma ? `生词本「${linkedLemma}」 · ` : ''}
            {GLOSS_SOURCE_LABEL[personalGloss.source] ?? '已记录'}
            {personalGloss.bookTitle ? ` · 《${personalGloss.bookTitle}》` : ''}
          </span>
        </p>
        <p className="dict-panel__personal-text">{personalGloss.text}</p>
        {personalGloss.context && (
          <details className="dict-panel__personal-sentence">
            <summary>当初遇到它的那一句</summary>
            <p>{personalGloss.context}</p>
          </details>
        )}
      </section>
    )
  }

  const renderCognate = (): React.JSX.Element | null => {
    if (!cognate) return null
    return (
      <button
        type="button"
        className="dict-panel__cognate"
        onClick={() => setOverride(cognate.root)}
        title={`查看 ${cognate.root}${cognate.rootGloss ? `：${cognate.rootGloss}` : ''}`}
      >
        <Icon name="layers" size={11} />
        <span className="dict-panel__cognate-text">
          与{cognate.mastered ? '已掌握的' : '复习中的'} <b>{cognate.root}</b> 同源 · 可共用一张卡
        </span>
      </button>
    )
  }

  const renderAskAiButton = (): React.JSX.Element => (
    <button
      className={`dict-panel__action dict-panel__action--ai${aiOpen ? ' is-active' : ''}`}
      onClick={triggerAi}
      disabled={ai.busy}
      title={aiOpen ? '重新让 AI 解释此处的意思' : '让 AI 结合所在句解释此处意思'}
    >
      <Icon name="sparkles" size={12} />
      {ai.busy ? 'AI 分析中…' : '问 AI（此处意思）'}
    </button>
  )

  const renderSoundGroup = (): React.JSX.Element | null => {
    if (!wordAudioTarget) return null
    const audioSource = activePack?.hit ? 'pack' : 'tts'
    return (
      <div className="dict-panel__sound-group">
        <span className="dict-panel__sound-wrap" data-audio-source={audioSource}>
          <SoundButton
            className="dict-panel__sound"
            kind="单词"
            phase={audio.phase}
            shortcut={wordKeyLabel}
            onClick={audio.toggle}
          />
        </span>
      </div>
    )
  }

  const renderAudioError = (): React.JSX.Element | null =>
    audio.phase === 'error' ? (
      <p className="dict-panel__audio-error" role="status">
        {audio.error ?? '发音失败'}
      </p>
    ) : null

  const handleInlineLookup = useCallback(
    (term: string, sentence: string, anchor?: AiLookupAnchor): void => {
      const cleaned = cleanAiTerm(term)
      if (!cleaned) return
      if (overlay) {
        props.onLookupTerm?.(cleaned, sentence, anchor)
        return
      }
      const rect = panelRef.current?.getBoundingClientRect()
      setSubLookup({
        word: cleaned,
        sentence: sentence.trim() || props.sentence?.trim() || cleaned,
        x: anchor?.x ?? Math.round(rect ? rect.left + rect.width / 2 : window.innerWidth / 2),
        y: anchor?.y ?? Math.round(rect ? rect.top + rect.height / 2 : window.innerHeight / 2)
      })
    },
    [overlay, props.onLookupTerm, props.sentence]
  )

  const headerPointerDown = detached ? props.onCompanionHeaderPointerDown : onHeaderPointerDown
  const headerPointerMove = detached ? props.onCompanionHeaderPointerMove : onDragPointerMove
  const headerPointerUp = detached ? props.onCompanionHeaderPointerUp : onDragPointerUp
  const showHistoryNav = Boolean(!overlay && (pinned || detached) && props.historyNav)

  const handlePanelMouseUp = (event: React.MouseEvent<HTMLElement>): void => {
    if (!showHistoryNav || !props.historyNav) return
    if (event.button === 3 && props.historyNav.canBack) {
      event.preventDefault()
      props.historyNav.onBack()
    } else if (event.button === 4 && props.historyNav.canForward) {
      event.preventDefault()
      props.historyNav.onForward()
    }
  }

  return (
    <>
      <div
        ref={sceneRef}
        className={`dict-panel-scene${interacting ? ' is-interacting' : ''}${
          pinned ? ' dict-panel-scene--pinned' : ''
        }${detached ? ' dict-panel-scene--detached' : ''}${
          overlay ? ' dict-panel-scene--overlay' : ''
        }${draggingOut ? ' is-dragging-out' : ''}`}
        data-pinned={pinned ? 'true' : 'false'}
        data-detached={detached ? 'true' : 'false'}
        data-dict-overlay={overlay ? 'true' : undefined}
      style={
        pinned || detached
          ? // 停靠态由 dock 负责布局，独立窗由伴读窗负责铺满
            undefined
          : {
              left: pos?.left ?? 0,
              top: pos?.top ?? 0,
              width: customSize ? `${customSize.width}px` : undefined,
              height: customSize?.height ? `${customSize.height}px` : undefined,
              maxWidth: customSize ? 'none' : undefined,
              maxHeight: customSize?.height ? 'none' : autoMaxHeight ? `${autoMaxHeight}px` : undefined,
              visibility: pos ? 'visible' : 'hidden'
            }
      }
    >
      <aside
        ref={panelRef}
        className={`dict-panel${interacting ? ' is-interacting' : ''}`}
        style={{ '--dict-fs': `${fontSize}px` } as React.CSSProperties}
        aria-label="查词"
        onMouseUp={handlePanelMouseUp}
        {...tiltHandlers}
      >
        <header
          className={`dict-panel__header${dragging ? ' is-dragging' : ''}${
            pinned && props.detachable ? ' is-drag-out-ready' : ''
          }`}
          onPointerDown={headerPointerDown}
          onPointerMove={headerPointerMove}
          onPointerUp={headerPointerUp}
          onPointerCancel={headerPointerUp}
          title={
            detached
              ? '拖动可移动窗口；拖近主窗口左右边缘可吸附，拖入主窗口内可收回'
              : pinned
                ? props.detachable
                  ? '已固定到右侧分栏；按住拖出窗口外可变为独立小窗'
                  : '已固定到右侧分栏'
                : props.detachable
                  ? '拖动可移动；拖出窗口外可变为独立小窗'
                  : '拖动可移动查词窗口'
          }
        >
          <span className="dict-panel__glyph" aria-hidden="true">
            <Icon name="dict" size={15} />
          </span>
          <span className="dict-panel__title">查词</span>
          {showHistoryNav && props.historyNav && (
            <div
              className="dict-panel__history"
              role="group"
              aria-label="查询历史前后切换"
              onPointerDown={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                className="dict-panel__history-btn"
                data-panel-history="back"
                disabled={!props.historyNav.canBack}
                onClick={props.historyNav.onBack}
                title={
                  props.historyNav.canBack
                    ? `上一条：${props.historyNav.backLabel ?? ''}（Alt+←）`
                    : '没有更早的查询记录'
                }
                aria-label="上一条查询记录"
              >
                <Icon name="chevron-left" size={13} />
              </button>
              <button
                type="button"
                className="dict-panel__history-btn"
                data-panel-history="forward"
                disabled={!props.historyNav.canForward}
                onClick={props.historyNav.onForward}
                title={
                  props.historyNav.canForward
                    ? `下一条：${props.historyNav.forwardLabel ?? ''}（Alt+→）`
                    : '已是最新一条'
                }
                aria-label="下一条查询记录"
              >
                <Icon name="chevron-right" size={13} />
              </button>
            </div>
          )}
          {entry && (
            <span className="dict-panel__source">{SOURCE_LABEL[entry.source] ?? entry.source}</span>
          )}
          <div className="dict-panel__right">
            {detached && props.companionHeaderControls}
            {/* 弹出为桌面独立悬浮小窗（可吸附主窗边缘或置顶屏幕） */}
            {!overlay && !detached && props.detachable && props.onDetach && (
              <button
                type="button"
                className="dict-panel__tool-btn"
                onClick={props.onDetach}
                data-companion-detach
                title="移出为独立小窗（可吸附边缘或固定屏幕）"
                aria-label="移出为独立小窗"
              >
                <Icon name="pop-out" size={13} />
              </button>
            )}
            {/* 宽屏固定分栏：把这张卡片停靠到正文右侧（同一时间只停靠一个面板） */}
            {!overlay && !detached && props.pinnable && props.onTogglePin && (
              <button
                type="button"
                className={`dict-panel__pin${pinned ? ' is-active' : ''}`}
                onClick={props.onTogglePin}
                data-pin-toggle={pinned ? 'unpin' : 'pin'}
                aria-pressed={pinned}
                title={pinned ? '取消固定，回到浮窗' : '固定到右侧分栏（宽屏）'}
              >
                {pinned ? '取消固定' : '固定到右侧'}
              </button>
            )}
            {props.onFontSize && (
              <div
                className="dict-panel__font"
                role="group"
                aria-label="查词字号"
                onPointerDown={(e) => e.stopPropagation()}
              >
                <button
                  type="button"
                  className="dict-panel__font-btn"
                  onClick={() => changeFont(-1)}
                  disabled={fontSize <= DICT_FONT_SIZE_MIN}
                  title="字号减小"
                  aria-label="字号减小"
                >
                  A−
                </button>
                <span className="dict-panel__font-value" aria-label="当前字号">
                  {fontSize}
                </span>
                <button
                  type="button"
                  className="dict-panel__font-btn"
                  onClick={() => changeFont(1)}
                  disabled={fontSize >= DICT_FONT_SIZE_MAX}
                  title="字号增大"
                  aria-label="字号增大"
                >
                  A+
                </button>
              </div>
            )}
            <button className="dict-panel__close" onClick={onClose} title="关闭（Esc）">
              <Icon name="close" size={14} />
            </button>
          </div>
        </header>

        <div className="dict-panel__body">
          {loading && !entry && <p className="dict-panel__hint">查询中…</p>}

          {!loading && result && !result.available && (
            <div className="dict-panel__empty">
              <p className="dict-panel__hint">{result.message ?? '词库不可用'}</p>
              <div className="dict-panel__actions">
                {props.onAddToReview && (
                  <button className="dict-panel__action" onClick={() => props.onAddToReview?.('')}>
                    <Icon name="check" size={13} />
                    加入复习
                  </button>
                )}
                {renderAskAiButton()}
                {renderSoundGroup()}
              </div>
              {renderAudioError()}
            </div>
          )}

          {!loading && result?.available && !result.found && (
            <div className="dict-panel__empty">
              <p className="dict-panel__headword">{result.query}</p>
              {renderCognate()}
              <p className="dict-panel__hint">{result.message ?? '词库未收录'}</p>
              {/* 词库没收录但自己存过释义时，这条比「未收录」更有用 */}
              {renderPersonalGloss()}
              <div className="dict-panel__actions">
                {props.onAddToReview && !override && (
                  <button
                    className="dict-panel__action"
                    onClick={() => props.onAddToReview?.(result.bestGloss ?? '')}
                  >
                    <Icon name="check" size={13} />
                    加入复习
                  </button>
                )}
                {renderAskAiButton()}
                {renderSoundGroup()}
              </div>
              {renderAudioError()}
            </div>
          )}

          {entry && (
            <>
              <div className="dict-panel__lead">
                <h2 className="dict-panel__headword">{entry.lemma}</h2>
                {changed && <span className="dict-panel__from">来自 {result?.query}</span>}
                {override && (
                  <button
                    className="dict-panel__back"
                    onClick={() => setOverride(null)}
                    title="回到刚才查的词"
                  >
                    ← {word}
                  </button>
                )}
              </div>

              {/* 同源词提示贴着头：与认识的词根共用一张卡（item 5） */}
              {renderCognate()}

              <div className="dict-panel__phonetics">
                {entry.phoneticUk && (
                  <span className="dict-panel__phonetic">
                    <em>英</em>/{entry.phoneticUk}/
                  </span>
                )}
                {entry.phoneticUs && (
                  <span className="dict-panel__phonetic">
                    <em>美</em>/{entry.phoneticUs}/
                  </span>
                )}
                {!entry.phoneticUk && !entry.phoneticUs && (
                  <span className="dict-panel__hint">无音标</span>
                )}
                {/* 发音与所在句读音共用全局快捷键；词包未命中的句子仍走 TTS */}
                {renderSoundGroup()}
              </div>

              {renderAudioError()}

              {/* 我的释义：以前存过的句中释义优先显示在义项上方（item 4） */}
              {renderPersonalGloss()}

              {/* 一组一个词性：名词的义项连着排完，再排动词的（D71） */}
              <div className="dict-panel__senses">
                {groups.map((group) => (
                  <div key={group.label} className="dict-panel__group">
                    <span className="dict-panel__pos">{group.label}</span>
                    <ol className="dict-panel__group-senses">
                      {group.senses.map((sense) => (
                        <li key={`${sense.order}-${sense.pos}`} className="dict-panel__sense">
                          <span className="dict-panel__cn">{sense.cn}</span>
                        </li>
                      ))}
                    </ol>
                  </div>
                ))}
              </div>
            </>
          )}

          {/* 「本书出现 N 次」（docs/15 §3）：外部词典给不了的信息。
              索引在阅读器里后台按章构建，未就绪只显示「统计中…」；就绪后展开是
              第几章 + 前后文小句（命中词高亮），点一条就跳过去并临时高亮。 */}
          {occurrences && word.trim() && (
            <DictOccurrencesSection
              key={word}
              occurrences={occurrences}
              occQuery={occQuery}
              position={props.position}
              jumped={jumped}
              onJump={props.onJump}
              onReturn={props.onReturn}
            />
          )}

          {aiOpen && (
            <DictInlineAiSection
              sectionRef={aiSectionRef}
              ai={ai}
              copied={aiCopied}
              sourceText={props.sentence?.trim() || activeWord}
              cfi={props.cfi}
              contextBefore={props.contextBefore}
              contextAfter={props.contextAfter}
              onAddTermToReview={props.onAddTermToReview}
              onLookupTerm={props.onLookupTerm ? handleInlineLookup : undefined}
              onStop={ai.stop}
              onRetry={() => setAiNonce((n) => n + 1)}
              onCopy={() => void copyAi()}
              onOpenSettings={props.onOpenSettings}
            />
          )}
        </div>

        {/* 底部操作条不随释义滚：词条再长，「加入复习」与「问 AI（此处意思）」也一直在。
            临时改查同源词根时不显示「加入复习」：加入复习的入口绑定的是划词那个词（Reader 的草稿），
            词根要建卡得先点「← 返回」回到原词。 */}
        {entry && (
          <div className="dict-panel__foot">
            {props.onAddToReview && !override && (
              <button
                className="dict-panel__action"
                onClick={() => props.onAddToReview?.(result?.bestGloss || entry.senses[0]?.cn || '')}
              >
                <Icon name="check" size={13} />
                加入复习
              </button>
            )}
            {renderAskAiButton()}
            {entry.freqRank && <span className="dict-panel__rank">词频 #{entry.freqRank}</span>}
          </div>
        )}
      </aside>

      {/* 四边 + 四角缩放热区挂在外层边缘，避免压住顶栏拖拽区与关闭按钮。
          停靠态尺寸由 dock 决定，独立窗由伴读窗外壳接管，缩放热区整个不渲染。 */}
      {!pinned &&
        !detached &&
        FLOATING_RESIZE_DIRS.map((dir) => (
          <div
            key={dir}
            className={`dict-panel__resize dict-panel__resize--${dir}`}
            aria-hidden="true"
            onPointerDown={(e) => onResizePointerDown(dir, e)}
            onPointerMove={onDragPointerMove}
            onPointerUp={onDragPointerUp}
            onPointerCancel={onDragPointerUp}
          />
        ))}
      </div>
      {!overlay &&
        subLookup &&
        createPortal(
          <DictPanel
            word={subLookup.word}
            x={subLookup.x}
            y={subLookup.y}
            bookId={props.bookId}
            bookTitle={props.bookTitle}
            sentence={subLookup.sentence}
            cfi={props.cfi}
            contextBefore={props.contextBefore}
            contextAfter={props.contextAfter}
            fontSize={fontSize}
            onFontSize={props.onFontSize}
            onOpenSettings={props.onOpenSettings}
            onClose={() => setSubLookup(null)}
            onAddToReview={
              props.onAddTermToReview
                ? (gloss) => {
                    const resolved = resolveSourceSentenceForTerm(
                      subLookup.word,
                      subLookup.sentence || props.sentence || subLookup.word,
                      {
                        contextBefore: props.contextBefore,
                        contextAfter: props.contextAfter
                      }
                    )
                    props.onAddTermToReview?.({
                      term: subLookup.word,
                      gloss,
                      sentence: resolved.sentence,
                      hitStart: resolved.hitStart,
                      hitEnd: resolved.hitEnd,
                      cfi: props.cfi ?? null,
                      contextBefore: props.contextBefore,
                      contextAfter: props.contextAfter
                    })
                  }
                : undefined
            }
            onAddTermToReview={props.onAddTermToReview}
            onLookupTerm={(nextWord, nextSentence, nextAnchor) => {
              const cleaned = cleanAiTerm(nextWord)
              if (!cleaned) return
              setSubLookup((cur) => ({
                word: cleaned,
                sentence: nextSentence.trim() || cur?.sentence || props.sentence || cleaned,
                x: nextAnchor?.x ?? cur?.x ?? Math.round(window.innerWidth / 2),
                y: nextAnchor?.y ?? cur?.y ?? Math.round(window.innerHeight / 2)
              }))
            }}
            overlay
          />,
          document.body
        )}
    </>
  )
}
