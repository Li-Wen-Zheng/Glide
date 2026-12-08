/**
 * 「全部卡片」总览里的危险/批量操作二次确认弹窗。
 */
import { useEffect } from 'react'
import type { CardCatalogGroupBy } from '@core/types'
import { Icon } from '../Icon'
import { useModalClose } from '../../lib/use-modal-close'
import { groupLabel, type ConfirmAction } from './catalogFormatters'

export interface CatalogConfirmModalProps {
  action: ConfirmAction
  groupBy: CardCatalogGroupBy
  busy: boolean
  onCancel: () => void
  onConfirm: () => void
}

export default function CatalogConfirmModal({
  action,
  groupBy,
  busy,
  onCancel,
  onConfirm
}: CatalogConfirmModalProps): React.JSX.Element {
  const { closing, beginClose } = useModalClose(onCancel, busy)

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

  let title = '确认操作'
  let message = ''
  let confirmLabel = '确认'
  let danger = false

  if (action.kind === 'delete-one') {
    title = '删除这张卡片'
    message = `确定要删除「${action.card.surface}」吗？它的释义、语境和复习记录将被永久删除，无法撤销。`
    confirmLabel = '确认删除'
    danger = true
  } else if (action.kind === 'delete-batch') {
    title = '批量删除卡片'
    message = `确定要删除选中的 ${action.ids.length} 张卡片吗？它们的调度状态与复习记录将被永久删除，无法撤销。`
    confirmLabel = `确认删除（${action.ids.length} 张）`
    danger = true
  } else if (action.kind === 'delete-group') {
    title = '删除整组卡片'
    message = `确定要删除「${groupLabel(groupBy, action.group)}」中当前筛选下的 ${action.group.count} 张卡片吗？此操作不可恢复。`
    confirmLabel = `确认删除 ${action.group.count} 张`
    danger = true
  } else if (action.kind === 'reset-one') {
    title = '重置学习进度'
    message = `确定重置「${action.card.surface}」的复习进度吗？卡片会回到新卡状态，原有记忆稳定度与复习流水将被清空。`
    confirmLabel = '确认重置'
  } else if (action.kind === 'reset-batch') {
    title = '批量重置进度'
    message = `确定重置选中的 ${action.ids.length} 张卡片的学习进度吗？它们将回到新卡状态并重新排入队列。`
    confirmLabel = `确认重置（${action.ids.length} 张）`
  }

  return (
    <div
      className={`modal-backdrop${closing ? ' is-closing' : ''}`}
      role="dialog"
      aria-modal="true"
      aria-labelledby="catalog-confirm-title"
      onClick={(event) => {
        if (event.target === event.currentTarget) beginClose()
      }}
    >
      <div className="modal catalog-confirm-modal">
        <header className="modal__header">
          <h2 id="catalog-confirm-title">
            <Icon name={danger ? 'alert' : 'info'} size={15} />
            <span>{title}</span>
          </h2>
          <button
            type="button"
            className="btn btn--ghost btn--small"
            disabled={busy}
            onClick={beginClose}
          >
            <Icon name="close" size={14} />
            关闭
          </button>
        </header>
        <div className="modal__body">
          <p className="catalog-confirm__copy">{message}</p>
          <div className="modal__actions">
            <button type="button" className="btn" disabled={busy} onClick={beginClose}>
              取消
            </button>
            <button
              type="button"
              className={`btn ${danger ? 'btn--danger' : 'btn--primary'}`}
              disabled={busy}
              onClick={onConfirm}
            >
              {busy ? '处理中…' : confirmLabel}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
