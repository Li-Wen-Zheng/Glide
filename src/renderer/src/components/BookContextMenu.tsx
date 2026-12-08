import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { computePosition, flip, offset, shift } from '@floating-ui/dom'
import type { Book, BookGroup } from '@core/types'
import { Icon } from './Icon'
import '../styles/book-detail.css'

function useFloatingContextMenu(
  menuRef: React.RefObject<HTMLDivElement | null>,
  x: number,
  y: number,
  onClose: () => void,
  layoutKey = ''
): void {
  useLayoutEffect(() => {
    const el = menuRef.current
    if (!el) return
    const virtual = {
      getBoundingClientRect: () => ({
        x,
        y,
        top: y,
        left: x,
        bottom: y,
        right: x,
        width: 0,
        height: 0
      })
    }
    let alive = true
    void computePosition(virtual, el, {
      placement: 'bottom-start',
      strategy: 'fixed',
      middleware: [offset(4), flip({ padding: 8 }), shift({ padding: 8 })]
    }).then((pos) => {
      if (!alive || !menuRef.current) return
      menuRef.current.style.left = `${Math.round(pos.x)}px`
      menuRef.current.style.top = `${Math.round(pos.y)}px`
    })
    return () => {
      alive = false
    }
  }, [menuRef, x, y, layoutKey])

  useEffect(() => {
    const onDown = (e: Event): void => {
      if (e.target instanceof Node && menuRef.current?.contains(e.target)) return
      onClose()
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        onClose()
      }
    }
    const onScrollOrResize = (): void => onClose()

    window.addEventListener('pointerdown', onDown, true)
    window.addEventListener('mousedown', onDown, true)
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('resize', onScrollOrResize)
    window.addEventListener('scroll', onScrollOrResize, true)
    return () => {
      window.removeEventListener('pointerdown', onDown, true)
      window.removeEventListener('mousedown', onDown, true)
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('resize', onScrollOrResize)
      window.removeEventListener('scroll', onScrollOrResize, true)
    }
  }, [menuRef, onClose])
}

export interface BookContextMenuProps {
  book: Book
  x: number
  y: number
  selectedCount: number
  groups: BookGroup[]
  targetBookIds: string[]
  hasGroupedTarget: boolean
  onClose: () => void
  onOpenBook: (book: Book) => void
  onShowDetail: (book: Book) => void
  onMoveToGroup: (bookIds: string[], groupId: string | null) => void
  onCreateGroupForBooks: (bookIds: string[]) => void
  onExportSingle: (book: Book) => void
  onExportBatch: (book: Book) => void
  onRemoveBook: (book: Book) => void
}

