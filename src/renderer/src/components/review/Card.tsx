import { Fragment, useCallback, useEffect, useRef, useState } from 'react'
import type { ReviewCard as ReviewCardData, ReviewQueueItem } from '@core/types'
import { DAILY_PASS_SCORE } from '@core/srs/grade'
import type { RevealStage } from '@core/srs/grade'
import { bindingFromEvent, formatBinding, sameBinding } from '@core/shortcuts'
import type { KeyBinding, ShortcutMap } from '@core/shortcuts'
import { Icon } from '../Icon'
import SoundButton from '../SoundButton'
import { useAppearance } from '../../lib/appearance'
import { useShortcuts } from '../../lib/shortcuts-store'
import { splitContextSegments } from '../../lib/review-context'
import { prefersReducedMotion, useCardTilt } from '../../lib/use-card-tilt'
import { useTtsSlot } from '../../lib/use-tts-slot'
import '../../styles/review.css'

/**
 * 复习卡片（两步确认流程 + 发音 + 键盘）。
 *
 * 交互流程：
 *   1. 显示释义前（phase = 'front'）：用户直接选择「认识」或「不认识」
 *      （句子卡为「懂了」或「没懂」），记录此刻的回忆耗时，随即揭示释义/翻译。
 *   2. 显示释义后（phase = 'revealed'）：用户核对真实意思，可选择：
 *      - 「选错了」：修正刚才的误判（认识→记为不认识；不认识→其实认识，保守记为 Hard）
 *      - 「下一个词」（句子卡「下一句」）：确认刚才的选择并推进到下一张。
 *   - 发音键：S = 单词、W = 整句（读取设置）。
 *   - ←：撤销上一张（主队列）。
 */
export interface ReviewGradePayload {
  /** 主队列 1..3（不认识 / 模糊 / 认识）；句子卡 1..2（没懂 / 懂了） */
  raw: number
  /** 揭示深度：1 = 未看翻译直接回忆；2 = 看过翻译 */
  revealStage: RevealStage
  /** 卡片出现 → 做出回忆判断的毫秒数 */
  elapsedMs: number
}

interface ReviewCardProps {
  item: ReviewQueueItem
  /** 当前复习页是否可交互（预加载 / 退场动画期间屏蔽键盘） */
  active?: boolean
  /** 卡片入场动效档位：transition = 从书库进入复习页首张的沉稳升起；default = 换卡轻推 */
  entranceMotion?: 'default' | 'transition'
  /** 评分请求落库期间禁用按钮，避免一次按键评两张卡 */
  busy?: boolean
  /** 发音键位表（与阅读器共用一张）：不传就用默认值（S 单词 / W 整句） */
  shortcuts?: ShortcutMap
  /** true = 已写库，父层会移除这张；false = 写库失败，卡片要留在原地 */
  onGrade: (payload: ReviewGradePayload) => Promise<boolean>
  /** ← 撤销：父层负责 window.api.review.undo 与内存队列回退 */
  onUndo: () => void
  /** 点击修改卡片：父层打开编辑弹窗 */
  onEdit?: () => void
  /** AI 自动补全整句翻译（及缺失释义）后同步更新父层队列内存状态 */
  onContentFilled?: (
    cardId: string,
    context: string,
    patch: { contextTranslation?: string; gloss?: string }
  ) => void
  /** 朗读失败之类的轻提示交给父层的 Toast，卡片里不多一行把版式顶开 */
  onNotify?: (text: string) => void
  /** 「回书中原位」跳转原书相应句子并高亮（#9） */
  onJumpToBook?: (card: ReviewCardData) => void
}

type ReviewPhase = 'front' | 'revealed'
type InitialChoice = 'know' | 'dont-know'

/** 揭示瞬间的防连击保护：避免双击「认识」时把紧接着出现的「下一个词」也一起点掉 */
const REVEAL_GUARD_MS = 280
/** 离场动画时长（和 review.css 的 review-card-out 保持一致） */
const LEAVE_MS = 160

/**
 * 「认识 · 12 天」：preview 是下一间隔天数。
 * 0 天不能显示成「0 天」——learning 步是分钟级，当天还会再见到，说「今天」更准。
 */
