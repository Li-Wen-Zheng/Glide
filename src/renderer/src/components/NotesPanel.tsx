import { useEffect, useMemo, useRef, useState } from 'react'
import type {
  Highlight,
  HighlightColor,
  HighlightExportFormat,
  HighlightPatch,
  HighlightStyle
} from '@core/types'
import { HIGHLIGHT_COLORS, HIGHLIGHT_STYLES } from '@core/types'
import { Icon } from './Icon'
import { SlidingThumb } from './SlidingThumb'
import { useCloseGuard } from '../lib/close-guard'
import { useSlidingThumb } from '../lib/use-sliding-thumb'
import '../styles/notes.css'

interface NotesPanelProps {
  bookId: string
  bookTitle: string
  highlights: Highlight[]
  /** 刚创建的那条笔记：打开面板后直接进入编辑态 */
  focusId: string | null
  onFocusConsumed: () => void
  onClose: () => void
  onUpdate: (id: string, patch: HighlightPatch) => Promise<void>
  onDelete: (id: string) => Promise<void>
  onJump: (item: Highlight) => void
  /**
   * 大屏右侧固定分栏（item 8）：笔记面板本来就是右侧面板，
   * pinned 时改成占满阅读器右侧 dock 的静态卡片，和查词 / AI 的停靠形态一致。
   */
  pinned?: boolean
  /** 头部「固定到右侧」按钮：窗口 ≥ 1200px 且设置里打开宽屏固定分栏时才传 true */
  pinnable?: boolean
  onTogglePin?: () => void
}

/** 六色色点：和划词菜单、设置里的「笔记默认颜色」用同一套文案 */
const COLOR_LABEL: Record<HighlightColor, string> = {
  amber: '琥珀',
  green: '绿',
  blue: '蓝',
  pink: '粉',
  purple: '紫',
  gray: '灰'
}

/** 四档显示样式：纯高亮（旧数据）没有样式可选，只有高亮才显示这一行 */
const STYLE_LABEL: Record<HighlightStyle, string> = {
  underline: '下划线',
  background: '背景色',
  wavy: '波浪线',
  dashed: '虚线下划线'
}

const UNDO_WINDOW_MS = 5000
const NOTE_FILTER_ORDER = ['all', 'notes'] as const
type NoteFilterMode = (typeof NOTE_FILTER_ORDER)[number]

