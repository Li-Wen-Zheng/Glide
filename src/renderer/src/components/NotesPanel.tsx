import { useEffect, useMemo, useRef, useState } from 'react'
import type { Highlight, HighlightColor, HighlightExportFormat, HighlightPatch } from '@core/types'
import { Icon } from './Icon'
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
}

const COLOR_LABEL: Record<HighlightColor, string> = {
  amber: '琥珀',
  green: '绿',
  blue: '蓝',
  pink: '粉'
}

const UNDO_WINDOW_MS = 5000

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
  const { bookId, bookTitle, highlights, focusId, onFocusConsumed, onClose, onUpdate, onDelete, onJump } = props
  const [editingId, setEditingId] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [saving, setSaving] = useState(false)
  const [pendingDelete, setPendingDelete] = useState<Highlight | null>(null)
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null)
  const [exporting, setExporting] = useState<HighlightExportFormat | null>(null)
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
    setEditingId(item.id)
    setDraft(item.note)
    onFocusConsumed()
    window.setTimeout(() => {
      listRef.current?.querySelector<HTMLElement>(`[data-note-id="${item.id}"]`)?.scrollIntoView({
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
      await onUpdate(item.id, { note: draft, kind: draft.trim() ? 'note' : 'highlight' })
      setEditingId(null)
      setDraft('')
      setNotice({ ok: true, text: '笔记已保存' })
    } catch (error) {
      setNotice({ ok: false, text: `保存失败：${error instanceof Error ? error.message : String(error)}` })
    } finally {
      setSaving(false)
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

  const visible = ordered.filter((item) => item.id !== pendingDelete?.id)
  const noteCount = highlights.filter((item) => item.kind === 'note' || item.note.trim()).length

  return (
    <aside className="panel panel--right panel--notes" aria-label="高亮与笔记">
      <div className="panel__header">
        <span className="panel__heading">
          <Icon name="note" size={14} />
          高亮与笔记
          <span className="notes__count">{highlights.length}</span>
        </span>
        <button className="btn btn--ghost btn--small" onClick={onClose}>
          关闭
        </button>
      </div>

      <div className="notes__toolbar">
        <span className="notes__toolbar-label">导出</span>
        {(['json', 'csv', 'markdown'] as HighlightExportFormat[]).map((format) => (
          <button
            key={format}
            className="btn btn--small"
            onClick={() => void exportNotes(format)}
            disabled={exporting !== null || highlights.length === 0}
            title={`导出为 ${format.toUpperCase()}`}
          >
            {format === 'markdown' ? 'Markdown' : format.toUpperCase()}
          </button>
        ))}
      </div>

      {notice && (
        <p className={`notes__notice${notice.ok ? ' is-ok' : ' is-bad'}`} role="status" aria-live="polite">
          {notice.text}
        </p>
      )}

      <div className="panel__body notes__body">
        {highlights.length === 0 ? (
          <p className="panel__empty">
            选中书里的文字 → 「高亮」或「笔记」。
            <br />
            高亮会留在书页上，笔记可以随时回来编辑、导出。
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
                      {item.kind === 'note' && <span className="notes__tag">笔记</span>}
                    </span>
                    {!editing && item.note.trim() && <span className="notes__note">{item.note}</span>}
                  </button>

                  {editing ? (
                    <div className="notes__edit">
                      <textarea
                        className="notes__textarea"
                        value={draft}
                        autoFocus
                        placeholder="写点什么（留空就只保留高亮）"
                        onChange={(event) => setDraft(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === 'Escape') cancelEdit()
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
                        编辑笔记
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
          {highlights.length ? `共 ${highlights.length} 条，${noteCount} 条有笔记` : '还没有内容'}
        </span>
        <span className="notes__colors" aria-label="颜色">
          {(Object.keys(COLOR_LABEL) as HighlightColor[]).map((color) => (
            <span key={color} className={`notes__dot notes__dot--${color}`} title={COLOR_LABEL[color]} />
          ))}
        </span>
      </footer>

      {pendingDelete && (
        <div className="notes__undo" role="status" aria-live="polite">
          <span>已删除「{pendingDelete.quote.slice(0, 16)}」</span>
          <button className="btn btn--small" onClick={undoDelete}>
            撤销
          </button>
        </div>
      )}
    </aside>
  )
}