function formatInterval(days: number): string {
  if (!Number.isFinite(days) || days <= 0) return '今天'
  return `${Math.round(days)} 天`
}

/** 音标查询的有界缓存：同一本书里同一个词反复出现时不再打 IPC */
const PHONETIC_CACHE = new Map<string, string | null>()
const PHONETIC_CACHE_MAX = 500

/**
 * 音标：只在本地词库能查到时显示（不新增字段，也不等它——查不到就不占位）。
 * 句子卡没有单词行，不查。
 */
function usePhonetic(surface: string, enabled: boolean): string | null {
  const [phonetic, setPhonetic] = useState<string | null>(null)
  useEffect(() => {
    setPhonetic(null)
    if (!enabled) return
    const key = surface.trim().toLowerCase()
    if (!key) return
    if (PHONETIC_CACHE.has(key)) {
      setPhonetic(PHONETIC_CACHE.get(key) ?? null)
      return
    }
    const api = window.api?.dict
    if (!api || typeof api.lookup !== 'function') return
    let alive = true
    void api
      .lookup(surface)
      .then((result) => {
        const entry = result.available && result.found ? result.entry : undefined
        const value = (entry?.phoneticUk || entry?.phoneticUs || '').trim() || null
        if (PHONETIC_CACHE.size >= PHONETIC_CACHE_MAX) {
          const first = PHONETIC_CACHE.keys().next().value
          if (first !== undefined) PHONETIC_CACHE.delete(first)
        }
        PHONETIC_CACHE.set(key, value)
        if (alive) setPhonetic(value)
      })
      .catch(() => {
        if (alive) setPhonetic(null)
      })
    return () => {
      alive = false
    }
  }, [surface, enabled])
  return phonetic
}