function formatTime(timestamp: number): string {
  return new Date(timestamp).toLocaleString('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  })
}

/**
 * 高亮 / 笔记面板（复用阅读器右侧滑出面板）。
 *
 * 列表按创建时间倒序；点条目跳回书里（锚点丢失时由阅读器提示）。
 * 删除是"先藏、5 秒后真删"：撤销就不发 IPC，超时才落库——比引入撤销栈简单。
 * 导出直接走主进程的系统保存对话框（JSON / CSV / Markdown）。
 */
export default function NotesPanel(props: NotesPanelProps): React.JSX.Element {
  const {
    bookId,
    bookTitle,
    highlights,
    focusId,
    onFocusConsumed,
    onClose,
    onUpdate,
    onDelete,
    onJump,
    pinned = false,
    pinnable = false,
    onTogglePin
  } = props
  const [editingId, setEditingId] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [saving, setSaving] = useState(false)
  useCloseGuard(editingId !== null, '有正在编辑的笔记尚未保存')
  const [filterMode, setFilterMode] = useState<NoteFilterMode>('all')
  const [pendingDelete, setPendingDelete] = useState<Highlight | null>(null)
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null)
  const lastNoticeRef = useRef<{ ok: boolean; text: string } | null>(null)
  if (notice) lastNoticeRef.current = notice
  const displayNotice = notice ?? lastNoticeRef.current
  const [exporting, setExporting] = useState<HighlightExportFormat | null>(null)
  /** 正在保存样式/颜色的那一条：这条的控件先禁用，避免连点把响应顺序打乱 */
  const [updatingId, setUpdatingId] = useState<string | null>(null)
  const deleteTimerRef = useRef<number | null>(null)
  const listRef = useRef<HTMLUListElement | null>(null)
  const onDeleteRef = useRef(onDelete)
  onDeleteRef.current = onDelete
  const pendingDeleteRef = useRef<Highlight | null>(null)
  pendingDeleteRef.current = pendingDelete

  const ordered = useMemo(
    () => [...highlights].sort((a, b) => b.createdAt - a.createdAt),
    [highlights]
  )

  const flushPendingDelete = (): void => {
    if (deleteTimerRef.current) {
      window.clearTimeout(deleteTimerRef.current)
      deleteTimerRef.current = null
    }
    const pending = pendingDeleteRef.current
    pendingDeleteRef.current = null
    setPendingDelete(null)
    if (pending) void onDeleteRef.current(pending.id)
  }

  // 面板关掉时别再留一个"藏起来的行"：立刻落库
  useEffect(
    () => () => {
      if (deleteTimerRef.current) window.clearTimeout(deleteTimerRef.current)
      const pending = pendingDeleteRef.current
      pendingDeleteRef.current = null
      if (pending) void onDeleteRef.current(pending.id)
    },
    []
  )

  useEffect(() => {
    if (!focusId) return
    const item = highlights.find((entry) => entry.id === focusId)
    if (!item) return
    setFilterMode('all')
    setEditingId(item.id)
    setDraft(item.note)
    onFocusConsumed()
    window.setTimeout(() => {
      const escaped = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(item.id) : item.id
      listRef.current?.querySelector<HTMLElement>(`[data-note-id="${escaped}"]`)?.scrollIntoView({
        block: 'nearest'
      })
    }, 60)
    // highlights 变化不重新聚焦，只在 focusId 换的时候进编辑态
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusId])

  const beginEdit = (item: Highlight): void => {
    setEditingId(item.id)
    setDraft(item.note)
  }

  const cancelEdit = (): void => {
    setEditingId(null)
    setDraft('')
  }

  const saveEdit = async (item: Highlight): Promise<void> => {
    if (saving) return
    setSaving(true)
    try {
      // 保留 kind: 'note'，免得清空文字后 4 种高亮样式芯片跟着被藏掉
      await onUpdate(item.id, { note: draft, kind: 'note' })
      setEditingId(null)
      setDraft('')
      setNotice({ ok: true, text: '高亮已保存' })
    } catch (error) {
      setNotice({ ok: false, text: `保存失败：${error instanceof Error ? error.message : String(error)}` })
    } finally {
      setSaving(false)
    }
  }

  /**
   * 逐条改样式 / 颜色：直接走 Reader 的 onUpdate（乐观替换列表 + 重画书页）。
   * 同一条保存中先禁用，避免连点造成"后发先到"；失败只在提示条里说明，列表保持原样。
   */
  const changeItem = async (item: Highlight, patch: HighlightPatch): Promise<void> => {
    if (updatingId === item.id) return
    setUpdatingId(item.id)
    setNotice(null)
    try {
      await onUpdate(item.id, patch)
    } catch (error) {
      setNotice({ ok: false, text: `保存失败：${error instanceof Error ? error.message : String(error)}` })
    } finally {
      setUpdatingId(null)
    }
  }

  const scheduleDelete = (item: Highlight): void => {
    // 同时只保留一条待撤销：先把上一条真删掉
    flushPendingDelete()
    setPendingDelete(item)
    setNotice(null)
    deleteTimerRef.current = window.setTimeout(() => {
      deleteTimerRef.current = null
      pendingDeleteRef.current = null
      setPendingDelete(null)
      void onDelete(item.id)
    }, UNDO_WINDOW_MS)
  }

  const undoDelete = (): void => {
    if (!pendingDelete) return
    if (deleteTimerRef.current) window.clearTimeout(deleteTimerRef.current)
    deleteTimerRef.current = null
    pendingDeleteRef.current = null
    setPendingDelete(null)
  }

  const exportNotes = async (format: HighlightExportFormat): Promise<void> => {
    if (exporting) return
    setExporting(format)
    setNotice(null)
    try {
      const result = await window.api.highlights.exportFile(bookId, bookTitle, format)
      if (result.canceled) return
      if (result.error) {
        setNotice({ ok: false, text: `导出失败：${result.error}` })
        return
      }
      const name = result.path?.split(/[\\/]/).pop() ?? ''
      setNotice({ ok: true, text: `已导出 ${name}` })
    } catch (error) {
      setNotice({ ok: false, text: `导出失败：${error instanceof Error ? error.message : String(error)}` })
    } finally {
      setExporting(null)
    }
  }

  const noteCount = highlights.filter((item) => Boolean(item.note.trim())).length
  const filterThumb = useSlidingThumb({
    value: filterMode,
    order: NOTE_FILTER_ORDER,
    onChange: setFilterMode,
    layoutKey: noteCount
  })
  const visible = ordered.filter((item) => {
    if (item.id === pendingDelete?.id) return false
    if (filterMode === 'notes') return Boolean(item.note.trim())
    return true
  })

  return (
    <aside
      className={`panel panel--right panel--notes${pinned ? ' panel--pinned' : ''}`}
      data-pinned={pinned ? 'true' : 'false'}
      aria-label="高亮"
    >
      <div className="panel__header">
        <span className="panel__heading">
          <Icon name="note" size={14} />
          高亮
          <span className="notes__count">{highlights.length}</span>
        </span>
        <span className="notes__head-actions">
          {/* 宽屏固定分栏：把这张卡片停靠到正文右侧（同一时间只停靠一个面板） */}
          {pinnable && onTogglePin && (
            <button
              className={`btn btn--ghost btn--small notes__pin${pinned ? ' is-active' : ''}`}
              onClick={onTogglePin}
              data-pin-toggle={pinned ? 'unpin' : 'pin'}
              aria-pressed={pinned}
              title={pinned ? '取消固定，回到右侧浮层' : '固定到右侧分栏（宽屏）'}
            >
              {pinned ? '取消固定' : '固定到右侧'}
            </button>
          )}
          <button className="btn btn--ghost btn--small" onClick={onClose}>
            关闭
          </button>
        </span>
      </div>

      <div className="notes__toolbar">
        <div
          ref={filterThumb.trackRef}
          className={`notes__filters${filterThumb.scrubbing ? ' is-scrubbing' : ''}`}
          role="group"
          aria-label="高亮筛选"
          {...filterThumb.trackProps}
        >
          <SlidingThumb thumbProps={filterThumb.thumbProps} />
          <button
            ref={filterThumb.setItemRef('all')}
            type="button"
            className={`notes__filter${filterMode === 'all' ? ' is-active' : ''}`}
            onClick={() => {
              if (filterThumb.shouldSuppressClick()) return
              setFilterMode('all')
            }}
          >
            <span className="sliding-item__inner">全部</span>
          </button>
          <button
            ref={filterThumb.setItemRef('notes')}
            type="button"
            className={`notes__filter${filterMode === 'notes' ? ' is-active' : ''}`}
            onClick={() => {
              if (filterThumb.shouldSuppressClick()) return
              setFilterMode('notes')
            }}
          >
            <span className="sliding-item__inner">有内容 {noteCount > 0 ? `(${noteCount})` : ''}</span>
          </button>
        </div>
        <div className="notes__exports">
          {(['json', 'csv', 'markdown'] as HighlightExportFormat[]).map((format) => (
            <button
              key={format}
              className="btn btn--small"
              onClick={() => void exportNotes(format)}
              disabled={exporting !== null || highlights.length === 0}
              title={`导出为 ${format.toUpperCase()}`}
            >
              {format === 'markdown' ? 'MD' : format.toUpperCase()}
            </button>
          ))}
        </div>
      </div>

      <div className={`notes__notice-collapse${notice ? ' is-open' : ''}`} aria-hidden={!notice}>
        <div className="notes__notice-inner">
          {displayNotice && (
            <p
              className={`notes__notice${displayNotice.ok ? ' is-ok' : ' is-bad'}`}
              role="status"
              aria-live="polite"
            >
              {displayNotice.text}
            </p>
          )}
        </div>
      </div>

      <div className="panel__body notes__body">
        {highlights.length === 0 ? (
          <p className="panel__empty">
            选中书里的文字 → 「高亮」。
            <br />
            高亮会留在书页上，可以随时回来写内容、编辑、导出。
          </p>
        ) : visible.length === 0 ? (
          <p className="panel__empty">
            {pendingDelete ? '已移出列表，5 秒内可点击底部「撤销」。' : '还没有带文字内容的笔记。'}
          </p>
        ) : (
          <ul className="notes__list" ref={listRef}>
            {visible.map((item) => {
              const editing = editingId === item.id
              return (
                <li
                  className={`notes__item${item.kind === 'note' ? ' notes__item--note' : ''}`}
                  key={item.id}
                  data-note-id={item.id}
                >
                  <button className="notes__main" onClick={() => onJump(item)} title="跳到书里的位置">
                    <span className={`notes__dot notes__dot--${item.color}`} aria-hidden="true" />
                    <span className="notes__quote">{item.quote}</span>
                    <span className="notes__meta">
                      {item.chapterLabel || `第 ${item.chapterIndex + 1} 章`} · {formatTime(item.createdAt)}
                      {item.kind === 'note' && <span className="notes__tag">高亮</span>}
                    </span>
                    {!editing && item.note.trim() && <span className="notes__note">{item.note}</span>}
                  </button>

                  {/* 逐条覆盖：纯高亮（旧数据）只给颜色；高亮再多一行样式 chip。
                      放在 quote 下方、编辑/删除之上，不挤占原有动作行 */}
                  <div className="notes__style">
                    {item.kind === 'note' && (
                      <div className="notes__styles" role="group" aria-label="高亮样式">
                        {HIGHLIGHT_STYLES.map((style) => {
                          const active = (item.style ?? 'underline') === style
                          return (
                            <button
                              key={style}
                              type="button"
                              className={`notes__style-chip${active ? ' is-active' : ''}`}
                              aria-pressed={active}
                              disabled={updatingId === item.id}
                              onClick={() => void changeItem(item, { style })}
                            >
                              {STYLE_LABEL[style]}
                            </button>
                          )
                        })}
                      </div>
                    )}
                    <div
                      className="notes__swatches"
                      role="group"
                      aria-label={item.kind === 'note' ? '高亮颜色' : '纯高亮颜色'}
                    >
                      {HIGHLIGHT_COLORS.map((color) => {
                        const active = item.color === color
                        return (
                          <button
                            key={color}
                            type="button"
                            className={`notes__swatch notes__swatch--${color}${active ? ' is-on' : ''}`}
                            title={COLOR_LABEL[color]}
                            aria-label={`换成${COLOR_LABEL[color]}色`}
                            aria-pressed={active}
                            disabled={updatingId === item.id}
                            onClick={() => void changeItem(item, { color })}
                          />
                        )
                      })}
                    </div>
                  </div>

                  {editing ? (
                    <div className="notes__edit">
                      <textarea
                        className="notes__textarea"
                        value={draft}
                        autoFocus
                        placeholder="写点什么（留空就只保留划线）"
                        onChange={(event) => setDraft(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === 'Escape') {
                            event.preventDefault()
                            event.stopPropagation()
                            cancelEdit()
                          }
                          if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                            event.preventDefault()
                            void saveEdit(item)
                          }
                        }}
                      />
                      <div className="notes__edit-actions">
                        <button className="btn btn--ghost btn--small" onClick={cancelEdit}>
                          取消
                        </button>
                        <button
                          className="btn btn--primary btn--small"
                          onClick={() => void saveEdit(item)}
                          disabled={saving}
                        >
                          {saving ? '保存中…' : '保存'}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="notes__actions">
                      <button className="btn btn--ghost btn--small" onClick={() => beginEdit(item)}>
                        编辑内容
                      </button>
                      <button
                        className="btn btn--ghost btn--small notes__delete"
                        onClick={() => scheduleDelete(item)}
                      >
                        删除
                      </button>
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        )}
      </div>

      <footer className="notes__footer">
        <span className="notes__footer-hint">
          {highlights.length ? `共 ${highlights.length} 条，${noteCount} 条有内容` : '还没有内容'}
        </span>
        {/* 颜色图例不再放在页脚：每条上面已经有 6 色色点，图例只会重复一遍 */}
        <span className="notes__footer-tip">点色点 / 样式可直接改</span>
      </footer>

      {pendingDelete && (
        <div className="notes__undo" key={pendingDelete.id} role="status" aria-live="polite">
          <span>已删除「{pendingDelete.quote.slice(0, 16)}」</span>
          <button className="btn btn--small" onClick={undoDelete}>
            撤销
          </button>
          <span
            className="notes__undo-timer"
            style={{ '--undo-ms': `${UNDO_WINDOW_MS}ms` } as React.CSSProperties}
            aria-hidden="true"
          />
        </div>
      )}
    </aside>
  )
}
