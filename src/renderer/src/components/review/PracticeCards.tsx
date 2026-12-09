/**
 * 分组专练三种交互卡片（极速速刷 / 听音辨义 / 语境拼写）与共用发音/倾斜 Hook。
 */
import { Fragment, useCallback, useEffect, useRef, useState } from 'react'
import type { ReviewAutoPlayMode, ReviewQueueItem } from '@core/types'
import { bindingFromEvent, formatBinding, sameBinding } from '@core/shortcuts'
import { Icon } from '../Icon'
import SoundButton from '../SoundButton'
import { useAppearance } from '../../lib/appearance'
import { isInteractiveInputFocused } from '../../lib/dom-utils'
import { useShortcuts } from '../../lib/shortcuts-store'
import { splitContextSegments, type ContextSegment } from '../../lib/review-context'
import { useCardTilt } from '../../lib/use-card-tilt'
import { useTtsSlot } from '../../lib/use-tts-slot'

function buildSpellMask(surface: string, showHint: boolean): string {
  const words = surface.trim().split(/\s+/).filter(Boolean)
  if (!words.length) return '______'
  return words
    .map((word) => {
      const len = word.length
      if (!showHint) return '_'.repeat(Math.max(3, Math.min(len, 10)))
      if (len <= 1) return word
      const middle = ' _'.repeat(Math.min(len - 1, 7))
      return `${word[0]}${middle}`
    })
    .join('  ')
}

function renderHitSegments(segments: readonly ContextSegment[]): React.JSX.Element[] {
  return segments.map((seg, idx) =>
    seg.hit ? (
      <span key={idx} className="review-card__hit">
        {seg.text}
      </span>
    ) : (
      <Fragment key={idx}>{seg.text}</Fragment>
    )
  )
}

function renderMaskedSegments(
  segments: readonly ContextSegment[],
  singleMask: string,
  showHint: boolean
): React.JSX.Element[] {
  const hitCount = segments.filter((seg) => seg.hit).length
  return segments.map((seg, idx) =>
    seg.hit ? (
      <span key={idx} className="practice__cloze-blank" aria-label="遮盖的目标词">
        {hitCount === 1 ? singleMask : buildSpellMask(seg.text, showHint)}
      </span>
    ) : (
      <Fragment key={idx}>{seg.text}</Fragment>
    )
  )
}

function normalizeSpellAnswer(text: string): string {
  return text.trim().replace(/\s+/g, ' ').toLowerCase()
}

export interface PracticeSubCardProps {
  item: ReviewQueueItem
  active: boolean
  onDone: (passed: boolean) => void
  onUndo: () => void
  onEdit: () => void
  onNotify: (text: string) => void
}

function usePracticeAudioAndTilt(
  card: ReviewQueueItem['card'],
  opts: { active: boolean; autoPlay: ReviewAutoPlayMode }
) {
  const isSentence = card.kind === 'sentence'
  const wordText = isSentence ? '' : card.surface.trim()
  const sentenceText = card.context.trim()
  const wordSlot = useTtsSlot(wordText, 'word')
  const sentenceSlot = useTtsSlot(sentenceText, 'sentence')
  const shortcuts = useShortcuts()
  const sceneRef = useRef<HTMLDivElement | null>(null)
  const cardRef = useRef<HTMLElement | null>(null)
  const { pointerHandlers } = useCardTilt({ sceneRef, cardRef, disabled: !opts.active })

  const wordPlayRef = useRef(wordSlot.play)
  wordPlayRef.current = wordSlot.play
  const sentencePlayRef = useRef(sentenceSlot.play)
  sentencePlayRef.current = sentenceSlot.play
  const wordToggleRef = useRef(wordSlot.toggle)
  wordToggleRef.current = wordSlot.toggle
  const sentenceToggleRef = useRef(sentenceSlot.toggle)
  sentenceToggleRef.current = sentenceSlot.toggle
  const stopWord = wordSlot.stop
  const stopSentence = sentenceSlot.stop
  const stopAll = useCallback(() => {
    stopWord()
    stopSentence()
  }, [stopSentence, stopWord])

  const autoPlayedRef = useRef<string | null>(null)
  useEffect(() => {
    if (!opts.active || opts.autoPlay === 'off') return
    const playSentence = opts.autoPlay === 'sentence' && Boolean(sentenceText)
    const target = playSentence ? sentenceText : !isSentence ? wordText : ''
    if (!target) return
    const modeTag = playSentence ? 'sentence' : 'word'
    const key = `${card.id}\u0000${modeTag}\u0000${target}`
    if (autoPlayedRef.current === key) return
    const timer = window.setTimeout(() => {
      if (document.querySelector('.modal-backdrop')) return
      autoPlayedRef.current = key
      if (playSentence) void sentencePlayRef.current({ silentError: true })
      else void wordPlayRef.current({ silentError: true })
    }, 70)
    return () => window.clearTimeout(timer)
  }, [card.id, isSentence, opts.active, opts.autoPlay, sentenceText, wordText])

  return {
    isSentence,
    wordText,
    sentenceText,
    wordSlot,
    sentenceSlot,
    wordToggleRef,
    sentenceToggleRef,
    stopAll,
    shortcuts,
    sceneRef,
    cardRef,
    pointerHandlers
  }
}