export default function BookContextMenu({
  book,
  x,
  y,
  selectedCount,
  groups,
  targetBookIds,
  hasGroupedTarget,
  onClose,
  onOpenBook,
  onShowDetail,
  onMoveToGroup,
  onCreateGroupForBooks,
  onExportSingle,
  onExportBatch,
  onRemoveBook
}: BookContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null)
  const [groupOpen, setGroupOpen] = useState(false)
  useFloatingContextMenu(menuRef, x, y, onClose, `${groupOpen ? 'open' : 'closed'}:${groups.length}`)

  const currentGroup = book.groupId ? groups.find((g) => g.id === book.groupId) : undefined

  return createPortal(
    <div
      ref={menuRef}
      className="book-ctx-menu"
      role="menu"
      aria-label={`书籍《${book.title}》操作菜单`}
      style={{ left: x, top: y }}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div className="book-ctx-menu__head">
        <span className="book-ctx-menu__title">{book.title}</span>
        {book.author && <span className="book-ctx-menu__sub">{book.author}</span>}
      </div>

      <button
        type="button"
        role="menuitem"
        className="book-ctx-menu__item"
        onClick={() => {
          onClose()
          onOpenBook(book)
        }}
      >
        <span className="book-ctx-menu__icon">
          <Icon name="book" size={14} />
        </span>
        <span className="book-ctx-menu__label">打开阅读</span>
      </button>

      <button
        type="button"
        role="menuitem"
        className="book-ctx-menu__item"
        onClick={() => {
          onClose()
          onShowDetail(book)
        }}
      >
        <span className="book-ctx-menu__icon">
          <Icon name="clock" size={14} />
        </span>
        <span className="book-ctx-menu__label">书籍详情与时长</span>
      </button>

      <div className="book-ctx-menu__divider" role="separator" />

      <button
        type="button"
        role="menuitem"
        className={`book-ctx-menu__item${groupOpen ? ' is-expanded' : ''}`}
        aria-expanded={groupOpen}
        onClick={() => setGroupOpen((prev) => !prev)}
      >
        <span className="book-ctx-menu__icon">
          <Icon name="layers" size={14} />
        </span>
        <span className="book-ctx-menu__label">移入分组</span>
        {targetBookIds.length > 1 ? (
          <span className="book-ctx-menu__badge">{targetBookIds.length} 本</span>
        ) : currentGroup ? (
          <span className="book-ctx-menu__hint">{currentGroup.name}</span>
        ) : null}
        <span className={`book-ctx-menu__chev${groupOpen ? ' is-open' : ''}`}>
          <Icon name="chevron-right" size={13} />
        </span>
      </button>

      {groupOpen && (
        <div className="book-ctx-menu__sublist" role="group" aria-label="选择目标分组">
          {groups.map((group) => {
            const isCurrent = targetBookIds.length === 1 && book.groupId === group.id
            return (
              <button
                key={group.id}
                type="button"
                role="menuitem"
                className={`book-ctx-menu__subitem${isCurrent ? ' is-current' : ''}`}
                disabled={isCurrent}
                onClick={() => {
                  onClose()
                  onMoveToGroup(targetBookIds, group.id)
                }}
              >
                <span className="book-ctx-menu__subicon">
                  <Icon name={isCurrent ? 'check' : 'folder'} size={13} />
                </span>
                <span className="book-ctx-menu__label">{group.name}</span>
              </button>
            )
          })}
          <button
            type="button"
            role="menuitem"
            className="book-ctx-menu__subitem book-ctx-menu__subitem--create"
            onClick={() => {
              onClose()
              onCreateGroupForBooks(targetBookIds)
            }}
          >
            <span className="book-ctx-menu__subicon">
              <Icon name="plus" size={13} />
            </span>
            <span className="book-ctx-menu__label">新建分组并移入…</span>
          </button>
          {hasGroupedTarget && (
            <button
              type="button"
              role="menuitem"
              className="book-ctx-menu__subitem"
              onClick={() => {
                onClose()
                onMoveToGroup(targetBookIds, null)
              }}
            >
              <span className="book-ctx-menu__subicon">
                <Icon name="arrow-left" size={13} />
              </span>
              <span className="book-ctx-menu__label">移出分组（放回主书架）</span>
            </button>
          )}
        </div>
      )}

      <div className="book-ctx-menu__divider" role="separator" />

      <button
        type="button"
        role="menuitem"
        className="book-ctx-menu__item"
        onClick={() => {
          onClose()
          onExportSingle(book)
        }}
      >
        <span className="book-ctx-menu__icon">
          <Icon name="download" size={14} />
        </span>
        <span className="book-ctx-menu__label">导出 Markdown…</span>
      </button>

      <button
        type="button"
        role="menuitem"
        className="book-ctx-menu__item"
        onClick={() => {
          onClose()
          onExportBatch(book)
        }}
      >
        <span className="book-ctx-menu__icon">
          <Icon name="folder" size={14} />
        </span>
        <span className="book-ctx-menu__label">批量导出多本到文件夹…</span>
        {selectedCount > 1 && <span className="book-ctx-menu__badge">{selectedCount} 本</span>}
      </button>

      <div className="book-ctx-menu__divider" role="separator" />

      <button
        type="button"
        role="menuitem"
        className="book-ctx-menu__item book-ctx-menu__item--danger"
        onClick={() => {
          onClose()
          onRemoveBook(book)
        }}
      >
        <span className="book-ctx-menu__icon">
          <Icon name="trash" size={14} />
        </span>
        <span className="book-ctx-menu__label">从书库删除</span>
      </button>
    </div>,
    document.body
  )
}

export interface GroupContextMenuProps {
  group: BookGroup
  bookCount: number
  x: number
  y: number
  onClose: () => void
  onOpenGroup: (group: BookGroup) => void
  onRenameGroup: (group: BookGroup) => void
  onDeleteGroup: (group: BookGroup) => void
}

