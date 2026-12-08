import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type {
  CardCatalogGroupBy,
  CardCatalogKindFilter,
  CardCatalogStatusFilter,
  ReviewExportFormat,
  ReviewExportInput,
  ReviewExportResult
} from '@core/types'
import { Icon } from '../Icon'
import { useAnimatedHeight } from '../../lib/use-animated-height'
import { useModalClose } from '../../lib/use-modal-close'

export interface ReviewExportModalProps {
  totalCount: number
  filteredCount: number
  filteredHasMore?: boolean
  hasActiveFilter: boolean
  groupBy: CardCatalogGroupBy
  activeGroup: { key: string; label: string; count: number } | null
  statusFilter: CardCatalogStatusFilter
  kindFilter: CardCatalogKindFilter
  searchQuery: string
  onClose: () => void
  onExported: (result: ReviewExportResult) => void
}

type ExportScopeChoice = 'all' | 'filtered' | 'group'

const FORMAT_OPTIONS: ReadonlyArray<{
  value: ReviewExportFormat
  title: string
  ext: string
  desc: string
}> = [
  {
    value: 'csv',
    title: 'CSV 表格',
    ext: '.csv',
    desc: '通用逗号分隔（带 UTF-8 BOM），Excel / WPS 打开中文不乱码'
  },
  {
    value: 'tsv',
    title: 'TSV 制表符',
    ext: '.tsv',
    desc: '制表符分隔，原句换行已收束，适合直接导入 Anki 等记忆工具'
  },
  {
    value: 'markdown',
    title: 'Markdown 清单',
    ext: '.md',
    desc: '按出处书名分组排版，包含词条、释义、原句、译文与出处'
  }
]

/**
 * 复习库独立导出弹窗（可优化项 #14）。
 * 支持 CSV / TSV / Markdown 三种格式与全库 / 当前筛选 / 当前分组范围。
 */
export default function ReviewExportModal({
  totalCount,
  filteredCount,
  filteredHasMore = false,
  hasActiveFilter,
  groupBy,
  activeGroup,
  statusFilter,
  kindFilter,
  searchQuery,
  onClose,
  onExported
}: ReviewExportModalProps): React.JSX.Element {
  const titleId = useId()
  const [format, setFormat] = useState<ReviewExportFormat>('csv')
  const [scope, setScope] = useState<ExportScopeChoice>(() =>
    hasActiveFilter ? 'filtered' : 'all'
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const { closing, beginClose } = useModalClose(onClose, busy)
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

  const submitExport = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const payload: ReviewExportInput =
        scope === 'all'
          ? { format, scope: 'all' }
          : scope === 'group' && activeGroup
            ? {
                format,
                scope: 'filtered',
                groupBy,
                groupKey: activeGroup.key,
                query: searchQuery,
                status: statusFilter,
                kind: kindFilter
              }
            : {
                format,
                scope: 'filtered',
                groupBy,
                groupKey: null,
                query: searchQuery,
                status: statusFilter,
                kind: kindFilter
              }
      const result = await window.api.review.exportCards(payload)
      if (result.canceled) return
      if (result.error) {
        setError(result.error)
        return
      }
      onExported(result)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return createPortal(
    <div
      className={`modal-backdrop${closing ? ' is-closing' : ''}`}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onClick={(event) => {
        if (event.target === event.currentTarget) beginClose()
      }}
    >
      <div ref={modalRef} className="modal review-export-modal" data-review-export-modal>
        <header className="modal__header">
          <h2 id={titleId}>
            <Icon name="download" size={15} />
            <span>导出复习卡片</span>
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

        <div className="modal__body review-export__body">
          <div className="modal__stage">
            <div className="review-export__section">
              <span className="review-export__label">导出格式</span>
              <div className="review-export__formats" role="radiogroup" aria-label="导出格式">
                {FORMAT_OPTIONS.map((opt) => {
                  const active = format === opt.value
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      className={`review-export__option${active ? ' is-active' : ''}`}
                      data-export-format={opt.value}
                      disabled={busy}
                      onClick={() => setFormat(opt.value)}
                    >
                      <span className="review-export__option-head">
                        <strong>{opt.title}</strong>
                        <code>{opt.ext}</code>
                      </span>
                      <span className="review-export__option-desc">{opt.desc}</span>
                    </button>
                  )
                })}
              </div>
            </div>

            <div className="review-export__section">
              <span className="review-export__label">导出范围</span>
              <div className="review-export__scopes" role="radiogroup" aria-label="导出范围">
                <button
                  type="button"
                  role="radio"
                  aria-checked={scope === 'all'}
                  className={`review-export__scope${scope === 'all' ? ' is-active' : ''}`}
                  data-export-scope="all"
                  disabled={busy || totalCount === 0}
                  onClick={() => setScope('all')}
                >
                  <span>全部卡片</span>
                  <span className="review-export__count">{totalCount} 张</span>
                </button>
                {hasActiveFilter && (
                  <button
                    type="button"
                    role="radio"
                    aria-checked={scope === 'filtered'}
                    className={`review-export__scope${scope === 'filtered' ? ' is-active' : ''}`}
                    data-export-scope="filtered"
                    disabled={busy || filteredCount === 0}
                    onClick={() => setScope('filtered')}
                  >
                    <span>当前筛选结果</span>
                    <span className="review-export__count">
                      {filteredHasMore ? `超过 ${filteredCount} 张` : `${filteredCount} 张`}
                    </span>
                  </button>
                )}
                {activeGroup && (
                  <button
                    type="button"
                    role="radio"
                    aria-checked={scope === 'group'}
                    className={`review-export__scope${scope === 'group' ? ' is-active' : ''}`}
                    data-export-scope="group"
                    disabled={busy || activeGroup.count === 0}
                    onClick={() => setScope('group')}
                  >
                    <span>当前组「{activeGroup.label}」</span>
                    <span className="review-export__count">{activeGroup.count} 张</span>
                  </button>
                )}
              </div>
            </div>

            <p className="review-export__fields">
              包含字段：词条 · 释义 · 原句 · 译文 · 出处（书名与章节） · 类型
            </p>

            {error && (
              <p className="notice notice--danger review-export__error modal__panel-enter" role="alert">
                <Icon name="alert" size={14} />
                <span>{error}</span>
              </p>
            )}
          </div>

          <div className="modal__actions">
            <button type="button" className="btn" disabled={busy} onClick={beginClose}>
              取消
            </button>
            <button
              type="button"
              className="btn btn--primary"
              data-export-confirm
              disabled={busy || totalCount === 0}
              onClick={() => void submitExport()}
            >
              <Icon name="download" size={13} />
              {busy ? '正在生成…' : '选择保存位置并导出'}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  )
}