export function SpeedPracticeCard({
  item,
  active,
  onDone,
  onUndo,
  onEdit,
  onNotify
}: PracticeSubCardProps): React.JSX.Element {
  const card = item.card
  const { reviewAutoPlay } = useAppearance()
  const {
    isSentence,
    wordText,
    sentenceText,
    wordSlot,
    sentenceSlot,
    wordToggleRef,
    sentenceToggleRef,
    stopAll,
    shortcuts,
    sceneRef,
    cardRef,
    pointerHandlers
  } = usePracticeAudioAndTilt(card, { active, autoPlay: reviewAutoPlay })

  const onDoneRef = useRef(onDone)
  onDoneRef.current = onDone
  const onUndoRef = useRef(onUndo)
  onUndoRef.current = onUndo
  const shortcutsRef = useRef(shortcuts)
  shortcutsRef.current = shortcuts

  useEffect(() => {
    if (wordSlot.error) onNotify(`朗读失败：${wordSlot.error}`)
  }, [onNotify, wordSlot.error])
  useEffect(() => {
    if (sentenceSlot.error) onNotify(`朗读失败：${sentenceSlot.error}`)
  }, [onNotify, sentenceSlot.error])

  useEffect(() => {
    if (!active) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.repeat) return
      if (event.altKey || event.ctrlKey || event.metaKey) return
      if (document.querySelector('.modal-backdrop')) return
      if (isInteractiveInputFocused(event.target, { includeButtons: true })) return

      if (event.key === 'ArrowLeft') {
        event.preventDefault()
        stopAll()
        onUndoRef.current()
        return
      }
      const pressed = bindingFromEvent(event)
      if (pressed && shortcutsRef.current.reviewSpeakWord && sameBinding(pressed, shortcutsRef.current.reviewSpeakWord)) {
        if (!wordText) return
        event.preventDefault()
        wordToggleRef.current()
        return
      }
      if (pressed && shortcutsRef.current.reviewSpeakSentence && sameBinding(pressed, shortcutsRef.current.reviewSpeakSentence)) {
        if (!sentenceText) return
        event.preventDefault()
        sentenceToggleRef.current()
        return
      }
      if (event.key === '1') {
        event.preventDefault()
        stopAll()
        onDoneRef.current(false)
      } else if (event.key === '2' || event.key === '3' || event.key === ' ' || event.key === 'Enter') {
        event.preventDefault()
        stopAll()
        onDoneRef.current(true)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [active, sentenceText, sentenceToggleRef, stopAll, wordText, wordToggleRef])

  const contextParts = card.context.trim() ? splitContextSegments(card) : null
  const wordKeyLabel = shortcuts.reviewSpeakWord ? formatBinding(shortcuts.reviewSpeakWord) : null
  const sentenceKeyLabel = shortcuts.reviewSpeakSentence
    ? formatBinding(shortcuts.reviewSpeakSentence)
    : null
  const kindLabel = card.kind === 'sentence' ? '句子' : card.kind === 'phrase' ? '词组' : '单词'

  return (
    <div ref={sceneRef} className="review-card-scene">
      <article ref={cardRef} className="review-card" data-kind={card.kind} {...pointerHandlers}>
        <div className="review-card__meta">
          <div className="review-card__meta-tags">
            <span className={`review-card__badge review-card__badge--${card.kind}`}>{kindLabel}</span>
            <span className="review-card__badge review-card__badge--quiet">极速速刷</span>
            {card.bookTitle && (
              <span className="review-card__badge review-card__badge--quiet">《{card.bookTitle}》</span>
            )}
          </div>
          <button type="button" className="review-card__edit-btn" onClick={onEdit}>
            <Icon name="pencil" size={12} />
            修改
          </button>
        </div>

        <div className="review-card__body">
          {contextParts ? (
            <div className="review-card__context-wrap">
              <p className="review-card__context">
                {renderHitSegments(contextParts.segments)}
              </p>
              <div className="review-card__sounds">
                {!isSentence && (
                  <SoundButton
                    kind="单词"
                    label={card.kind === 'phrase' ? '词组读音' : '单词读音'}
                    phase={wordSlot.phase}
                    shortcut={wordKeyLabel}
                    onClick={wordSlot.toggle}
                  />
                )}
                <SoundButton
                  kind="整句"
                  label="句子读音"
                  phase={sentenceSlot.phase}
                  shortcut={sentenceKeyLabel}
                  onClick={sentenceSlot.toggle}
                />
              </div>
            </div>
          ) : (
            <div className="review-card__head">
              <span className="review-card__word">{card.surface}</span>
              {!isSentence && (
                <SoundButton
                  kind="单词"
                  label={card.kind === 'phrase' ? '词组读音' : '单词读音'}
                  phase={wordSlot.phase}
                  shortcut={wordKeyLabel}
                  onClick={wordSlot.toggle}
                />
              )}
            </div>
          )}

          {!isSentence && (
            <div className="review-card__line review-card__line--gloss">
              <span className="review-card__rule" aria-hidden="true" />
              <span className="review-card__line-label">句中释义</span>
              <p className={`review-card__gloss${card.gloss.trim() ? '' : ' review-card__gloss--empty'}`}>
                {card.gloss.trim() || '释义未填写'}
              </p>
            </div>
          )}

          {card.contextTranslation.trim() && (
            <div className={`review-card__line review-card__line--translation${isSentence ? ' review-card__line--ruled' : ''}`}>
              {isSentence && <span className="review-card__rule" aria-hidden="true" />}
              <span className="review-card__line-label">整句翻译</span>
              <p className="review-card__translation">{card.contextTranslation}</p>
            </div>
          )}

          <div className="review-card__decision">
            <div className="review-card__grades review-card__grades--two">
              <button
                type="button"
                className="review-card__grade review-card__grade--dont-know"
                onClick={(event) => {
                  event.currentTarget.blur()
                  stopAll()
                  onDone(false)
                }}
              >
                <span className="review-card__grade-key" aria-hidden="true">1</span>
                <span className="review-card__grade-label">没记住</span>
                <span className="review-card__grade-days">稍后再刷一遍</span>
              </button>
              <button
                type="button"
                className="review-card__grade review-card__grade--know"
                onClick={(event) => {
                  event.currentTarget.blur()
                  stopAll()
                  onDone(true)
                }}
              >
                <span className="review-card__grade-key" aria-hidden="true">空格</span>
                <span className="review-card__grade-label">过了</span>
                <span className="review-card__grade-days">下一张</span>
              </button>
            </div>
          </div>
        </div>
      </article>
    </div>
  )
}

export function ListenPracticeCard({
  item,
  active,
  onDone,
  onUndo,
  onEdit,
  onNotify
}: PracticeSubCardProps): React.JSX.Element {
  const card = item.card
  const {
    isSentence,
    wordText,
    sentenceText,
    wordSlot,
    sentenceSlot,
    wordToggleRef,
    sentenceToggleRef,
    stopAll,
    shortcuts,
    sceneRef,
    cardRef,
    pointerHandlers
  } = usePracticeAudioAndTilt(card, {
    active,
    autoPlay: card.kind === 'sentence' ? 'sentence' : 'word'
  })

  const [phase, setPhase] = useState<'front' | 'revealed'>('front')
  const [choice, setChoice] = useState<'dont-know' | 'know' | null>(null)
  const phaseRef = useRef(phase)
  phaseRef.current = phase
  const choiceRef = useRef(choice)
  choiceRef.current = choice

  const onDoneRef = useRef(onDone)
  onDoneRef.current = onDone
  const onUndoRef = useRef(onUndo)
  onUndoRef.current = onUndo
  const shortcutsRef = useRef(shortcuts)
  shortcutsRef.current = shortcuts

  useEffect(() => {
    if (wordSlot.error) onNotify(`朗读失败：${wordSlot.error}`)
  }, [onNotify, wordSlot.error])
  useEffect(() => {
    if (sentenceSlot.error) onNotify(`朗读失败：${sentenceSlot.error}`)
  }, [onNotify, sentenceSlot.error])

  const reveal = useCallback((picked: 'dont-know' | 'know') => {
    if (phaseRef.current !== 'front') return
    phaseRef.current = 'revealed'
    choiceRef.current = picked
    setPhase('revealed')
    setChoice(picked)
  }, [])

  const finish = useCallback((action: 'next' | 'wrong') => {
    const picked = choiceRef.current ?? 'know'
    const passed = action === 'next' ? picked === 'know' : picked === 'dont-know'
    stopAll()
    onDoneRef.current(passed)
  }, [stopAll])

  useEffect(() => {
    if (!active) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.repeat) return
      if (event.altKey || event.ctrlKey || event.metaKey) return
      if (document.querySelector('.modal-backdrop')) return
      if (isInteractiveInputFocused(event.target, { includeButtons: true })) return

      if (event.key === 'ArrowLeft') {
        event.preventDefault()
        stopAll()
        onUndoRef.current()
        return
      }
      const pressed = bindingFromEvent(event)
      if (pressed && shortcutsRef.current.reviewSpeakWord && sameBinding(pressed, shortcutsRef.current.reviewSpeakWord)) {
        if (!wordText) return
        event.preventDefault()
        wordToggleRef.current()
        return
      }
      if (pressed && shortcutsRef.current.reviewSpeakSentence && sameBinding(pressed, shortcutsRef.current.reviewSpeakSentence)) {
        if (!sentenceText) return
        event.preventDefault()
        sentenceToggleRef.current()
        return
      }
      const isNext = event.key === ' ' || event.key === 'Enter'
      if (phaseRef.current === 'front') {
        if (event.key === '1') {
          event.preventDefault()
          reveal('dont-know')
        } else if (event.key === '2' || event.key === '3' || isNext) {
          event.preventDefault()
          reveal('know')
        }
        return
      }
      if (isNext) {
        event.preventDefault()
        finish('next')
      } else if (choiceRef.current === 'know') {
        if (event.key === '1') {
          event.preventDefault()
          finish('wrong')
        } else if (event.key === '2' || event.key === '3') {
          event.preventDefault()
          finish('next')
        }
      } else if (choiceRef.current === 'dont-know') {
        if (event.key === '2' || event.key === '3') {
          event.preventDefault()
          finish('wrong')
        } else if (event.key === '1') {
          event.preventDefault()
          finish('next')
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [active, finish, reveal, sentenceText, sentenceToggleRef, stopAll, wordText, wordToggleRef])

  const contextParts = card.context.trim() ? splitContextSegments(card) : null
  const wordKeyLabel = shortcuts.reviewSpeakWord ? formatBinding(shortcuts.reviewSpeakWord) : null
  const sentenceKeyLabel = shortcuts.reviewSpeakSentence
    ? formatBinding(shortcuts.reviewSpeakSentence)
    : null
  const kindLabel = card.kind === 'sentence' ? '句子' : card.kind === 'phrase' ? '词组' : '单词'
  const revealed = phase === 'revealed'

  return (
    <div ref={sceneRef} className="review-card-scene">
      <article
        ref={cardRef}
        className="review-card"
        data-kind={card.kind}
        data-phase={phase}
        data-choice={choice ?? ''}
        {...pointerHandlers}
      >
        <div className="review-card__meta">
          <div className="review-card__meta-tags">
            <span className={`review-card__badge review-card__badge--${card.kind}`}>{kindLabel}</span>
            <span className="review-card__badge review-card__badge--quiet">听音辨义</span>
          </div>
          <button type="button" className="review-card__edit-btn" onClick={onEdit}>
            <Icon name="pencil" size={12} />
            修改
          </button>
        </div>

        <div className="review-card__body">
          {!revealed ? (
            <div className="practice-listen__front">
              <p className="practice-listen__prompt">
                {isSentence ? '正在隐去句子文本，先听整句再核对' : '已遮住目标词形，先听音回想词义'}
              </p>
              <div className="review-card__sounds">
                {!isSentence && (
                  <SoundButton
                    kind="单词"
                    label={card.kind === 'phrase' ? '听词组读音' : '听单词读音'}
                    phase={wordSlot.phase}
                    shortcut={wordKeyLabel}
                    onClick={wordSlot.toggle}
                  />
                )}
                {sentenceText && (
                  <SoundButton
                    kind="整句"
                    label="听整句提示"
                    phase={sentenceSlot.phase}
                    shortcut={sentenceKeyLabel}
                    onClick={sentenceSlot.toggle}
                  />
                )}
              </div>
              {contextParts && !isSentence && (
                <p className="review-card__context practice-listen__masked-ctx">
                  {renderMaskedSegments(
                    contextParts.segments,
                    buildSpellMask(card.surface, false),
                    false
                  )}
                </p>
              )}
            </div>
          ) : (
            <>
              {contextParts ? (
                <div className="review-card__context-wrap">
                  <p className="review-card__context">
                    {renderHitSegments(contextParts.segments)}
                  </p>
                  <div className="review-card__sounds">
                    {!isSentence && (
                      <SoundButton
                        kind="单词"
                        label={card.kind === 'phrase' ? '词组读音' : '单词读音'}
                        phase={wordSlot.phase}
                        shortcut={wordKeyLabel}
                        onClick={wordSlot.toggle}
                      />
                    )}
                    <SoundButton
                      kind="整句"
                      label="句子读音"
                      phase={sentenceSlot.phase}
                      shortcut={sentenceKeyLabel}
                      onClick={sentenceSlot.toggle}
                    />
                  </div>
                </div>
              ) : (
                <div className="review-card__head">
                  <span className="review-card__word">{card.surface}</span>
                  <SoundButton
                    kind="单词"
                    label={card.kind === 'phrase' ? '词组读音' : '单词读音'}
                    phase={wordSlot.phase}
                    shortcut={wordKeyLabel}
                    onClick={wordSlot.toggle}
                  />
                </div>
              )}

              {!isSentence && (
                <div className="review-card__line review-card__line--gloss">
                  <span className="review-card__rule" aria-hidden="true" />
                  <span className="review-card__line-label">句中释义</span>
                  <p className={`review-card__gloss${card.gloss.trim() ? '' : ' review-card__gloss--empty'}`}>
                    {card.gloss.trim() || '释义未填写'}
                  </p>
                </div>
              )}

              {card.contextTranslation.trim() && (
                <div className={`review-card__line review-card__line--translation${isSentence ? ' review-card__line--ruled' : ''}`}>
                  {isSentence && <span className="review-card__rule" aria-hidden="true" />}
                  <span className="review-card__line-label">整句翻译</span>
                  <p className="review-card__translation">{card.contextTranslation}</p>
                </div>
              )}
            </>
          )}

          {!revealed ? (
            <div className="review-card__decision">
              <div className="review-card__grades review-card__grades--two">
                <button
                  type="button"
                  className="review-card__grade review-card__grade--dont-know"
                  onClick={(event) => {
                    event.currentTarget.blur()
                    reveal('dont-know')
                  }}
                >
                  <span className="review-card__grade-key" aria-hidden="true">1</span>
                  <span className="review-card__grade-label">没听出</span>
                  <span className="review-card__grade-days">显示拼写与释义</span>
                </button>
                <button
                  type="button"
                  className="review-card__grade review-card__grade--know"
                  onClick={(event) => {
                    event.currentTarget.blur()
                    reveal('know')
                  }}
                >
                  <span className="review-card__grade-key" aria-hidden="true">空格</span>
                  <span className="review-card__grade-label">听懂了</span>
                  <span className="review-card__grade-days">揭晓核对</span>
                </button>
              </div>
            </div>
          ) : (
            <div className="review-card__decision">
              <div className="review-card__grades review-card__grades--two">
                <button
                  type="button"
                  className={`review-card__grade ${
                    choice === 'know' ? 'review-card__grade--wrong' : 'review-card__grade--recover'
                  }`}
                  onClick={(event) => {
                    event.currentTarget.blur()
                    finish('wrong')
                  }}
                >
                  <span className="review-card__grade-key" aria-hidden="true">
                    {choice === 'know' ? '1' : '2'}
                  </span>
                  <span className="review-card__grade-label">选错了</span>
                  <span className="review-card__grade-days">
                    {choice === 'know' ? '记错，稍后重练' : '其实听对了'}
                  </span>
                </button>
                <button
                  type="button"
                  className="review-card__grade review-card__grade--next-know"
                  onClick={(event) => {
                    event.currentTarget.blur()
                    finish('next')
                  }}
                >
                  <span className="review-card__grade-key" aria-hidden="true">空格</span>
                  <span className="review-card__grade-label">下一张</span>
                  <span className="review-card__grade-days">
                    {choice === 'know' ? '记为听懂' : '稍后重练'}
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

export function SpellPracticeCard({
  item,
  active,
  onDone,
  onUndo,
  onEdit,
  onNotify
}: PracticeSubCardProps): React.JSX.Element {
  const card = item.card
  const { reviewAutoPlay } = useAppearance()
  const {
    wordText,
    sentenceText,
    wordSlot,
    sentenceSlot,
    wordToggleRef,
    sentenceToggleRef,
    stopAll,
    shortcuts,
    sceneRef,
    cardRef,
    pointerHandlers
  } = usePracticeAudioAndTilt(card, { active, autoPlay: 'off' })

  const [answer, setAnswer] = useState('')
  const [hintShown, setHintShown] = useState(false)
  const [checked, setChecked] = useState(false)
  const [correct, setCorrect] = useState(false)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const checkedRef = useRef(checked)
  checkedRef.current = checked
  const correctRef = useRef(correct)
  correctRef.current = correct
  const wordPlayRef = useRef(wordSlot.play)
  wordPlayRef.current = wordSlot.play
  const sentencePlayRef = useRef(sentenceSlot.play)
  sentencePlayRef.current = sentenceSlot.play

  const onDoneRef = useRef(onDone)
  onDoneRef.current = onDone
  const onUndoRef = useRef(onUndo)
  onUndoRef.current = onUndo
  const shortcutsRef = useRef(shortcuts)
  shortcutsRef.current = shortcuts

  useEffect(() => {
    if (!active || checked) return
    const timer = window.setTimeout(() => {
      inputRef.current?.focus()
    }, 30)
    return () => window.clearTimeout(timer)
  }, [active, checked])

  useEffect(() => {
    if (wordSlot.error) onNotify(`朗读失败：${wordSlot.error}`)
  }, [onNotify, wordSlot.error])
  useEffect(() => {
    if (sentenceSlot.error) onNotify(`朗读失败：${sentenceSlot.error}`)
  }, [onNotify, sentenceSlot.error])

  const submitAnswer = useCallback(
    (giveUp = false) => {
      if (checkedRef.current) return
      const ok =
        !giveUp &&
        normalizeSpellAnswer(answer) === normalizeSpellAnswer(card.surface)
      checkedRef.current = true
      correctRef.current = ok
      setChecked(true)
      setCorrect(ok)
      inputRef.current?.blur()
      if (reviewAutoPlay === 'sentence' && sentenceText) {
        void sentencePlayRef.current({ silentError: true })
      } else if (reviewAutoPlay !== 'off' && wordText) {
        void wordPlayRef.current({ silentError: true })
      }
    },
    [answer, card.surface, reviewAutoPlay, sentenceText, wordText]
  )

  const finish = useCallback(
    (passed: boolean) => {
      stopAll()
      onDoneRef.current(passed)
    },
    [stopAll]
  )

  useEffect(() => {
    if (!active) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.repeat) return
      if (event.altKey || event.ctrlKey || event.metaKey) return
      if (document.querySelector('.modal-backdrop')) return

      if (!checkedRef.current) {
        // 拼写输入时仅允许 Tab 切换首字母提示，其它字母交给输入框本身
        if (event.key === 'Tab') {
          event.preventDefault()
          setHintShown(true)
        }
        return
      }
      if (isInteractiveInputFocused(event.target)) return

      if (event.key === 'ArrowLeft') {
        event.preventDefault()
        stopAll()
        onUndoRef.current()
        return
      }
      const pressed = bindingFromEvent(event)
      if (pressed && shortcutsRef.current.reviewSpeakWord && sameBinding(pressed, shortcutsRef.current.reviewSpeakWord)) {
        if (!wordText) return
        event.preventDefault()
        wordToggleRef.current()
        return
      }
      if (pressed && shortcutsRef.current.reviewSpeakSentence && sameBinding(pressed, shortcutsRef.current.reviewSpeakSentence)) {
        if (!sentenceText) return
        event.preventDefault()
        sentenceToggleRef.current()
        return
      }
      if (event.key === ' ' || event.key === 'Enter') {
        event.preventDefault()
        finish(correctRef.current)
      } else if (event.key === '1') {
        event.preventDefault()
        finish(false)
      } else if (event.key === '2' || event.key === '3') {
        event.preventDefault()
        finish(true)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [active, finish, sentenceText, sentenceToggleRef, stopAll, wordText, wordToggleRef])

  const contextParts = card.context.trim() ? splitContextSegments(card) : null
  const wordKeyLabel = shortcuts.reviewSpeakWord ? formatBinding(shortcuts.reviewSpeakWord) : null
  const sentenceKeyLabel = shortcuts.reviewSpeakSentence
    ? formatBinding(shortcuts.reviewSpeakSentence)
    : null
  const kindLabel = card.kind === 'phrase' ? '词组' : '单词'
  const maskText = buildSpellMask(card.surface, hintShown || !card.gloss.trim())

  return (
    <div ref={sceneRef} className="review-card-scene">
      <article
        ref={cardRef}
        className="review-card"
        data-kind={card.kind}
        data-phase={checked ? 'revealed' : 'front'}
        data-choice={checked ? (correct ? 'know' : 'dont-know') : ''}
        {...pointerHandlers}
      >
        <div className="review-card__meta">
          <div className="review-card__meta-tags">
            <span className={`review-card__badge review-card__badge--${card.kind}`}>{kindLabel}</span>
            <span className="review-card__badge review-card__badge--quiet">语境拼写</span>
          </div>
          <button type="button" className="review-card__edit-btn" onClick={onEdit}>
            <Icon name="pencil" size={12} />
            修改
          </button>
        </div>

        <div className="review-card__body">
          <div className="practice-spell__cue">
            <span className="review-card__line-label">释义提示</span>
            <p className={`review-card__gloss${card.gloss.trim() ? '' : ' review-card__gloss--empty'}`}>
              {card.gloss.trim() || `提示：${buildSpellMask(card.surface, true)}`}
            </p>
          </div>

          {contextParts && (
            <p className="review-card__context practice-spell__context">
              {checked
                ? renderHitSegments(contextParts.segments)
                : renderMaskedSegments(
                    contextParts.segments,
                    maskText,
                    hintShown || !card.gloss.trim()
                  )}
            </p>
          )}

          {!checked ? (
            <form
              className="practice-spell__form"
              onSubmit={(event) => {
                event.preventDefault()
                submitAnswer(false)
              }}
            >
              <input
                ref={inputRef}
                type="text"
                className="practice-spell__input"
                value={answer}
                onChange={(event) => setAnswer(event.target.value)}
                placeholder="输入对应的单词或词组，按 Enter 核对"
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
              />
              <div className="practice-spell__bar">
                <div className="practice-spell__tools">
                  {!hintShown && (
                    <button
                      type="button"
                      className="btn btn--small btn--ghost"
                      onClick={() => {
                        setHintShown(true)
                        inputRef.current?.focus()
                      }}
                    >
                      首字母提示（Tab）
                    </button>
                  )}
                  <SoundButton
                    kind="单词"
                    label="听读音"
                    phase={wordSlot.phase}
                    shortcut={wordKeyLabel}
                    onClick={wordSlot.toggle}
                  />
                </div>
                <div className="practice-spell__submits">
                  <button
                    type="button"
                    className="btn btn--small"
                    onClick={() => submitAnswer(true)}
                  >
                    看答案
                  </button>
                  <button
                    type="submit"
                    className="btn btn--small btn--primary"
                    disabled={!answer.trim()}
                  >
                    提交核对
                  </button>
                </div>
              </div>
            </form>
          ) : (
            <>
              <div className="practice-spell__result">
                <span className={`review-card__verdict-pill is-${correct ? 'know' : 'dont-know'}`}>
                  {correct ? '拼写正确' : '继续记一下'}
                </span>
                {!correct && answer.trim() && (
                  <span className="practice-spell__diff">
                    你的输入：<s>{answer.trim()}</s>
                  </span>
                )}
                <span className="practice-spell__answer">
                  正确答案：<strong>{card.surface}</strong>
                </span>
                <div className="review-card__sounds">
                  <SoundButton
                    kind="单词"
                    label={card.kind === 'phrase' ? '词组读音' : '单词读音'}
                    phase={wordSlot.phase}
                    shortcut={wordKeyLabel}
                    onClick={wordSlot.toggle}
                  />
                  {sentenceText && (
                    <SoundButton
                      kind="整句"
                      label="句子读音"
                      phase={sentenceSlot.phase}
                      shortcut={sentenceKeyLabel}
                      onClick={sentenceSlot.toggle}
                    />
                  )}
                </div>
              </div>

              {card.contextTranslation.trim() && (
                <div className="review-card__line review-card__line--translation">
                  <span className="review-card__line-label">整句翻译</span>
                  <p className="review-card__translation">{card.contextTranslation}</p>
                </div>
              )}

              <div className="review-card__decision">
                <div className="review-card__grades review-card__grades--two">
                  <button
                    type="button"
                    className="review-card__grade review-card__grade--dont-know"
                    onClick={(event) => {
                      event.currentTarget.blur()
                      finish(false)
                    }}
                  >
                    <span className="review-card__grade-key" aria-hidden="true">1</span>
                    <span className="review-card__grade-label">稍后再拼一次</span>
                    <span className="review-card__grade-days">排回几张后巩固</span>
                  </button>
                  <button
                    type="button"
                    className="review-card__grade review-card__grade--know"
                    onClick={(event) => {
                      event.currentTarget.blur()
                      finish(true)
                    }}
                  >
                    <span className="review-card__grade-key" aria-hidden="true">空格</span>
                    <span className="review-card__grade-label">记住了，下一张</span>
                    <span className="review-card__grade-days">
                      {correct ? '拼写过关' : '记为已知'}
                    </span>
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      </article>
    </div>
  )
}
