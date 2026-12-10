import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { HIGHLIGHT_COLORS } from '@core/types'
import type { Bookmark, BookmarkColor, BookmarkPatch } from '@core/types'
import { indexBookmarksForToc, normalizeChapterLabel } from '../lib/bookmarks'
import { tocLabel } from '../lib/foliate'
import type { TocItem } from '../lib/foliate'
import { Icon } from './Icon'
import '../styles/bookmarks.css'

interface TocTreeProps {
  items: TocItem[]
  bookmarks: Bookmark[]
  /** 当前章节名：和目录条目同名时高亮那一行 */
  activeLabel?: string
  /** 刚加的书签 id：滚到它并亮一下，别让新书签加在看不见的地方 */
  highlightId?: string | null
  onJumpChapter: (href: string) => void
  onJumpBookmark: (item: Bookmark) => void
  onUpdateBookmark: (id: string, patch: BookmarkPatch) => Promise<void>
  onDeleteBookmark: (id: string) => Promise<void>
}

/** 书签色点和笔记共用 @core/types 里同一套六色，顺序也一致 */
const COLORS: readonly BookmarkColor[] = HIGHLIGHT_COLORS

const COLOR_LABEL: Record<BookmarkColor, string> = {
  amber: '琥珀',
  green: '绿',
  blue: '蓝',
  pink: '粉',
  purple: '紫',
  gray: '灰'
}

/** 一行书签的正文：写了备注（改名 / 写备注都存进 note）就显示备注，否则显示建书签时抓的书摘 */
function primaryText(item: Bookmark): string {
  const note = item.note.trim()
  if (note) return note
  const excerpt = item.excerpt.trim()
  return excerpt ? `「${excerpt}」` : '（这一页没有可用正文）'
}

/**
 * 目录树 + 书签。
 *
 * 书签**嵌在章节节点下面**（章节名 → 该章的书签），不是另开一块列表；
 * 挂不上任何节点的书签归到末尾的「其他位置的书签」。
 * 点书签跳回书里；点这一行的铅笔（或双击文字）把这一行就地变成输入框，
 * 可以改名 / 写备注、换六色、删除——编辑器就在书签行内，不再另展开一块。
 */
