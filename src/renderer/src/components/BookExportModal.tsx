import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Book, BookExportOptions } from '@core/types'
import { Icon } from './Icon'
import { SlidingThumb } from './SlidingThumb'
import { useAnimatedHeight } from '../lib/use-animated-height'
import { useSlidingThumb } from '../lib/use-sliding-thumb'
import { prefersReducedMotion } from '../lib/reduced-motion'
import '../styles/book-detail.css'

export interface BookExportModalProps {
  books: Book[]
  initialBookId: string
  initialMode: 'single' | 'batch'
  initialSelectedIds?: string[]
  onClose: () => void
}

type ExportMode = 'single' | 'batch'

const MODE_ORDER = ['single', 'batch'] as const satisfies readonly ExportMode[]

const MODE_LABEL: Record<ExportMode, string> = {
  single: '单本导出（.md）',
  batch: '多本导出（每本一个文件放文件夹）'
}

const MODE_ICON: Record<ExportMode, 'download' | 'folder'> = {
  single: 'download',
  batch: 'folder'
}

export default function BookExportModal({
  books,
  initialBookId,
  initialMode,
  initialSelectedIds,
  onClose
}: BookExportModalProps) {
  const titleId = useId()
  const [closing, setClosing] = useState(false)
  const [mode, setMode] = useState<ExportMode>(initialMode)
  const [singleBookId, setSingleBookId] = useState<string>(initialBookId)
  const [batchIds, setBatchIds] = useState<string[]>(() => {
    const seed = new Set<string>(
      initialSelectedIds && initialSelectedIds.length > 0 ? initialSelectedIds : [initialBookId]
    )
    return Array.from(seed).filter((id) => books.some((b) => b.id === id))
  })
  const [query, setQuery] = useState('')
  const [options, setOptions] = useState<BookExportOptions>({
    includeNotes: true,
    includeDuration: true,
    includeDaily: true
  })
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null)
  const [hasSwitchedMode, setHasSwitchedMode] = useState(false)
  const closeTimerRef = useRef<number | null>(null)
  const modalRef = useRef<HTMLDivElement | null>(null)
  const modeRef = useRef<ExportMode>(mode)
  modeRef.current = mode

  const beginClose = useCallback(() => {
    if (closing || busy) return
    if (prefersReducedMotion()) {
      onClose()
      return
    }
    setClosing(true)
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null
      onClose()
    }, 180)
  }, [busy, closing, onClose])

  useEffect(() => {
    return () => {
      if (closeTimerRef.current) window.clearTimeout(closeTimerRef.current)
    }
  }, [])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        beginClose()
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [beginClose])

  const switchMode = useCallback((next: ExportMode) => {
    setStatus(null)
    if (next !== modeRef.current) {
      setHasSwitchedMode(true)
    }
    setMode(next)
  }, [])

  const modeThumb = useSlidingThumb({
    value: mode,
    order: MODE_ORDER,
    onChange: switchMode
  })

  const filteredBooks = useMemo(() => {
    const needle = query.trim().toLowerCase()
    if (!needle) return books
    return books.filter(
      (b) =>
        b.title.toLowerCase().includes(needle) ||
        (b.author && b.author.toLowerCase().includes(needle))
    )
  }, [books, query])

  const anySectionSelected =
    options.includeNotes || options.includeDuration || options.includeDaily

  useAnimatedHeight(modalRef, [mode, status, filteredBooks.length, anySectionSelected])

  const batchSet = useMemo(() => new Set(batchIds), [batchIds])

  const toggleBatchBook = (id: string): void => {
    setStatus(null)
    setBatchIds((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]))
  }

  const handleExport = async (): Promise<void> => {
    if (!anySectionSelected || busy) return
    if (mode === 'batch' && batchIds.length === 0) return
    setBusy(true)
    setStatus(null)

    try {
      if (mode === 'single') {
        const res = await window.api.books.exportMarkdown(singleBookId, options)
        if (res.canceled) {
          setBusy(false)
          return
        }
        if (res.error) {
          setStatus({ ok: false, text: `导出失败：${res.error}` })
        } else {
          setStatus({
            ok: true,
            text: `已导出 Markdown 文件${res.path ? `：${res.path}` : ''}`
          })
        }
      } else {
        const res = await window.api.books.exportBatchMarkdown(batchIds, options)
        if (res.canceled) {
          setBusy(false)
          return
        }
        if (res.error) {
          setStatus({ ok: false, text: `批量导出失败：${res.error}` })
        } else {
          const count = res.files?.length ?? batchIds.length
          setStatus({
            ok: true,
            text: `已导出 ${count} 个 Markdown 文件${res.dir ? `到文件夹：${res.dir}` : ''}`
          })
        }
      }
    } catch (err) {
      setStatus({
        ok: false,
        text: `导出失败：${err instanceof Error ? err.message : String(err)}`
      })
    } finally {
      setBusy(false)
    }
  }

  const canSubmit =
    !busy && anySectionSelected && (mode === 'single' ? Boolean(singleBookId) : batchIds.length > 0)

  return createPortal(
    <div
      className={`modal-backdrop${closing ? ' is-closing' : ''}`}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) beginClose()
      }}
    >
      <div
        ref={modalRef}
        className="modal modal--book-export"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <div className="modal__header">
          <h2 id={titleId}>导出 Markdown</h2>
          <button
            type="button"
            className="icon-btn"
            onClick={beginClose}
            disabled={busy}
            aria-label="关闭导出弹窗"
          >
            <Icon name="close" size={16} />
          </button>
        </div>

        <div className="book-export__body">
          <div
            ref={modeThumb.trackRef}
            className={`book-export__tabs${modeThumb.scrubbing ? ' is-scrubbing' : ''}`}
            role="tablist"
            aria-label="导出方式"
            {...modeThumb.trackProps}
          >
            <SlidingThumb thumbProps={modeThumb.thumbProps} />
            {MODE_ORDER.map((value) => (
              <button
                key={value}
                ref={modeThumb.setItemRef(value)}
                type="button"
                role="tab"
                aria-selected={mode === value}
                className={`book-export__tab${mode === value ? ' is-active' : ''}`}
                onClick={(event) => {
                  event.currentTarget.blur()
                  if (modeThumb.shouldSuppressClick()) return
                  switchMode(value)
                }}
              >
                <span className="sliding-item__inner">
                  <Icon name={MODE_ICON[value]} size={14} />
                  <span>{MODE_LABEL[value]}</span>
                </span>
              </button>
            ))}
          </div>

          <div className="book-export__group">
            <div className="book-export__group-head">
              <span className="book-export__label">导出内容（可多选）</span>
              {!anySectionSelected && <span className="book-export__hint">请至少勾选一项</span>}
            </div>
            <div className="book-export__checks">
              <label className={`book-export__check${options.includeNotes ? ' is-checked' : ''}`}>
                <input
                  type="checkbox"
                  checked={options.includeNotes}
                  onChange={(e) => {
                    setStatus(null)
                    setOptions((prev) => ({ ...prev, includeNotes: e.target.checked }))
                  }}
                />
                <span className="book-export__check-text">
                  <span className="book-export__check-title">笔记</span>
                  <span className="book-export__check-sub">书内划线、章节标题与个人批注</span>
                </span>
              </label>

              <label
                className={`book-export__check${options.includeDuration ? ' is-checked' : ''}`}
              >
                <input
                  type="checkbox"
                  checked={options.includeDuration}
                  onChange={(e) => {
                    setStatus(null)
                    setOptions((prev) => ({ ...prev, includeDuration: e.target.checked }))
                  }}
                />
                <span className="book-export__check-text">
                  <span className="book-export__check-title">阅读时长</span>
                  <span className="book-export__check-sub">累计阅读总时长、天数与会话数</span>
                </span>
              </label>

              <label className={`book-export__check${options.includeDaily ? ' is-checked' : ''}`}>
                <input
                  type="checkbox"
                  checked={options.includeDaily}
                  onChange={(e) => {
                    setStatus(null)
                    setOptions((prev) => ({ ...prev, includeDaily: e.target.checked }))
                  }}
                />
                <span className="book-export__check-text">
                  <span className="book-export__check-title">每日明细</span>
                  <span className="book-export__check-sub">按天时长列表（跨零点计入开始当天）</span>
                </span>
              </label>
            </div>
          </div>

          <div className="book-export__stage">
            <div
              key={mode}
              className={`book-export__panel${hasSwitchedMode ? ' modal__panel-enter' : ''}`}
            >
              {mode === 'single' ? (
                <div className="book-export__group">
                  <label className="book-export__label" htmlFor="export-single-select">
                    选择书籍
                  </label>
                  <select
                    id="export-single-select"
                    className="book-export__select"
                    value={singleBookId}
                    onChange={(e) => {
                      setStatus(null)
                      setSingleBookId(e.target.value)
                    }}
                  >
                    {books.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.title}
                        {b.author ? ` — ${b.author}` : ''}
                      </option>
                    ))}
                  </select>
                </div>
              ) : (
                <div className="book-export__group">
                  <div className="book-export__group-head">
                    <span className="book-export__label">
                      选择要导出的书籍（已选 {batchIds.length} / {books.length} 本）
                    </span>
                    <span className="book-export__hint">
                      每本书生成 1 个 .md 文件放入所选文件夹
                    </span>
                  </div>
                  <div className="book-export__batch-toolbar">
                    <input
                      type="search"
                      className="book-export__search"
                      placeholder="搜索书名或作者…"
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                    />
                    <button
                      type="button"
                      className="book-export__mini-btn"
                      onClick={() => {
                        setStatus(null)
                        setBatchIds(filteredBooks.map((b) => b.id))
                      }}
                    >
                      全选
                    </button>
                    <button
                      type="button"
                      className="book-export__mini-btn"
                      onClick={() => {
                        setStatus(null)
                        setBatchIds([])
                      }}
                    >
                      清空
                    </button>
                  </div>
                  <div
                    className="book-export__book-list"
                    role="group"
                    aria-label="批量导出书籍清单"
                  >
                    {filteredBooks.map((b) => (
                      <label key={b.id} className="book-export__book-row">
                        <input
                          type="checkbox"
                          checked={batchSet.has(b.id)}
                          onChange={() => toggleBatchBook(b.id)}
                        />
                        <span className="book-export__book-title">{b.title}</span>
                        {b.author && <span className="book-export__book-author">{b.author}</span>}
                      </label>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {status && (
              <div
                className={`book-export__status book-export__status--${status.ok ? 'ok' : 'bad'} modal__panel-enter`}
                role="status"
              >
                {status.text}
              </div>
            )}
          </div>

          <div className="book-export__footer">
            <button type="button" className="btn" onClick={beginClose} disabled={busy}>
              {status?.ok ? '完成' : '取消'}
            </button>
            <button
              type="button"
              className="btn btn--primary"
              disabled={!canSubmit}
              onClick={() => void handleExport()}
            >
              <Icon name={mode === 'single' ? 'download' : 'folder'} size={14} />
              <span>
                {busy
                  ? '正在导出…'
                  : mode === 'single'
                    ? '选择保存位置并导出'
                    : `导出 ${batchIds.length} 本到文件夹`}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  )
}
