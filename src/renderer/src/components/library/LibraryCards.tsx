/**
 * 书库视图卡片组件：单本书卡、分组拼贴卡片及长按拖拽浮空替身。
 *
 * 从 Library.tsx 拆出以保持页面主文件职责聚焦，所有 DOM 结构、样式类名与
 * `data-book-id` / `data-group-id` 属性保持不变。
 */
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Book, BookGroup } from '@core/types'
import { cachedCoverUrl, isCoverLoaded, loadCoverUrl, markCoverLoaded } from '../../lib/cover-cache'
import { prefersReducedMotion } from '../../lib/reduced-motion'
import type { ShelfDragGhost } from '../../lib/use-shelf-drag'
import type { BookOpenOrigin } from '../BookOpening'
import { Icon } from '../Icon'

export function useLazyBookCover(
  bookId: string,
  hasCover: boolean,
  anchorRef: React.RefObject<HTMLElement | null>
): { url: string | null } {
  const [url, setUrl] = useState<string | null>(() => (hasCover ? cachedCoverUrl(bookId) : null))
  const [near, setNear] = useState(false)

  useEffect(() => {
    setUrl(hasCover ? cachedCoverUrl(bookId) : null)
  }, [bookId, hasCover])

  useEffect(() => {
    const el = anchorRef.current
    if (!el || !hasCover || url) return
    if (typeof IntersectionObserver === 'undefined') {
      setNear(true)
      return
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return
        setNear(true)
        observer.disconnect()
      },
      { rootMargin: '600px 0px' }
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [anchorRef, hasCover, url])

  useEffect(() => {
    if (!near || !hasCover || url) return
    let cancelled = false
    void loadCoverUrl(bookId).then((next) => {
      if (!cancelled) setUrl(next)
    })
    return () => {
      cancelled = true
    }
  }, [near, bookId, hasCover, url])

  return { url }
}

export interface BookCardProps {
  book: Book
  index: number
  groupName?: string | null
  onOpen: (book: Book, origin: BookOpenOrigin) => void
  onRemove: (book: Book) => void
  onShowDetail?: (book: Book) => void
  onContextMenu?: (book: Book, x: number, y: number) => void
  selected?: boolean
  selectMode?: boolean
  onToggleSelect?: (book: Book) => void
  onPointerDown?: (
    book: Book,
    coverSrc: string | null,
    event: React.PointerEvent<HTMLLIElement>
  ) => void
  opening?: boolean
  closing?: boolean
  closingHidden?: boolean
  holding?: boolean
  dragSource?: boolean
  dragDropping?: boolean
  justDropped?: boolean
  cardFloat?: boolean
  isScrollingRef?: React.RefObject<boolean>
}

export const BookCard = memo(function BookCard({
  book,
  index,
  groupName = null,
  onOpen,
  onRemove,
  onShowDetail,
  onContextMenu,
  selected = false,
  selectMode = false,
  onToggleSelect,
  onPointerDown,
  opening = false,
  closing = false,
  closingHidden = false,
  holding = false,
  dragSource = false,
  dragDropping = false,
  justDropped = false,
  cardFloat = true,
  isScrollingRef
}: BookCardProps): React.JSX.Element {
  const coverRef = useRef<HTMLElement | null>(null)
  const cardRef = useRef<HTMLLIElement | null>(null)
  const glareBandRef = useRef<HTMLSpanElement | null>(null)
  const hoverBoundsRef = useRef<{ left: number; width: number } | null>(null)
  const { url } = useLazyBookCover(book.id, book.hasCover, cardRef)
  const loaded = isCoverLoaded(url)

  const openBook = (): void => {
    const rect = coverRef.current?.getBoundingClientRect()
    const coverSrc =
      url ??
      (coverRef.current instanceof HTMLImageElement ? coverRef.current.currentSrc : null)
    if (!rect || rect.width < 4) {
      onOpen(book, {
        left: window.innerWidth / 2 - 85,
        top: window.innerHeight / 2 - 128,
        width: 170,
        height: 255,
        coverSrc
      })
      return
    }
    onOpen(book, {
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height,
      coverSrc
    })
  }

  const onPointerEnter = (): void => {
    if (!cardFloat || isScrollingRef?.current || prefersReducedMotion()) return
    const card = cardRef.current
    if (!card) return
    const rect = card.getBoundingClientRect()
    if (rect.width > 0) hoverBoundsRef.current = { left: rect.left, width: rect.width }
  }

  const onPointerMove = (event: React.MouseEvent<HTMLLIElement>): void => {
    if (!cardFloat || isScrollingRef?.current || prefersReducedMotion()) return
    const band = glareBandRef.current
    if (!band) return
    let bounds = hoverBoundsRef.current
    if (!bounds) {
      const card = cardRef.current
      if (!card) return
      const rect = card.getBoundingClientRect()
      if (!rect.width) return
      bounds = { left: rect.left, width: rect.width }
      hoverBoundsRef.current = bounds
    }
    const px = Math.min(1, Math.max(0, (event.clientX - bounds.left) / bounds.width))
    const shiftPct = (px - 0.5) * 44
    band.style.transform = `translate3d(${shiftPct.toFixed(1)}%, 0, 0)`
  }

  const resetSheen = (): void => {
    hoverBoundsRef.current = null
    if (glareBandRef.current) glareBandRef.current.style.transform = 'translate3d(0, 0, 0)'
  }

  useEffect(() => {
    if (!cardFloat && glareBandRef.current) {
      glareBandRef.current.style.transform = 'translate3d(0, 0, 0)'
    }
  }, [cardFloat])

  const percent = Math.round(book.percent * 100)
  const finished = book.percent >= 0.995
  const started = book.percent > 0
  const shownPercent = Math.max(1, percent)

  return (
    <li
      ref={cardRef}
      className={`book-card${selected ? ' is-selected' : ''}${opening ? ' is-opening' : ''}${closing ? ' is-closing' : ''}${closingHidden ? ' is-closing--hidden' : ''}${holding ? ' is-holding' : ''}${dragSource ? ' is-drag-source' : ''}${dragDropping ? ' is-drag-dropping' : ''}${justDropped ? ' is-just-dropped' : ''}`}
      data-book-id={book.id}
      style={{ '--i': index } as React.CSSProperties}
      onMouseEnter={onPointerEnter}
      onMouseMove={onPointerMove}
      onMouseLeave={resetSheen}
      onContextMenu={(event) => {
        event.preventDefault()
        event.stopPropagation()
        onContextMenu?.(book, event.clientX, event.clientY)
      }}
      onPointerDown={(event) => {
        const coverSrc =
          url ??
          (coverRef.current instanceof HTMLImageElement ? coverRef.current.currentSrc : null)
        onPointerDown?.(book, coverSrc, event)
      }}
    >
      <button
        className="book-card__open"
        onClick={(event) => {
          if (selectMode || event.ctrlKey || event.metaKey) {
            event.preventDefault()
            onToggleSelect?.(book)
            return
          }
          event.currentTarget.blur()
          openBook()
        }}
        title={selectMode ? `选择《${book.title}》` : `打开《${book.title}》`}
        aria-label={selectMode ? `选择《${book.title}》` : `打开《${book.title}》`}
      >
        <span className="book-card__frame">
          <span className="book-card__pages" aria-hidden="true" />
          {url ? (
            <>
              <img
                ref={coverRef as React.RefObject<HTMLImageElement>}
                className={`book-cover${loaded ? ' is-loaded' : ''}`}
                src={url}
                alt=""
                decoding="async"
                draggable={false}
                onLoad={(e) => {
                  markCoverLoaded(url)
                  e.currentTarget.classList.add('is-loaded')
                }}
              />
              {!loaded && <span className="book-card__cover-skeleton" aria-hidden="true" />}
            </>
          ) : (
            <div
              ref={coverRef as React.RefObject<HTMLDivElement>}
              className="book-cover book-cover--empty"
              aria-hidden="true"
            >
              <span className="book-cover__initial">{book.title.slice(0, 1)}</span>
              <span className="book-cover__lines" />
            </div>
          )}
          <span className="book-card__glare" aria-hidden="true">
            <span ref={glareBandRef} className="book-card__glare-band" />
          </span>
          {(selectMode || selected) && (
            <span className={`book-card__select-check${selected ? ' is-checked' : ''}`} aria-hidden="true">
              {selected && <Icon name="check" size={12} />}
            </span>
          )}
          {started && !(selectMode || selected) && (
            <span className={`book-card__badge${finished ? ' book-card__badge--done' : ''}`}>
              {finished ? '已读完' : `读至 ${shownPercent}%`}
            </span>
          )}
        </span>

        <span className="book-card__meta">
          <span className="book-card__title">{book.title}</span>
          <span className="book-card__author">
            {groupName ? `${book.author ?? '未知作者'} · ${groupName}` : book.author ?? '未知作者'}
          </span>
          <span className="book-card__progress">
            <span
              className={`book-card__progress-bar${finished ? ' is-done' : ''}`}
              style={{ width: `${finished ? 100 : Math.max(percent, started ? 2 : 0)}%` }}
            />
          </span>
        </span>
      </button>

      {onShowDetail && (
        <button
          className="book-card__detail-btn"
          data-no-drag="true"
          title="书籍详情与时长"
          aria-label={`查看《${book.title}》详情与阅读时长`}
          onClick={() => onShowDetail(book)}
        >
          <Icon name="clock" size={13} />
        </button>
      )}
      <button
        className="book-card__remove"
        data-no-drag="true"
        title="从书库删除"
        aria-label={`从书库删除《${book.title}》`}
        onClick={() => onRemove(book)}
      >
        <Icon name="trash" size={13} />
      </button>
    </li>
  )
})

function GroupMosaicThumb({
  book,
  anchorRef
}: {
  book: Book
  anchorRef: React.RefObject<HTMLLIElement | null>
}): React.JSX.Element {
  const { url } = useLazyBookCover(book.id, book.hasCover, anchorRef)
  const loaded = isCoverLoaded(url)
  if (!url) {
    return (
      <span className="book-group-card__cell book-group-card__cell--monogram" aria-hidden="true">
        <span>{book.title.slice(0, 1)}</span>
      </span>
    )
  }
  return (
    <span className="book-group-card__cell">
      <img
        className={`book-group-card__thumb${loaded ? ' is-loaded' : ''}`}
        src={url}
        alt=""
        decoding="async"
        draggable={false}
        onLoad={(e) => {
          markCoverLoaded(url)
          e.currentTarget.classList.add('is-loaded')
        }}
      />
    </span>
  )
}

export interface GroupCardProps {
  group: BookGroup
  books: Book[]
  index: number
  enteringTarget?: boolean
  justExited?: boolean
  onOpen: (group: BookGroup) => void
  onContextMenu: (group: BookGroup, bookCount: number, x: number, y: number) => void
}

export const GroupCard = memo(function GroupCard({
  group,
  books,
  index,
  enteringTarget = false,
  justExited = false,
  onOpen,
  onContextMenu
}: GroupCardProps): React.JSX.Element {
  const cardRef = useRef<HTMLLIElement | null>(null)
  const previewBooks = useMemo(
    () => [...books].sort((a, b) => Number(b.hasCover) - Number(a.hasCover)).slice(0, 4),
    [books]
  )
  const total = books.length
  const readingCount = books.filter((b) => b.percent > 0 && b.percent < 0.995).length
  const doneCount = books.filter((b) => b.percent >= 0.995).length
  const avgPercent = total > 0 ? Math.round((books.reduce((sum, b) => sum + b.percent, 0) / total) * 100) : 0
  const allDone = total > 0 && doneCount === total
  const subText =
    total === 0
      ? '空分组 · 右键管理'
      : readingCount > 0
        ? `${total} 本 · 在读 ${readingCount} 本`
        : allDone
          ? `${total} 本 · 已全部读完`
          : `共 ${total} 本`

  return (
    <li
      ref={cardRef}
      className={`book-group-card${enteringTarget ? ' is-entering-target' : ''}${justExited ? ' is-just-exited' : ''}`}
      data-group-id={group.id}
      style={{ '--i': index } as React.CSSProperties}
      onContextMenu={(event) => {
        event.preventDefault()
        event.stopPropagation()
        onContextMenu(group, total, event.clientX, event.clientY)
      }}
    >
      <button
        type="button"
        className="book-group-card__open"
        onClick={() => onOpen(group)}
        title={`打开分组《${group.name}》`}
        aria-label={`打开分组《${group.name}》，共 ${total} 本书`}
      >
        <span className="book-group-card__frame">
          <span className="book-group-card__stack" aria-hidden="true" />
          <span className="book-group-card__surface">
            {total === 0 ? (
              <span className="book-group-card__empty" aria-hidden="true">
                <Icon name="folder" size={26} />
                <span>空分组</span>
              </span>
            ) : (
              <span className="book-group-card__mosaic">
                {previewBooks.map((item) => (
                  <GroupMosaicThumb key={item.id} book={item} anchorRef={cardRef} />
                ))}
                {Array.from({ length: Math.max(0, 4 - previewBooks.length) }).map((_, idx) => (
                  <span key={`pad-${idx}`} className="book-group-card__cell book-group-card__cell--ghost" aria-hidden="true" />
                ))}
              </span>
            )}
          </span>
          <span className="book-group-card__count-badge">{total} 本</span>
        </span>

        <span className="book-card__meta">
          <span className="book-card__title">{group.name}</span>
          <span className="book-card__author">{subText}</span>
          <span className="book-card__progress">
            <span
              className={`book-card__progress-bar${allDone ? ' is-done' : ''}`}
              style={{ width: `${allDone ? 100 : avgPercent > 0 ? Math.max(avgPercent, 2) : 0}%` }}
            />
          </span>
        </span>
      </button>

      <button
        type="button"
        className="book-group-card__menu-btn"
        title="管理分组"
        aria-label={`管理分组《${group.name}》`}
        onClick={(event) => {
          event.stopPropagation()
          const rect = event.currentTarget.getBoundingClientRect()
          onContextMenu(group, total, rect.left, rect.bottom + 4)
        }}
      >
        <Icon name="pencil" size={12} />
      </button>
    </li>
  )
})

export function ShelfDragGhostOverlay({
  ghost,
  ghostRef
}: {
  ghost: ShelfDragGhost
  ghostRef: React.RefObject<HTMLDivElement | null>
}): React.JSX.Element {
  useLayoutEffect(() => {
    const el = ghostRef.current
    if (!el) return
    el.style.transform = `translate3d(${ghost.initialX}px, ${ghost.initialY}px, 0)`
  }, [ghost.book.id, ghost.initialX, ghost.initialY, ghostRef])

  const percent = Math.round(ghost.book.percent * 100)
  const finished = ghost.book.percent >= 0.995
  const started = ghost.book.percent > 0
  const shownPercent = Math.max(1, percent)

  return createPortal(
    <div
      ref={ghostRef}
      className={`library-drag-ghost${ghost.landing ? ' is-landing' : ''}`}
      style={{ width: ghost.width, height: ghost.height }}
      aria-hidden="true"
    >
      <span className="library-drag-ghost__pages" />
      {ghost.coverSrc ? (
        <img className="book-cover is-loaded" src={ghost.coverSrc} alt="" draggable={false} />
      ) : (
        <div className="book-cover book-cover--empty">
          <span className="book-cover__initial">{ghost.book.title.slice(0, 1)}</span>
          <span className="book-cover__lines" />
        </div>
      )}
      <span className="library-drag-ghost__glare" />
      <span className="library-drag-ghost__rim" />
      {started && (
        <span className={`book-card__badge${finished ? ' book-card__badge--done' : ''}`}>
          {finished ? '已读完' : `读至 ${shownPercent}%`}
        </span>
      )}
    </div>,
    document.body
  )
}