export default function ReviewCard({
  item,
  active = true,
  entranceMotion = 'default',
  busy = false,
  shortcuts,
  onGrade,
  onUndo,
  onEdit,
  onContentFilled,
  onNotify,
  onJumpToBook
}: ReviewCardProps): React.JSX.Element {
  const card = item.card
  const isSentence = card.kind === 'sentence'
  const { reviewAutoPlay } = useAppearance()
  const storeShortcuts = useShortcuts()
  const activeShortcuts = shortcuts ?? storeShortcuts
  const wordBinding = activeShortcuts.reviewSpeakWord
  const sentenceBinding = activeShortcuts.reviewSpeakSentence
  const wordBindingRef = useRef<KeyBinding | null>(wordBinding)
  wordBindingRef.current = wordBinding
  const sentenceBindingRef = useRef<KeyBinding | null>(sentenceBinding)
  sentenceBindingRef.current = sentenceBinding

  const appearedAtRef = useRef<number>(Date.now())
  const choiceElapsedRef = useRef<number>(0)
  const [phase, setPhase] = useState<ReviewPhase>('front')
  const phaseRef = useRef<ReviewPhase>('front')
  const [initialChoice, setInitialChoice] = useState<InitialChoice | null>(null)
  const initialChoiceRef = useRef<InitialChoice | null>(null)
  const [revealGuard, setRevealGuard] = useState(false)
  const revealGuardRef = useRef(false)
  const guardTimerRef = useRef<number | null>(null)
  const [leaving, setLeaving] = useState(false)
  const leavingRef = useRef(false)
  const sceneRef = useRef<HTMLDivElement | null>(null)
  const cardRef = useRef<HTMLElement | null>(null)
  const { pointerHandlers: tiltHandlers } = useCardTilt({
    sceneRef,
    cardRef,
    disabled: leaving
  })

  const contentKey = `${card.id}\u0000${card.context}`
  const contentKeyRef = useRef(contentKey)
  contentKeyRef.current = contentKey
  const [filledContent, setFilledContent] = useState<{
    key: string
    translation: string
    gloss: string
  } | null>(null)
  const [translationStatus, setTranslationStatus] = useState<'idle' | 'loading' | 'error'>('idle')
  const [translationError, setTranslationError] = useState<string | null>(null)
  const translationAttemptedKeyRef = useRef<string | null>(null)
  const translationInflightRef = useRef(false)
  const aliveRef = useRef(true)

  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
    }
  }, [])

  const hasContext = Boolean(card.context && card.context.trim())
  const bareWord = !isSentence && !hasContext
  const contextParts = hasContext ? splitContextSegments(card) : null
  const effectiveGloss = card.gloss.trim()
    ? card.gloss
    : filledContent?.key === contentKey
      ? filledContent.gloss
      : ''
  const effectiveTranslation = card.contextTranslation.trim()
    ? card.contextTranslation
    : filledContent?.key === contentKey
      ? filledContent.translation
      : ''
  const glossReady = effectiveGloss.trim().length > 0
  const translationReady = effectiveTranslation.trim().length > 0

  const wordText = isSentence ? '' : card.surface.trim()
  const sentenceText = hasContext ? card.context : ''
  const wordSlot = useTtsSlot(wordText, 'word')
  const sentenceSlot = useTtsSlot(sentenceText, 'sentence')
  const phonetic = usePhonetic(card.surface, !isSentence && Boolean(wordText))

  const onGradeRef = useRef(onGrade)
  onGradeRef.current = onGrade
  const onUndoRef = useRef(onUndo)
  onUndoRef.current = onUndo
  const onContentFilledRef = useRef(onContentFilled)
  onContentFilledRef.current = onContentFilled
  const busyRef = useRef(busy)
  busyRef.current = busy
  const onNotifyRef = useRef(onNotify)
  onNotifyRef.current = onNotify
  const wordToggleRef = useRef(wordSlot.toggle)
  wordToggleRef.current = wordSlot.toggle
  const wordPlayRef = useRef(wordSlot.play)
  wordPlayRef.current = wordSlot.play
  const sentenceToggleRef = useRef(sentenceSlot.toggle)
  sentenceToggleRef.current = sentenceSlot.toggle
  const sentencePlayRef = useRef(sentenceSlot.play)
  sentencePlayRef.current = sentenceSlot.play
  const wordStopRef = useRef(wordSlot.stop)
  wordStopRef.current = wordSlot.stop
  const sentenceStopRef = useRef(sentenceSlot.stop)
  sentenceStopRef.current = sentenceSlot.stop
  const wordPrefetchRef = useRef(wordSlot.prefetch)
  wordPrefetchRef.current = wordSlot.prefetch
  const sentencePrefetchRef = useRef(sentenceSlot.prefetch)
  sentencePrefetchRef.current = sentenceSlot.prefetch

  useEffect(() => {
    return () => {
      if (guardTimerRef.current !== null) {
        window.clearTimeout(guardTimerRef.current)
      }
    }
  }, [])

  /** 第一步：在显示意思前选择「认识 / 不认识」，立刻展开释义与译文 */
  const chooseOnFront = useCallback((choice: InitialChoice) => {
    if (busyRef.current || leavingRef.current || phaseRef.current !== 'front') return
    choiceElapsedRef.current = Math.max(0, Date.now() - appearedAtRef.current)
    phaseRef.current = 'revealed'
    initialChoiceRef.current = choice
    revealGuardRef.current = true
    setPhase('revealed')
    setInitialChoice(choice)
    setRevealGuard(true)
    if (guardTimerRef.current !== null) window.clearTimeout(guardTimerRef.current)
    guardTimerRef.current = window.setTimeout(() => {
      guardTimerRef.current = null
      revealGuardRef.current = false
      setRevealGuard(false)
    }, REVEAL_GUARD_MS)
  }, [])

  /** 第二步：显示完意思后，确认「下一个词」或纠正「选错了」 */
  const submitVerdict = useCallback(
    async (action: 'wrong' | 'next'): Promise<void> => {
      if (
        busyRef.current ||
        leavingRef.current ||
        phaseRef.current !== 'revealed' ||
        revealGuardRef.current
      ) {
        return
      }
      const chosen = initialChoiceRef.current
      if (!chosen) return

      const nowElapsed = Math.max(0, Date.now() - appearedAtRef.current)
      let raw: number
      let revealStage: RevealStage
      let elapsedMs: number

      if (isSentence) {
        if (chosen === 'know') {
          raw = action === 'next' ? 2 : 1
          elapsedMs = action === 'next' ? choiceElapsedRef.current : nowElapsed
        } else {
          raw = action === 'next' ? 1 : 2
          elapsedMs = nowElapsed
        }
        revealStage = 2
      } else if (chosen === 'know') {
        if (action === 'next') {
          // 在看到释义和翻译前已判断「认识」，按冷回忆（revealStage=1）和判断时刻耗时评分
          raw = 3
          revealStage = 1
          elapsedMs = choiceElapsedRef.current
        } else {
          // 看到意思后发现「选错了」→ 按不认识（Again）重新学习
          raw = 1
          revealStage = hasContext ? 2 : 1
          elapsedMs = nowElapsed
        }
      } else {
        if (action === 'next') {
          raw = 1
          revealStage = hasContext ? 2 : 1
          elapsedMs = nowElapsed
        } else {
          // 先误选了「不认识」，看释义后纠正「选错了（其实认识）」→ 保守记 Hard(2)
          raw = 2
          revealStage = hasContext ? 2 : 1
          elapsedMs = nowElapsed
        }
      }

      leavingRef.current = true
      setLeaving(true)
      wordStopRef.current()
      sentenceStopRef.current()
      const [ok] = await Promise.all([
        onGradeRef.current({ raw, revealStage, elapsedMs }).catch(() => false),
        new Promise<void>((resolve) => {
          window.setTimeout(resolve, prefersReducedMotion() ? 0 : LEAVE_MS)
        })
      ])
      if (!ok) {
        leavingRef.current = false
        setLeaving(false)
      }
    },
    [hasContext, isSentence]
  )

  useEffect(() => {
    if (!active) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.repeat) return
      if (event.altKey || event.ctrlKey || event.metaKey) return
      if (document.querySelector('.modal-backdrop')) return
      const target = event.target as HTMLElement | null
      if (target) {
        const tag = target.tagName
        if (
          target.isContentEditable ||
          tag === 'INPUT' ||
          tag === 'TEXTAREA' ||
          tag === 'SELECT' ||
          tag === 'BUTTON' ||
          tag === 'A'
        ) {
          return
        }
      }

      if (event.key === 'ArrowLeft') {
        event.preventDefault()
        onUndoRef.current()
        return
      }

      const pressed = bindingFromEvent(event)
      if (wordBindingRef.current && sameBinding(pressed, wordBindingRef.current)) {
        if (!wordText) return
        event.preventDefault()
        wordToggleRef.current()
        return
      }
      if (sentenceBindingRef.current && sameBinding(pressed, sentenceBindingRef.current)) {
        if (!sentenceText) return
        event.preventDefault()
        sentenceToggleRef.current()
        return
      }

      const isSpace = event.key === ' ' || event.code === 'Space'
      const isEnter = event.key === 'Enter'

      if (phaseRef.current === 'front') {
        if (event.key === '1') {
          event.preventDefault()
          chooseOnFront('dont-know')
          return
        }
        if (event.key === '2' || event.key === '3' || isSpace || isEnter) {
          event.preventDefault()
          chooseOnFront('know')
          return
        }
        return
      }

      // phase === 'revealed'
      if (isSpace || isEnter) {
        event.preventDefault()
        void submitVerdict('next')
        return
      }
      if (initialChoiceRef.current === 'know') {
        if (event.key === '1') {
          event.preventDefault()
          void submitVerdict('wrong')
        } else if (event.key === '2' || event.key === '3') {
          event.preventDefault()
          void submitVerdict('next')
        }
      } else if (initialChoiceRef.current === 'dont-know') {
        if (event.key === '2' || event.key === '3') {
          event.preventDefault()
          void submitVerdict('wrong')
        } else if (event.key === '1') {
          event.preventDefault()
          void submitVerdict('next')
        }
      }
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [active, chooseOnFront, sentenceText, submitVerdict, wordText])

  // 进入新复习卡的默认自动朗读（三档：sentence 默认读原句 / word 读单词 / off 关闭；失败静默不打扰）
  const autoPlayedKeyRef = useRef<string | null>(null)
  const autoPlayTargetKind: 'sentence' | 'word' | null =
    reviewAutoPlay === 'off'
      ? null
      : reviewAutoPlay === 'sentence'
        ? sentenceText
          ? 'sentence'
          : !isSentence && wordText
            ? 'word'
            : null
        : !isSentence && wordText
          ? 'word'
          : null

  useEffect(() => {
    if (!active || !autoPlayTargetKind || phaseRef.current !== 'front') return
    const targetText = autoPlayTargetKind === 'sentence' ? sentenceText : wordText
    if (!targetText) return
    const key = `${card.id}\u0000${autoPlayTargetKind}\u0000${targetText}`
    if (autoPlayedKeyRef.current === key) return
    const timer = window.setTimeout(() => {
      if (phaseRef.current !== 'front' || document.querySelector('.modal-backdrop')) return
      autoPlayedKeyRef.current = key
      if (autoPlayTargetKind === 'sentence') {
        void sentencePlayRef.current({ silentError: true })
      } else {
        void wordPlayRef.current({ silentError: true })
      }
    }, 70)
    return () => window.clearTimeout(timer)
  }, [active, autoPlayTargetKind, card.id, sentenceText, wordText])

  // 停留过的卡才预取：未在自动播放的那一格提前合成，点击时零等待
  useEffect(() => {
    if (!wordText) return
    if (active && autoPlayTargetKind === 'word') return
    wordPrefetchRef.current(600)
  }, [active, autoPlayTargetKind, wordText])
  useEffect(() => {
    if (!sentenceText) return
    if (active && autoPlayTargetKind === 'sentence') return
    sentencePrefetchRef.current(900)
  }, [active, autoPlayTargetKind, sentenceText])

  const runGenerateTranslation = useCallback(
    async (force = false): Promise<void> => {
      if (!hasContext) return
      const api = window.api?.review?.generateTranslation
      if (typeof api !== 'function') return
      const targetId = card.id
      const targetContext = card.context
      const key = `${targetId}\u0000${targetContext}`
      if (translationInflightRef.current) return
      if (!force && translationAttemptedKeyRef.current === key) return

      translationAttemptedKeyRef.current = key
      translationInflightRef.current = true
      setTranslationStatus('loading')
      setTranslationError(null)
      try {
        const result = await api(targetId, targetContext)
        if (result.ok && result.translation) {
          onContentFilledRef.current?.(targetId, targetContext, {
            contextTranslation: result.translation,
            ...(result.gloss ? { gloss: result.gloss } : {})
          })
        }
        if (!aliveRef.current || contentKeyRef.current !== key) return
        if (result.ok && result.translation) {
          setFilledContent({
            key,
            translation: result.translation,
            gloss: result.gloss ?? ''
          })
          setTranslationStatus('idle')
          setTranslationError(null)
        } else {
          setTranslationStatus('error')
          setTranslationError(result.message ?? '请检查设置中的模型配置')
        }
      } catch (err) {
        if (!aliveRef.current || contentKeyRef.current !== key) return
        setTranslationStatus('error')
        setTranslationError(err instanceof Error ? err.message : String(err))
      } finally {
        translationInflightRef.current = false
      }
    },
    [card.context, card.id, hasContext]
  )

  useEffect(() => {
    setTranslationStatus('idle')
    setTranslationError(null)
    translationInflightRef.current = false
  }, [contentKey])

  // 缺整句翻译时自动调 API 大模型补全：正面停留 450ms 预取，揭示时若尚未开始则立即触发
  useEffect(() => {
    if (!hasContext || translationReady) return
    if (typeof window.api?.review?.generateTranslation !== 'function') return
    if (phase === 'revealed') {
      void runGenerateTranslation(false)
      return
    }
    const timer = window.setTimeout(() => {
      void runGenerateTranslation(false)
    }, 450)
    return () => window.clearTimeout(timer)
  }, [hasContext, phase, runGenerateTranslation, translationReady])

  const wordError = wordSlot.error
  const sentenceError = sentenceSlot.error
  useEffect(() => {
    if (!wordError) return
    onNotifyRef.current?.(`朗读失败：${wordError}`)
  }, [wordError])
  useEffect(() => {
    if (!sentenceError) return
    onNotifyRef.current?.(`朗读失败：${sentenceError}`)
  }, [sentenceError])

  const revealed = phase === 'revealed'
  const glossVisible = !isSentence && revealed
  const translationVisible = revealed && hasContext
  const segmentValue = !revealed ? 0 : bareWord ? 1 : 2

  const sourceParts: string[] = []
  if (card.bookTitle) sourceParts.push(`《${card.bookTitle}》`)
  if (card.chapterLabel) sourceParts.push(card.chapterLabel)
  const sourceText = sourceParts.join(' · ')
  const contextCount = item.contexts.length
  const kindLabel = card.kind === 'sentence' ? '句子' : card.kind === 'phrase' ? '词组' : '单词'
  const stageLabel =
    item.srs.reps === 0
      ? '新卡'
      : item.srs.state === 1 || item.srs.state === 3
        ? '学习中'
        : `复习 ${item.srs.reps} 次`
  const dailyScore = Math.max(0, Math.min(DAILY_PASS_SCORE, item.srs.dailyScore ?? 0))

  return (
    <div
      ref={sceneRef}
      className={`review-card-scene${
        entranceMotion === 'transition' ? ' review-card-scene--enter' : ''
      }${leaving ? ' is-leaving' : ''}`}
    >
      <article
        ref={cardRef}
        className={`review-card${leaving ? ' is-leaving' : ''}`}
        data-review-card={card.id}
        data-kind={card.kind}
        data-phase={phase}
        data-choice={initialChoice ?? ''}
        data-segment={segmentValue}
        data-locked={revealGuard ? 'true' : 'false'}
        data-leaving={leaving ? 'true' : 'false'}
        {...tiltHandlers}
      >
      <div className="review-card__meta">
        <div className="review-card__meta-tags">
          <span className={`review-card__badge review-card__badge--${card.kind}`}>{kindLabel}</span>
          <span className="review-card__badge review-card__badge--quiet">{stageLabel}</span>
          {!isSentence && (
            <span
              className={`review-card__badge review-card__badge--score${dailyScore > 0 ? ' is-progress' : ''}`}
              title={`今日分数线 ${DAILY_PASS_SCORE} 分（不认识清零，Hard +1 / Good +2 / Easy +3，过线后今天不再出现）`}
            >
              今日 {dailyScore}/{DAILY_PASS_SCORE}
            </span>
          )}
          {contextCount > 1 && (
            <span className="review-card__badge review-card__badge--quiet">
              {contextCount} 语境轮换
            </span>
          )}
        </div>
        {onEdit && (
          <button
            type="button"
            className="review-card__edit-btn"
            title="修改这张卡片的内容"
            aria-label="修改这张卡片"
            onClick={(event) => {
              event.currentTarget.blur()
              onEdit()
            }}
          >
            <Icon name="pencil" size={12} />
            修改
          </button>
        )}
      </div>

      <div className="review-card__body">
        {contextParts && (
          <div className="review-card__context-wrap">
            <p className="review-card__context">
              {contextParts.segments.map((seg, idx) =>
                seg.hit ? (
                  <span key={idx} className="review-card__hit">
                    {seg.text}
                  </span>
                ) : (
                  <Fragment key={idx}>{seg.text}</Fragment>
                )
              )}
            </p>
            <div className="review-card__sounds" role="group" aria-label="发音控制">
              {!isSentence && (
                <SoundButton
                  kind="单词"
                  label={card.kind === 'phrase' ? '词组读音' : '单词读音'}
                  phase={wordSlot.phase}
                  shortcut={wordBinding ? formatBinding(wordBinding) : null}
                  onClick={wordSlot.toggle}
                />
              )}
              <SoundButton
                kind="整句"
                label="句子读音"
                phase={sentenceSlot.phase}
                shortcut={sentenceBinding ? formatBinding(sentenceBinding) : null}
                onClick={sentenceSlot.toggle}
              />
            </div>
          </div>
        )}

        {/* 仅在没有语境句的纯裸词卡时兜底显示词头；有语境句时一出来就显示句子，不重复占一行 */}
        {bareWord && (
          <div className="review-card__head">
            <span className="review-card__word">{card.surface}</span>
            {phonetic && <span className="review-card__phonetic">{phonetic}</span>}
            <SoundButton
              kind="单词"
              label={card.kind === 'phrase' ? '词组读音' : '单词读音'}
              phase={wordSlot.phase}
              shortcut={wordBinding ? formatBinding(wordBinding) : null}
              onClick={wordSlot.toggle}
            />
          </div>
        )}

        {/* 第 1 行：句中意思（句子卡没有这一行） */}
        {glossVisible && (
          <div className="review-card__line review-card__line--gloss">
            <span className="review-card__rule" aria-hidden="true" />
            <span className="review-card__line-label">句中释义</span>
            {glossReady ? (
              <p className="review-card__gloss">{effectiveGloss}</p>
            ) : (
              <p className="review-card__gloss review-card__gloss--empty">
                释义未生成<span className="review-card__aside">（可点右上角「修改」补充）</span>
              </p>
            )}
          </div>
        )}

        {/* 第 3 行：整句翻译 */}
        {translationVisible && (
          <div
            className={`review-card__line review-card__line--translation${
              glossVisible ? '' : ' review-card__line--ruled'
            }`}
          >
            {!glossVisible && <span className="review-card__rule" aria-hidden="true" />}
            <span className="review-card__line-label">整句翻译</span>
            {translationReady ? (
              <p className="review-card__translation">{effectiveTranslation}</p>
            ) : translationStatus === 'loading' ? (
              <p
                className="review-card__translation review-card__translation--loading"
                aria-live="polite"
              >
                <span className="review-card__translation-spin" aria-hidden="true" />
                <span>正在用 AI 生成整句翻译…</span>
              </p>
            ) : (
              <div className="review-card__translation-empty-row">
                <p className="review-card__translation review-card__translation--empty">
                  翻译未生成
                  {translationError && (
                    <span className="review-card__aside">（{translationError}）</span>
                  )}
                </p>
                <button
                  type="button"
                  className="review-card__retry-btn"
                  onClick={(event) => {
                    event.currentTarget.blur()
                    void runGenerateTranslation(true)
                  }}
                >
                  <Icon name="sparkles" size={11} />
                  {translationStatus === 'error' ? '重新生成' : 'AI 生成'}
                </button>
              </div>
            )}
          </div>
        )}

        {/* 出处：情景记忆是最强的提取线索 + #9 回书中原位 */}
        {revealed && (sourceText || contextCount > 1 || (card.bookId && card.cfi && onJumpToBook)) && (
          <div className="review-card__source">
            {sourceText && <span className="review-card__chip">{sourceText}</span>}
            {contextCount > 1 && (
              <span className="review-card__chip review-card__chip--quiet">{contextCount} 个语境</span>
            )}
            {card.bookId && card.cfi && onJumpToBook && (
              <button
                type="button"
                className="review-card__jump-btn"
                data-review-jump-book
                disabled={busy || leaving}
                onClick={(event) => {
                  event.currentTarget.blur()
                  onJumpToBook(card)
                }}
                title="在侧边原书磁贴窗口中定位高亮这一处（仅浏览，不计入书库阅读进度）"
              >
                <Icon name="book" size={11} />
                回书中原位
              </button>
            )}
          </div>
        )}

        {!revealed ? (
          <div className="review-card__decision">
            <p className="review-card__lock is-unlocked">
              {isSentence
                ? '先判断是否看懂这句 · 按 1 没懂，按 2 或空格懂了'
                : '先判断你是否认识 · 按 1 不认识，按 2 或空格认识'}
            </p>
            <div
              className="review-card__grades review-card__grades--two"
              role="group"
              aria-label={isSentence ? '精读前置判断' : '认识与否判断'}
            >
              <button
                type="button"
                className="review-card__grade review-card__grade--dont-know"
                data-choice="dont-know"
                disabled={busy || leaving}
                onClick={(event) => {
                  event.currentTarget.blur()
                  chooseOnFront('dont-know')
                }}
                aria-label={`${isSentence ? '没懂' : '不认识'}，快捷键 1`}
              >
                <span className="review-card__grade-key" aria-hidden="true">
                  1
                </span>
                <span className="review-card__grade-label">
                  {isSentence ? '没懂' : '不认识'}
                </span>
                <span className="review-card__grade-days">
                  {isSentence ? '查看整句翻译' : '显示意思'}
                </span>
              </button>
              <button
                type="button"
                className="review-card__grade review-card__grade--know"
                data-choice="know"
                disabled={busy || leaving}
                onClick={(event) => {
                  event.currentTarget.blur()
                  chooseOnFront('know')
                }}
                aria-label={`${isSentence ? '懂了' : '认识'}，快捷键 2 或 空格`}
              >
                <span className="review-card__grade-key" aria-hidden="true">
                  空格
                </span>
                <span className="review-card__grade-label">
                  {isSentence ? '懂了' : '认识'}
                </span>
                <span className="review-card__grade-days">
                  {isSentence ? '显示翻译核对' : '显示意思核对'}
                </span>
              </button>
            </div>
          </div>
        ) : (
          <div className="review-card__decision">
            <p className="review-card__lock is-unlocked review-card__verdict" aria-live="polite">
              <span className={`review-card__verdict-pill is-${initialChoice}`}>
                {initialChoice === 'know'
                  ? isSentence
                    ? '已选「懂了」'
                    : '已选「认识」'
                  : isSentence
                    ? '已选「没懂」'
                    : '已选「不认识」'}
              </span>
              <span>
                {initialChoice === 'know'
                  ? `核对意思后，按 1 选错了 · 按空格${isSentence ? '下一句' : '下一个词'}`
                  : `看看意思记一下 · 按 2 选错了 · 按空格${isSentence ? '下一句' : '下一个词'}`}
              </span>
            </p>
            <div
              className="review-card__grades review-card__grades--two"
              role="group"
              aria-label="核对后确认"
            >
              <button
                type="button"
                className={`review-card__grade ${
                  initialChoice === 'know'
                    ? 'review-card__grade--wrong'
                    : 'review-card__grade--recover'
                }`}
                data-action="wrong"
                disabled={revealGuard || busy || leaving}
                onClick={(event) => {
                  event.currentTarget.blur()
                  void submitVerdict('wrong')
                }}
                aria-label={`选错了，快捷键 ${initialChoice === 'know' ? '1' : '2'}`}
              >
                <span className="review-card__grade-key" aria-hidden="true">
                  {initialChoice === 'know' ? '1' : '2'}
                </span>
                <span className="review-card__grade-label">选错了</span>
                <span className="review-card__grade-days">
                  {initialChoice === 'know'
                    ? isSentence
                      ? '记为没懂 · 明天再来'
                      : '记为不认识 · 分数清零'
                    : isSentence
                      ? '其实懂了 · 下一阶梯'
                      : item.preview[2] > 0
                        ? `其实认识 · 今日通关 (${formatInterval(item.preview[2])})`
                        : '其实认识 · 今日继续'}
                </span>
              </button>
              <button
                type="button"
                className={`review-card__grade review-card__grade--next ${
                  initialChoice === 'know'
                    ? 'review-card__grade--next-know'
                    : 'review-card__grade--next-unknown'
                }`}
                data-action="next"
                disabled={revealGuard || busy || leaving}
                onClick={(event) => {
                  event.currentTarget.blur()
                  void submitVerdict('next')
                }}
                aria-label={`${isSentence ? '下一句' : '下一个词'}，快捷键 空格`}
              >
                <span className="review-card__grade-key" aria-hidden="true">
                  空格
                </span>
                <span className="review-card__grade-label">
                  {isSentence ? '下一句' : '下一个词'}
                </span>
                <span className="review-card__grade-days">
                  {initialChoice === 'know'
                    ? isSentence
                      ? '确认懂了 · 推进阶梯'
                      : item.preview[3] > 0
                        ? `确认认识 · 今日通关 (${formatInterval(item.preview[3])})`
                        : '确认认识 · 今日继续'
                    : isSentence
                      ? '记为没懂 · 明天再来'
                      : '记为不认识 · 分数清零'}
                </span>
              </button>
            </div>
          </div>
        )}
      </div>
      </article>
    </div>
  )
}
