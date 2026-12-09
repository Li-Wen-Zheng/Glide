/**
 * 卡片总览行展开后的详情卡片（释义、原句语境、发音、状态胶囊及单卡操作）。
 */
import { Fragment, useEffect, useRef, useState } from 'react'
import type { CardCatalogCard } from '@core/types'
import { bindingFromEvent, formatBinding, sameBinding } from '@core/shortcuts'
import { Icon } from '../Icon'
import SoundButton from '../SoundButton'
import { splitContextSegments } from '../../lib/review-context'
import { useShortcuts } from '../../lib/shortcuts-store'
import { isInteractiveInputFocused } from '../../lib/dom-utils'
import { useTtsSlot } from '../../lib/use-tts-slot'
import { formatDue } from './catalogFormatters'

export interface CatalogDetailProps {
  card: CardCatalogCard
  busy: boolean
  onNotify: (text: string, kind?: 'ok' | 'bad' | 'info') => void
  onEdit: (card: CardCatalogCard) => void
  onToggleMastered: (card: CardCatalogCard) => void
  onReset: (card: CardCatalogCard) => void
  onDelete: (card: CardCatalogCard) => void
  onJumpToBook?: (card: CardCatalogCard) => void
}

export default function CatalogDetail({
  card,
  busy,
  onNotify,
  onEdit,
  onToggleMastered,
  onReset,
  onDelete,
  onJumpToBook
}: CatalogDetailProps): React.JSX.Element {
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  const wordSlot = useTtsSlot(card.surface, 'word')
  const sentenceSlot = useTtsSlot(card.context, 'sentence')
  const shortcuts = useShortcuts()

  const wordError = wordSlot.error
  const sentenceError = sentenceSlot.error
  useEffect(() => {
    if (wordError) onNotify(`朗读失败：${wordError}`, 'bad')
  }, [wordError, onNotify])
  useEffect(() => {
    if (sentenceError) onNotify(`朗读失败：${sentenceError}`, 'bad')
  }, [sentenceError, onNotify])

  useEffect(() => {
    setConfirmingDelete(false)
  }, [card.id])

  const parts = card.context ? splitContextSegments(card) : null
  const sourceParts: string[] = []
  if (card.bookTitle) sourceParts.push(`《${card.bookTitle}》`)
  if (card.chapterLabel) sourceParts.push(card.chapterLabel)
  const showWord = card.kind !== 'sentence' && Boolean(card.surface.trim())
  const showSentence = Boolean(card.context)
  const dueInfo = formatDue(card.due)
  const wordKeyLabel = shortcuts.reviewSpeakWord ? formatBinding(shortcuts.reviewSpeakWord) : null
  const sentenceKeyLabel = shortcuts.reviewSpeakSentence
    ? formatBinding(shortcuts.reviewSpeakSentence)
    : null

  const wordToggleRef = useRef(wordSlot.toggle)
  wordToggleRef.current = wordSlot.toggle
  const sentenceToggleRef = useRef(sentenceSlot.toggle)
  sentenceToggleRef.current = sentenceSlot.toggle
  const shortcutsRef = useRef(shortcuts)
  shortcutsRef.current = shortcuts

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.repeat) return
      if (document.querySelector('.modal-backdrop')) return
      if (isInteractiveInputFocused(event.target, { includeButtons: true })) return
      const pressed = bindingFromEvent(event)
      if (!pressed) return
      if (
        showWord &&
        shortcutsRef.current.reviewSpeakWord &&
        sameBinding(pressed, shortcutsRef.current.reviewSpeakWord)
      ) {
        event.preventDefault()
        wordToggleRef.current()
        return
      }
      if (
        showSentence &&
        shortcutsRef.current.reviewSpeakSentence &&
        sameBinding(pressed, shortcutsRef.current.reviewSpeakSentence)
      ) {
        event.preventDefault()
        sentenceToggleRef.current()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [showSentence, showWord])

  return (
    <div className="catalog__detail">
      {card.kind !== 'sentence' && (
        <p className="catalog__detail-gloss">
          <span className="catalog__detail-tag">释义</span>
          <span>{card.gloss || '尚未填写释义（可点下方「修改」补充）'}</span>
        </p>
      )}
      {parts ? (
        <p className="catalog__context">
          {parts.segments.map((seg, idx) =>
            seg.hit ? (
              <span key={idx} className="catalog__hit">
                {seg.text}
              </span>
            ) : (
              <Fragment key={idx}>{seg.text}</Fragment>
            )
          )}
        </p>
      ) : (
        <p className="catalog__context catalog__context--empty">暂无原句语境（裸词卡）</p>
      )}
      {card.contextTranslation && (
        <p className="catalog__translation">{card.contextTranslation}</p>
      )}
      <div className="catalog__detail-foot">
        {showWord && (
          <SoundButton
            kind="单词"
            phase={wordSlot.phase}
            shortcut={wordKeyLabel}
            onClick={wordSlot.toggle}
          />
        )}
        {showSentence && (
          <SoundButton
            kind="整句"
            phase={sentenceSlot.phase}
            shortcut={sentenceKeyLabel}
            onClick={sentenceSlot.toggle}
          />
        )}
        <span className="catalog__chip">{sourceParts.join(' · ') || '导入卡片（无出处）'}</span>
        <span className={`catalog__chip${card.mastered ? ' is-mastered' : ''}`}>
          {card.mastered ? '已掌握' : `到期：${dueInfo.text}`}
        </span>
        {card.reps > 0 && (
          <span className="catalog__chip catalog__chip--quiet">复习 {card.reps} 次</span>
        )}
        {card.stability !== null && card.stability > 0 && (
          <span className="catalog__chip catalog__chip--quiet">
            稳定度 {card.stability.toFixed(1)} 天
          </span>
        )}
      </div>

      <div className="catalog__detail-actions">
        {card.bookId && card.cfi && onJumpToBook && (
          <button
            type="button"
            className="catalog__act catalog__act--jump"
            data-catalog-jump-book
            disabled={busy}
            onClick={() => onJumpToBook(card)}
            title="在侧边原书磁贴窗口中定位高亮这一处（仅浏览，不计入书库阅读进度）"
          >
            <Icon name="book" size={12} />
            回书中原位
          </button>
        )}
        <button
          type="button"
          className="catalog__act"
          disabled={busy}
          onClick={() => onEdit(card)}
        >
          <Icon name="pencil" size={12} />
          修改卡片
        </button>
        <button
          type="button"
          className="catalog__act"
          disabled={busy}
          onClick={() => onToggleMastered(card)}
        >
          <Icon name="check" size={12} />
          {card.mastered ? '恢复复习' : '设为已掌握'}
        </button>
        {(card.reps > 0 || card.mastered) && (
          <button
            type="button"
            className="catalog__act"
            disabled={busy}
            onClick={() => onReset(card)}
          >
            重置进度
          </button>
        )}
        {!confirmingDelete ? (
          <button
            type="button"
            className="catalog__act catalog__act--danger"
            disabled={busy}
            onClick={() => setConfirmingDelete(true)}
          >
            <Icon name="trash" size={12} />
            删除
          </button>
        ) : (
          <span className="catalog__confirm-inline">
            <button
              type="button"
              className="catalog__act catalog__act--danger-solid"
              disabled={busy}
              onClick={() => onDelete(card)}
            >
              确认删除
            </button>
            <button
              type="button"
              className="catalog__act"
              disabled={busy}
              onClick={() => setConfirmingDelete(false)}
            >
              取消
            </button>
          </span>
        )}
      </div>
    </div>
  )
}