export default function TocTree(props: TocTreeProps): React.JSX.Element {
  const {
    items,
    bookmarks,
    activeLabel,
    highlightId,
    onJumpChapter,
    onJumpBookmark,
    onUpdateBookmark,
    onDeleteBookmark
  } = props
  const rootRef = useRef<HTMLDivElement | null>(null)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  /** 刚加的那条：亮一秒多再退回去 */
  const [flashId, setFlashId] = useState<string | null>(null)

  const index = useMemo(() => indexBookmarksForToc(items, bookmarks), [items, bookmarks])

  // 新加的书签可能落在目录的下一屏：滚到它、亮一下，免得以为"没加上"
  useEffect(() => {
    if (!highlightId) return
    const node = rootRef.current?.querySelector<HTMLElement>(
      `[data-bookmark-id="${highlightId}"]`
    )
    if (!node) return
    node.scrollIntoView({ block: 'nearest' })
    setFlashId(highlightId)
    const timer = window.setTimeout(() => setFlashId(null), 1400)
    return () => window.clearTimeout(timer)
  }, [highlightId])

  // 正在编辑的那条没了（被删 / 换书）：把编辑态收掉
  useEffect(() => {
    if (editingId && !bookmarks.some((item) => item.id === editingId)) {
      setEditingId(null)
      setDraft('')
    }
  }, [bookmarks, editingId])

  const beginEdit = (item: Bookmark): void => {
    setNotice(null)
    setEditingId(item.id)
    setDraft(item.note)
  }

  const cancelEdit = (): void => {
    setEditingId(null)
    setDraft('')
  }

  const saveEdit = useCallback(
    async (item: Bookmark): Promise<void> => {
      if (busy) return
      setBusy(true)
      setNotice(null)
      try {
        await onUpdateBookmark(item.id, { note: draft })
        setEditingId(null)
        setDraft('')
      } catch (error) {
        setNotice(`保存备注失败：${error instanceof Error ? error.message : String(error)}`)
      } finally {
        setBusy(false)
      }
    },
    [busy, draft, onUpdateBookmark]
  )

  const changeColor = async (item: Bookmark, color: BookmarkColor): Promise<void> => {
    if (item.color === color) return
    setNotice(null)
    try {
      await onUpdateBookmark(item.id, { color })
    } catch (error) {
      setNotice(`换颜色失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const remove = async (item: Bookmark): Promise<void> => {
    setNotice(null)
    try {
      await onDeleteBookmark(item.id)
    } catch (error) {
      setNotice(`删除失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /** 六色色板：编辑态行内用 */
  const renderColors = (item: Bookmark): React.JSX.Element => (
    <span className="toc__mark-colors" role="group" aria-label="书签颜色">
      {COLORS.map((color) => (
        <button
          key={color}
          type="button"
          className={`toc__mark-swatch toc__mark-swatch--${color}${
            item.color === color ? ' is-on' : ''
          }`}
          title={COLOR_LABEL[color]}
          aria-label={`换成${COLOR_LABEL[color]}色`}
          aria-pressed={item.color === color}
          onClick={() => void changeColor(item, color)}
        />
      ))}
    </span>
  )

  const renderMark = (item: Bookmark): React.JSX.Element => {
    const editing = editingId === item.id
    return (
      <li
        className={`toc__mark${flashId === item.id ? ' is-new' : ''}`}
        key={item.id}
        data-bookmark-id={item.id}
      >
        {editing ? (
          // 编辑态：整行变成输入框 + 色板 + 保存/取消/删除，不再在下面另开一块编辑器
          <div className="toc__mark-row toc__mark-row--editing">
            <span className={`toc__mark-dot toc__mark-dot--${item.color}`} aria-hidden="true" />
            <input
              className="toc__mark-input"
              value={draft}
              autoFocus
              placeholder="书签名称 / 备注（默认显示书摘）"
              aria-label="书签名称 / 备注"
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                // Esc 收起编辑、Enter 保存；别让按键继续冒泡去关掉整个目录面板
                if (event.key === 'Escape') {
                  event.stopPropagation()
                  cancelEdit()
                }
                if (event.key === 'Enter') {
                  event.preventDefault()
                  event.stopPropagation()
                  void saveEdit(item)
                }
              }}
            />
            <div className="toc__mark-editbar">
              {renderColors(item)}
              <span className="toc__mark-actions">
                <button
                  className="toc__mark-tool toc__mark-tool--primary"
                  onClick={() => void saveEdit(item)}
                  title="保存备注（Enter）"
                  disabled={busy}
                >
                  {busy ? '保存中…' : '保存'}
                </button>
                <button className="toc__mark-tool" onClick={cancelEdit} title="取消编辑（Esc）">
                  取消
                </button>
                <button
                  className="toc__mark-tool toc__mark-tool--danger"
                  onClick={() => void remove(item)}
                  title="删除这条书签"
                >
                  删除
                </button>
              </span>
            </div>
          </div>
        ) : (
          <div className="toc__mark-row">
            <button
              className="toc__mark-main"
              onClick={(event) => {
                // 双击的第二下不再跳转：第一次点击已经把书页带到位了
                if (event.detail > 1) return
                onJumpBookmark(item)
              }}
              onDoubleClick={() => beginEdit(item)}
              title={
                item.scope === 'sentence'
                  ? '跳到句末书签（双击改名 / 写备注）'
                  : '跳到书签位置（双击改名 / 写备注）'
              }
            >
              <span
                className={`toc__mark-dot toc__mark-dot--${item.color}`}
                aria-hidden="true"
              />
              <span className="toc__mark-text">{primaryText(item)}</span>
            </button>
            <button
              className="toc__mark-edit"
              onClick={() => beginEdit(item)}
              title="改名 / 写备注"
              aria-label="改名 / 写备注"
            >
              <Icon name="pencil" size={11} />
            </button>
          </div>
        )}
      </li>
    )
  }

  /**
   * 递归渲染目录。`consumed` 保证同名章节只挂一次书签：
   * 少数书的目录里会有多个同名条目，书签挂在第一个上，不会在树上出现两遍。
   */
  const renderList = (
    list: TocItem[],
    depth: number,
    consumed: Set<string>
  ): React.JSX.Element => (
    <ul className="toc__list" style={{ paddingLeft: depth === 0 ? 0 : 14 }}>
      {list.map((item, itemIndex) => {
        const label = tocLabel(item.label)
        const key = normalizeChapterLabel(label)
        const current = Boolean(activeLabel) && label === activeLabel
        const marks = !consumed.has(key) ? index.byLabel.get(key) : undefined
        if (marks?.length) consumed.add(key)
        return (
          <li key={`${item.href}-${itemIndex}`}>
            {item.href ? (
              <button
                className={`toc__item${current ? ' is-current' : ''}${
                  marks?.length ? ' has-marks' : ''
                }`}
                onClick={() => onJumpChapter(item.href)}
                aria-current={current ? 'location' : undefined}
              >
                {label}
              </button>
            ) : (
              <span className={`toc__item toc__item--static${current ? ' is-current' : ''}`}>
                {label}
              </span>
            )}
            {item.subitems?.length ? renderList(item.subitems, depth + 1, consumed) : null}
            {marks?.length ? (
              <ul className="toc__list toc__list--marks">{marks.map(renderMark)}</ul>
            ) : null}
          </li>
        )
      })}
    </ul>
  )

  return (
    <div className="toc" ref={rootRef}>
      {notice && (
        <p className="toc__notice" role="status" aria-live="polite">
          {notice}
        </p>
      )}

      {items.length ? (
        renderList(items, 0, new Set<string>())
      ) : (
        <p className="panel__empty">这本书没有目录信息</p>
      )}

      {index.orphans.length > 0 && (
        <div className="toc__orphan">
          <p className="toc__orphan-title">{items.length > 0 ? '其他位置的书签' : '书签'}</p>
          <ul className="toc__list toc__list--marks">{index.orphans.map(renderMark)}</ul>
        </div>
      )}

      {bookmarks.length === 0 && (
        <p className="toc__hint">
          还没有书签：右键正文可在该句末加书签，悬停正文按书签键（默认 <b>M</b>，可在设置里改）也可直接标到句末；
          <br />
          未悬停正文时按 <b>M</b> 或点底栏书签按钮则按当前页加 / 取消书签。
          <br />
          加好的书签会挂在对应章节下面，点它跳回原位；点铅笔或双击文字可以改名 / 写备注 / 换色。
        </p>
      )}
    </div>
  )
}