export function GroupContextMenu({
  group,
  bookCount,
  x,
  y,
  onClose,
  onOpenGroup,
  onRenameGroup,
  onDeleteGroup
}: GroupContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null)
  useFloatingContextMenu(menuRef, x, y, onClose)

  return createPortal(
    <div
      ref={menuRef}
      className="book-ctx-menu"
      role="menu"
      aria-label={`分组《${group.name}》操作菜单`}
      style={{ left: x, top: y }}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div className="book-ctx-menu__head">
        <span className="book-ctx-menu__title">{group.name}</span>
        <span className="book-ctx-menu__sub">{bookCount > 0 ? `共 ${bookCount} 本书` : '空分组'}</span>
      </div>

      <button
        type="button"
        role="menuitem"
        className="book-ctx-menu__item"
        onClick={() => {
          onClose()
          onOpenGroup(group)
        }}
      >
        <span className="book-ctx-menu__icon">
          <Icon name="folder" size={14} />
        </span>
        <span className="book-ctx-menu__label">打开分组</span>
      </button>

      <button
        type="button"
        role="menuitem"
        className="book-ctx-menu__item"
        onClick={() => {
          onClose()
          onRenameGroup(group)
        }}
      >
        <span className="book-ctx-menu__icon">
          <Icon name="pencil" size={14} />
        </span>
        <span className="book-ctx-menu__label">重命名分组…</span>
      </button>

      <div className="book-ctx-menu__divider" role="separator" />

      <button
        type="button"
        role="menuitem"
        className="book-ctx-menu__item book-ctx-menu__item--danger"
        onClick={() => {
          onClose()
          onDeleteGroup(group)
        }}
      >
        <span className="book-ctx-menu__icon">
          <Icon name="trash" size={14} />
        </span>
        <span className="book-ctx-menu__label">解散分组</span>
      </button>
    </div>,
    document.body
  )
}

export interface GroupPickerMenuProps {
  x: number
  y: number
  groups: BookGroup[]
  selectedCount: number
  hasGroupedTarget: boolean
  onClose: () => void
  onMoveToGroup: (groupId: string | null) => void
  onCreateGroup: () => void
}

export function GroupPickerMenu({
  x,
  y,
  groups,
  selectedCount,
  hasGroupedTarget,
  onClose,
  onMoveToGroup,
  onCreateGroup
}: GroupPickerMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null)
  useFloatingContextMenu(menuRef, x, y, onClose, String(groups.length))

  return createPortal(
    <div
      ref={menuRef}
      className="book-ctx-menu"
      role="menu"
      aria-label="选择目标分组"
      style={{ left: x, top: y }}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div className="book-ctx-menu__head">
        <span className="book-ctx-menu__title">移入分组</span>
        <span className="book-ctx-menu__sub">已选 {selectedCount} 本书</span>
      </div>

      {groups.map((group) => (
        <button
          key={group.id}
          type="button"
          role="menuitem"
          className="book-ctx-menu__item"
          onClick={() => {
            onClose()
            onMoveToGroup(group.id)
          }}
        >
          <span className="book-ctx-menu__icon">
            <Icon name="folder" size={14} />
          </span>
          <span className="book-ctx-menu__label">{group.name}</span>
        </button>
      ))}

      {groups.length > 0 && <div className="book-ctx-menu__divider" role="separator" />}

      <button
        type="button"
        role="menuitem"
        className="book-ctx-menu__item"
        onClick={() => {
          onClose()
          onCreateGroup()
        }}
      >
        <span className="book-ctx-menu__icon">
          <Icon name="plus" size={14} />
        </span>
        <span className="book-ctx-menu__label">新建分组并移入…</span>
      </button>

      {hasGroupedTarget && (
        <button
          type="button"
          role="menuitem"
          className="book-ctx-menu__item"
          onClick={() => {
            onClose()
            onMoveToGroup(null)
          }}
        >
          <span className="book-ctx-menu__icon">
            <Icon name="arrow-left" size={14} />
          </span>
          <span className="book-ctx-menu__label">移出分组（放回主书架）</span>
        </button>
      )}
    </div>,
    document.body
  )
}
