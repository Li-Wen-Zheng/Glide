import { useEffect, useRef, useState } from 'react'
import type { CardKind } from '@core/types'
import { Icon } from './Icon'
import { useAnimatedHeight } from '../lib/use-animated-height'
import { useModalClose } from '../lib/use-modal-close'
import '../styles/review-preview.css'

/** 类型标签：句子卡没有第 1 行释义，单词/词组才有 */
const KIND_LABEL: Record<CardKind, string> = {
  word: '单词',
  phrase: '词组',
  sentence: '句子'
}

/**
 * 「加入复习」的预览草稿：右键菜单与查词面板都用它开这个弹窗（需求：两个入口共用一个预览/编辑窗口）。
 *
 * 只带展示与可编辑用得到的字段；原句定位（hitStart/hitEnd）、bookId/cfi/chapterLabel 等
 * 落库用的字段留在父组件（Reader）里，提交时由父组件按编辑后的 surface 重新定位拼成 CardCreateInput。
 */
export interface ReviewDraft {
  kind: CardKind
  /** 词条 / 词组 / 句子原文：可编辑 */
  surface: string
  /** 第 1 行：句中释义；句子卡没有这一行 */
  gloss: string
  /** 原句（第 2 行）：只读展示，用于定位 surface 在哪 */
  context: string
  /** surface 在 context 里的位置（用于展示时加粗高亮）；找不到时整句展示、不加粗 */
  hitStart: number
  hitEnd: number
  /** 出处章节，仅展示 */
  chapterLabel: string
}

interface ReviewPreviewDialogProps {
  draft: ReviewDraft
  onClose: () => void
  /**
   * 用户确认后的回调：父组件负责真正写库（同词同书去重确认、更新语境、toast）。
   * 返回 true 表示已经处理完（无论成功失败），对话框随之关闭；返回 false 则留在原地让用户再改。
   */
  onSubmit: (edited: { surface: string; gloss: string }) => Promise<boolean>
}

/** 把 context 按 hitStart/hitEnd 切成三段，中间那段加粗高亮——就是卡片第 2 行最终会长成的样子 */
function splitContext(
  context: string,
  hitStart: number,
  hitEnd: number
): { before: string; hit: string; after: string } | null {
  if (hitEnd <= hitStart || hitStart < 0 || hitEnd > context.length) return null
  return {
    before: context.slice(0, hitStart),
    hit: context.slice(hitStart, hitEnd),
    after: context.slice(hitEnd)
  }
}

export default function ReviewPreviewDialog({
  draft,
  onClose,
  onSubmit
}: ReviewPreviewDialogProps): React.JSX.Element {
  const [surface, setSurface] = useState(draft.surface)
  const [gloss, setGloss] = useState(draft.gloss)
  const [submitting, setSubmitting] = useState(false)
  const { closing, beginClose } = useModalClose(onClose, submitting)
  const surfaceRef = useRef<HTMLInputElement | null>(null)

  // 换一次词条/面板重开：草稿换一套，别把上一次编辑的内容带过来
  useEffect(() => {
    setSurface(draft.surface)
    setGloss(draft.gloss)
  }, [draft])

  useEffect(() => {
    surfaceRef.current?.focus()
    surfaceRef.current?.select()
  }, [draft])

  const handleSubmit = async (): Promise<void> => {
    const trimmedSurface = surface.trim()
    if (!trimmedSurface || submitting) return
    setSubmitting(true)
    try {
      const done = await onSubmit({ surface: trimmedSurface, gloss: gloss.trim() })
      if (done) onClose()
    } finally {
      setSubmitting(false)
    }
  }

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      // 提交中（例如顶层弹出了同词二次确认框 ConfirmModal）不拦截键盘事件，让顶层弹窗自己响应 Esc
      if (submitting) return
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        beginClose()
        return
      }
      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
        event.preventDefault()
        void handleSubmit()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [beginClose, surface, gloss, submitting])

  const showGloss = draft.kind !== 'sentence'
  const parts = splitContext(draft.context, draft.hitStart, draft.hitEnd)
  const modalRef = useRef<HTMLDivElement | null>(null)
  useAnimatedHeight(modalRef, [showGloss])

  return (
    <div
      className={`modal-backdrop${closing ? ' is-closing' : ''}`}
      role="presentation"
      onClick={() => beginClose()}
    >
      <div
        ref={modalRef}
        className="modal review-preview"
        role="dialog"
        aria-modal="true"
        aria-label="加入复习"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="modal__header">
          <h2>
            <Icon name="check" size={16} />
            加入复习
          </h2>
          <button
            type="button"
            className="btn btn--ghost btn--small"
            onClick={beginClose}
            disabled={submitting}
            title="关闭（Esc）"
            aria-label="关闭"
          >
            <Icon name="close" size={14} />
          </button>
        </header>

        <div className="modal__body review-preview__body">
          <p className="field__hint">
            这是将写进复习卡片的内容，{KIND_LABEL[draft.kind]} · 出自《{draft.chapterLabel || '本书'}》
          </p>

          <label className="field">
            <span className="field__label">
              {draft.kind === 'sentence' ? '句子' : '词条'}
            </span>
            <input
              ref={surfaceRef}
              className="field__input"
              value={surface}
              maxLength={200}
              spellCheck={false}
              disabled={submitting}
              onChange={(e) => setSurface(e.target.value)}
            />
          </label>

          {showGloss && (
            <label className="field">
              <span className="field__label">句中释义（卡片第 1 行）</span>
              <textarea
                className="field__input"
                rows={2}
                maxLength={100}
                value={gloss}
                placeholder="留空则用本地词库的释义"
                disabled={submitting}
                onChange={(e) => setGloss(e.target.value)}
              />
            </label>
          )}

          <div className="field">
            <span className="field__label">原句（卡片第 2 行，只读）</span>
            <p className="review-preview__context">
              {parts ? (
                <>
                  {parts.before}
                  <mark className="review-preview__hit">{parts.hit}</mark>
                  {parts.after}
                </>
              ) : (
                draft.context || '（这段没有原句，只会存词条本身）'
              )}
            </p>
          </div>

          <p className="field__hint">
            第 3 行译文会在加入后由 AI 在后台补上；之后也可以在复习里随时改。
          </p>

          <div className="modal__actions">
            <button type="button" className="btn btn--small" onClick={beginClose} disabled={submitting}>
              取消
            </button>
            <button
              type="button"
              className="btn btn--primary btn--small"
              onClick={() => void handleSubmit()}
              disabled={submitting || !surface.trim()}
            >
              {submitting ? '加入中…' : '加入复习'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
