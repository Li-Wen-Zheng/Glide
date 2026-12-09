import { useEffect, useRef, useState } from 'react'
import type { CardCatalogCard, CardEditInput, CardKind } from '@core/types'
import { Icon } from '../Icon'
import { useAnimatedHeight } from '../../lib/use-animated-height'
import { useCloseGuard } from '../../lib/close-guard'
import { useModalClose } from '../../lib/use-modal-close'

export interface EditableCardTarget {
  id: string
  kind: CardKind
  surface: string
  gloss: string
  context: string
  contextTranslation: string
  chapterLabel: string
}

interface CardEditModalProps {
  card: EditableCardTarget
  onClose: () => void
  onSaved: (updated: CardCatalogCard) => void
}

const KIND_LABEL: Record<CardKind, string> = {
  word: '单词卡',
  phrase: '词组卡',
  sentence: '句子卡'
}

/**
 * 编辑卡片弹窗：修改词条、句中释义、原句、整句翻译与出处章节，保留既有复习进度。
 */
export default function CardEditModal({
  card,
  onClose,
  onSaved
}: CardEditModalProps): React.JSX.Element {
  const isSentence = card.kind === 'sentence'
  const [surface, setSurface] = useState(card.surface)
  const [gloss, setGloss] = useState(card.gloss)
  const [context, setContext] = useState(card.context)
  const [contextTranslation, setContextTranslation] = useState(card.contextTranslation)
  const [chapterLabel, setChapterLabel] = useState(card.chapterLabel)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const isDirty =
    surface !== card.surface ||
    gloss !== card.gloss ||
    context !== card.context ||
    contextTranslation !== card.contextTranslation ||
    chapterLabel !== card.chapterLabel
  useCloseGuard(isDirty, '卡片修改尚未保存')
  const { closing, beginClose } = useModalClose(onClose, saving)
  const modalRef = useRef<HTMLDivElement | null>(null)

  useAnimatedHeight(modalRef, [error])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      beginClose()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [beginClose])

  const handleSubmit = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault()
    if (saving) return
    const trimmedSurface = surface.trim()
    if (!trimmedSurface) {
      setError(isSentence ? '句子内容不能为空' : '词条不能为空')
      return
    }
    setSaving(true)
    setError(null)
    try {
      const patch: CardEditInput = {
        surface: trimmedSurface,
        context: context.trim(),
        contextTranslation: contextTranslation.trim(),
        chapterLabel: chapterLabel.trim()
      }
      if (!isSentence) patch.gloss = gloss.trim()
      const result = await window.api.review.updateCard(card.id, patch)
      if (!result.ok || !result.card) {
        setError(result.message ?? '保存修改失败')
        return
      }
      onSaved(result.card)
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : String(saveError))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div
      className={`modal-backdrop${closing ? ' is-closing' : ''}`}
      role="dialog"
      aria-modal="true"
      aria-labelledby="card-edit-title"
    >
      <div ref={modalRef} className="modal card-edit-modal">
        <header className="modal__header">
          <h2 id="card-edit-title">
            <Icon name="pencil" size={15} />
            <span>修改卡片</span>
            <span className="badge">{KIND_LABEL[card.kind]}</span>
          </h2>
          <button
            type="button"
            className="btn btn--ghost btn--small"
            disabled={saving}
            onClick={beginClose}
          >
            <Icon name="close" size={14} />
            关闭
          </button>
        </header>

        <form className="modal__body" onSubmit={(e) => void handleSubmit(e)}>
          <div className="modal__stage">
            <label className="field">
              <span className="field__label">{isSentence ? '原句内容' : '词条（单词 / 词组）'}</span>
              {isSentence ? (
                <textarea
                  className="field__input card-edit__textarea"
                  rows={3}
                  value={surface}
                  onChange={(e) => setSurface(e.target.value)}
                  autoFocus
                />
              ) : (
                <input
                  type="text"
                  className="field__input"
                  value={surface}
                  onChange={(e) => setSurface(e.target.value)}
                  autoFocus
                />
              )}
            </label>

            {!isSentence && (
              <label className="field">
                <span className="field__label">句中释义</span>
                <input
                  type="text"
                  className="field__input"
                  value={gloss}
                  placeholder="例如：v. 减轻；缓和"
                  onChange={(e) => setGloss(e.target.value)}
                />
                <span className="field__hint">手动修改后不会再被 AI 自动覆盖。</span>
              </label>
            )}

            <label className="field">
              <span className="field__label">{isSentence ? '完整语境（可选）' : '原句语境'}</span>
              <textarea
                className="field__input card-edit__textarea"
                rows={3}
                value={context}
                placeholder="包含该词的原句；保存时会自动重新定位高亮词。"
                onChange={(e) => setContext(e.target.value)}
              />
            </label>

            <label className="field">
              <span className="field__label">整句翻译</span>
              <textarea
                className="field__input card-edit__textarea"
                rows={2}
                value={contextTranslation}
                placeholder="原句的中文翻译"
                onChange={(e) => setContextTranslation(e.target.value)}
              />
            </label>

            <label className="field">
              <span className="field__label">章节 / 备注出处</span>
              <input
                type="text"
                className="field__input"
                value={chapterLabel}
                placeholder="可选，例如：第三章"
                onChange={(e) => setChapterLabel(e.target.value)}
              />
            </label>

            {error && <p className="notice notice--bad modal__panel-enter">{error}</p>}
          </div>

          <div className="modal__actions">
            <button
              type="button"
              className="btn"
              disabled={saving}
              onClick={beginClose}
            >
              取消
            </button>
            <button type="submit" className="btn btn--primary" disabled={saving}>
              {saving ? '保存中…' : '保存修改'}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
