import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Book, BookGroup, ReviewStats } from '@core/types'
import { makeBook } from '../lib/foliate'
import { normalizeMeta } from '@core/epub/metadata'
import { dropCoverUrl } from '../lib/cover-cache'
import { useGridFlip } from '../lib/use-grid-flip'
import { useShelfDrag } from '../lib/use-shelf-drag'
import { BookCard, GroupCard, ShelfDragGhostOverlay } from '../components/library/LibraryCards'
import { useConfirmDialog } from '../components/ConfirmModal'
import BookContextMenu, { GroupContextMenu, GroupPickerMenu } from '../components/BookContextMenu'
import BookDetailModal from '../components/BookDetailModal'
import BookExportModal from '../components/BookExportModal'
import GroupNameModal from '../components/GroupNameModal'
import SettingsDialog, { type SettingsTab } from '../components/SettingsDialog'
import { Wordmark } from '../components/Brand'
import { Icon } from '../components/Icon'
import { SlidingThumb } from '../components/SlidingThumb'
import type { BookOpenOrigin } from '../components/BookOpening'
import type { ReviewEntryOrigin } from '../components/ReviewTransition'
import { useAppearance } from '../lib/appearance'
import { useCloseGuard } from '../lib/close-guard'
import { isInteractiveInputFocused } from '../lib/dom-utils'
import { prefersReducedMotion } from '../lib/reduced-motion'
import { useSlidingThumb } from '../lib/use-sliding-thumb'
import { getShell } from '../platform'
import '../styles/library.css'

type BookFilter = 'all' | 'reading' | 'unread' | 'done'
type BookSort = 'recent' | 'title' | 'progress' | 'custom'

const BOOK_FILTERS: { id: BookFilter; label: string }[] = [
  { id: 'all', label: '全部' },
  { id: 'reading', label: '在读' },
  { id: 'unread', label: '未读' },
  { id: 'done', label: '已读完' }
]
const BOOK_FILTER_ORDER: readonly BookFilter[] = BOOK_FILTERS.map((item) => item.id)

const BOOK_SORTS: { id: BookSort; label: string }[] = [
  { id: 'recent', label: '最近阅读' },
  { id: 'title', label: '按书名' },
  { id: 'progress', label: '按进度' },
  { id: 'custom', label: '自定义' }
]

const SORT_STORAGE_KEY = 'glide.library.sort'
const FILTER_STORAGE_KEY = 'glide.library.filter'
const GROUP_STORAGE_KEY = 'glide.library.active-group'
const SCROLL_STORAGE_KEY = 'glide.library.scroll-top'
const BACKUP_FIRST_SEEN_KEY = 'glide.backup.first-seen'
const BACKUP_REMIND_DISMISSED_KEY = 'glide.backup.remind-dismissed-at'

function readSavedSort(): BookSort {
  try {
    const saved = localStorage.getItem(SORT_STORAGE_KEY)
    if (saved === 'recent' || saved === 'title' || saved === 'progress' || saved === 'custom') {
      return saved
    }
  } catch {
    // 隐私模式或禁用 storage 时回落默认排序
  }
  return 'recent'
}

function readSavedFilter(): BookFilter {
  try {
    const saved = localStorage.getItem(FILTER_STORAGE_KEY)
    if (saved === 'all' || saved === 'reading' || saved === 'unread' || saved === 'done') {
      return saved
    }
  } catch {
    // 忽略
  }
  return 'all'
}

function readSavedGroupId(): string | null {
  try {
    const saved = localStorage.getItem(GROUP_STORAGE_KEY)
    return saved && saved.trim() ? saved.trim() : null
  } catch {
    return null
  }
}

function readSavedScrollTop(): number {
  try {
    const raw = Number(localStorage.getItem(SCROLL_STORAGE_KEY))
    return Number.isFinite(raw) && raw > 0 ? Math.round(raw) : 0
  } catch {
    return 0
  }
}

let lastSortBy: BookSort = readSavedSort()
let lastFilterBy: BookFilter = readSavedFilter()

function sortBooksList(list: Book[], sortBy: BookSort): Book[] {
  if (sortBy === 'recent') return list
  return [...list].sort((a, b) => {
    if (sortBy === 'custom') {
      const ao = a.sortOrder ?? null
      const bo = b.sortOrder ?? null
      if (ao !== null && bo !== null) return ao - bo
      // 尚未排过序的新导入图书放最前，方便一眼看到
      if (ao === null && bo !== null) return -1
      if (ao !== null && bo === null) return 1
      return 0
    }
    if (sortBy === 'title') {
      return a.title.localeCompare(b.title, 'zh-Hans-CN', { sensitivity: 'base' })
    }
    return (b.percent ?? 0) - (a.percent ?? 0)
  })
}

interface LibraryProps {
  onOpen: (book: Book, origin: BookOpenOrigin) => void
  /** 打开复习页（全屏路由）；入口只在桌面版显示（web 版 review.stats().available === false） */
  onReview: (origin?: ReviewEntryOrigin) => void
  /** 从阅读器返回时跳过页头/书卡的入场动画，方便关书动画量到稳定的卡片位置 */
  returning?: boolean
  /** 合书动画进行中：书库刚由 App 刷新过缓存，延迟次要统计刷新，避免合书途中额外 IPC/重渲染掉帧 */
  deferSync?: boolean
  /** 正在被"拿起来"的那本书：书卡封面先藏起来，由开书过场的替身接手 */
  openingId?: string | null
  /** 正在飞回来落位的那本书：书卡进度角标先藏起来 */
  closingId?: string | null
  /** 纸页样式合书时书本从空中飞回，隐藏原位真卡以免出现重影 */
  hideClosingCard?: boolean
}

interface ImportMessage {
  text: string
  kind: 'ok' | 'info' | 'bad'
}

const SUPPORTED = 'EPUB / PDF / MOBI / AZW3 / FB2 / CBZ / TXT'

type GroupTransitionState =
  | { phase: 'entering-out'; targetGroupId: string }
  | { phase: 'entering-in'; groupId: string }
  | { phase: 'exiting-out'; fromGroupId: string }
  | { phase: 'exiting-in'; exitedGroupId: string; skipStagger: boolean }
  | null

const GROUP_OUT_MS = 135
// group-card-enter 时长 320ms + 最多 10 项 * 20ms = 520ms，必须等全部卡片落位再摘掉过渡类
const GROUP_ENTER_IN_MS = 540
const GROUP_EXIT_IN_MS = 520
const CARD_INTRO_SETTLE_MS = 1350

function sameBook(a: Book, b: Book): boolean {
  return (
    a.id === b.id &&
    a.title === b.title &&
    a.author === b.author &&
    a.language === b.language &&
    a.format === b.format &&
    a.fileHash === b.fileHash &&
    a.fileSize === b.fileSize &&
    a.addedAt === b.addedAt &&
    a.lastOpenedAt === b.lastOpenedAt &&
    a.percent === b.percent &&
    a.hasCover === b.hasCover &&
    a.sortOrder === b.sortOrder &&
    a.groupId === b.groupId
  )
}

function sameBookGroup(a: BookGroup, b: BookGroup): boolean {
  return (
    a.id === b.id &&
    a.name === b.name &&
    a.sortOrder === b.sortOrder &&
    a.createdAt === b.createdAt
  )
}

function reconcileById<T extends { id: string }>(
  prev: T[],
  next: T[],
  isEqual: (a: T, b: T) => boolean
): T[] {
  if (prev.length === 0) return next
  const prevById = new Map(prev.map((item) => [item.id, item]))
  let allSame = prev.length === next.length
  const merged = next.map((item, idx) => {
    const old = prevById.get(item.id)
    if (old && isEqual(old, item)) {
      if (allSame && prev[idx] !== old) allSame = false
      return old
    }
    allSame = false
    return item
  })
  return allSame ? prev : merged
}

/** 从阅读器回来及冷重启时恢复书架滚动位置与所处分组 */
let lastMainScrollTop = readSavedScrollTop()
let lastGroupScrollTop = 0
let lastActiveGroupId: string | null = readSavedGroupId()

/** 缓存最近一次书库与分组列表：从阅读器返回时首帧就能渲染书卡，关书动画无需等异步查库即可量到目标格 */
let lastBooksCache: Book[] = []
let lastGroupsCache: BookGroup[] = []

/**
 * 缓存最近一次复习统计：从阅读器 / 复习页回到书库时，「复习」入口和到期角标首帧就在，
 * 不会先闪一个没有入口的页头再补一个按钮（桌面版 stats 是 IPC，必然晚于一帧）。
 */
let lastReviewStats: ReviewStats | null = null
let lastAppVersion = ''

/**
 * 合书前由 App 用刚查到的书库列表预置缓存。
 *
 * 打开一本书会调 markOpened，排序（COALESCE(last_opened_at, added_at) DESC）随之变化：
 * 从第 2 位打开的书，回库时应排到第 1 位。如果这里还用打开前的旧缓存挂载书库，
 * BookClosing 在 layout effect 里量到的就是旧位置，合书动画会飞回一个已经不属于它的格子。
 * App 在 closeReader 里先 await 到最新列表再调这里，保证"量目标卡那一帧"的顺序与数据库一致。
 */
export function primeBooksCache(list: Book[]): void {
  lastBooksCache = list
}

export function hasBooksCache(): boolean {
  return lastBooksCache.length > 0
}

/**
 * 乐观把刚打开过的书挪到最近阅读队列首位，让合书动画在 0ms 内立刻起播，
 * 不必阻塞等待 books.list() IPC 回执；真实列表在后台静默同步。
 */
export function promoteOpenedBookCache(bookId: string): boolean {
  const index = lastBooksCache.findIndex((b) => b.id === bookId)
  if (index < 0) return false
  const target = { ...lastBooksCache[index], lastOpenedAt: Date.now() }
  lastBooksCache = [target, ...lastBooksCache.slice(0, index), ...lastBooksCache.slice(index + 1)]
  return true
}

function sortGroupsList(
  groups: BookGroup[],
  booksByGroup: Map<string, Book[]>,
  sortBy: BookSort
): BookGroup[] {
  return [...groups].sort((a, b) => {
    const ba = booksByGroup.get(a.id) ?? []
    const bb = booksByGroup.get(b.id) ?? []
    if (sortBy === 'title') {
      return a.name.localeCompare(b.name, 'zh-Hans-CN', { sensitivity: 'base' })
    }
    if (sortBy === 'progress') {
      const pa = ba.length ? ba.reduce((s, x) => s + x.percent, 0) / ba.length : 0
      const pb = bb.length ? bb.reduce((s, x) => s + x.percent, 0) / bb.length : 0
      return pb - pa || a.name.localeCompare(b.name, 'zh-Hans-CN', { sensitivity: 'base' })
    }
    if (sortBy === 'custom') {
      const ao = a.sortOrder ?? null
      const bo = b.sortOrder ?? null
      if (ao !== null && bo !== null) return ao - bo
      if (ao === null && bo !== null) return -1
      if (ao !== null && bo === null) return 1
      return a.createdAt - b.createdAt
    }
    const ta = ba.reduce((m, x) => Math.max(m, x.lastOpenedAt ?? x.addedAt), a.createdAt)
    const tb = bb.reduce((m, x) => Math.max(m, x.lastOpenedAt ?? x.addedAt), b.createdAt)
    return tb - ta || b.createdAt - a.createdAt
  })
}

export default function Library({
  onOpen,
  onReview,
  returning = false,
  deferSync = false,
  openingId = null,
  closingId = null,
  hideClosingCard = false
}: LibraryProps): React.JSX.Element {
  const [books, setBooks] = useState<Book[]>(() => lastBooksCache)
  const [groups, setGroups] = useState<BookGroup[]>(() => lastGroupsCache)
  const [groupsSynced, setGroupsSynced] = useState(() => lastGroupsCache.length > 0)
  const [activeGroupId, setActiveGroupId] = useState<string | null>(() => lastActiveGroupId)
  const [groupTransition, setGroupTransition] = useState<GroupTransitionState>(null)
  const groupTransitionTimerRef = useRef<number | null>(null)
  const [dragging, setDragging] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<ImportMessage | null>(null)
  const [version, setVersion] = useState(lastAppVersion)
  const [showSettings, setShowSettings] = useState(false)
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('appearance')
  const [backupOverdueDays, setBackupOverdueDays] = useState<number | null>(null)
  const [ctxMenu, setCtxMenu] = useState<{ book: Book; x: number; y: number } | null>(null)
  const [groupCtxMenu, setGroupCtxMenu] = useState<{
    group: BookGroup
    bookCount: number
    x: number
    y: number
  } | null>(null)
  const [groupPickerMenu, setGroupPickerMenu] = useState<{ x: number; y: number } | null>(null)
  const [groupModal, setGroupModal] = useState<
    | { mode: 'create'; bookIds: string[] }
    | { mode: 'rename'; group: BookGroup }
    | null
  >(null)
  const [detailBook, setDetailBook] = useState<Book | null>(null)
  const [exportModal, setExportModal] = useState<{
    initialBookId: string
    mode: 'single' | 'batch'
  } | null>(null)
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [selectMode, setSelectMode] = useState(false)
  const [query, setQuery] = useState('')
  const [filterBy, setFilterBy] = useState<BookFilter>(() => lastFilterBy)
  const [sortBy, setSortBy] = useState<BookSort>(() => lastSortBy)
  useCloseGuard(busy, '正在导入电子书')
  const [cardIntroDone, setCardIntroDone] = useState(() => returning)
  const handleFilterChange = useCallback((next: BookFilter) => {
    setCardIntroDone(true)
    setFilterBy(next)
  }, [])
  const filterThumb = useSlidingThumb({
    value: filterBy,
    order: BOOK_FILTER_ORDER,
    onChange: handleFilterChange
  })
  const [reviewStats, setReviewStats] = useState<ReviewStats | null>(lastReviewStats)
  const { confirm, dialog: confirmDialog } = useConfirmDialog()
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const searchInputRef = useRef<HTMLInputElement | null>(null)
  const reviewBtnRef = useRef<HTMLButtonElement | null>(null)
  const gridRef = useRef<HTMLUListElement | null>(null)
  const isScrollingRef = useRef(false)
  const scrollIdleTimerRef = useRef<number | null>(null)
  useEffect(() => {
    return () => {
      if (scrollIdleTimerRef.current !== null) {
        window.clearTimeout(scrollIdleTimerRef.current)
      }
      if (groupTransitionTimerRef.current !== null) {
        window.clearTimeout(groupTransitionTimerRef.current)
      }
    }
  }, [])
  const dragDepthRef = useRef(0)
  /** 从阅读器返回后，本次挂载不再播放入场动画（否则关书一结束书卡又弹一次） */
  const returnedRef = useRef(returning)
  if (returning) returnedRef.current = true

  useEffect(() => {
    if (returning) setCardIntroDone(true)
  }, [returning])

  useEffect(() => {
    if (cardIntroDone || (books.length === 0 && groups.length === 0)) return
    const timer = window.setTimeout(() => setCardIntroDone(true), CARD_INTRO_SETTLE_MS)
    return () => window.clearTimeout(timer)
  }, [cardIntroDone, books.length, groups.length])

  const groupPhaseRef = useRef<NonNullable<GroupTransitionState>['phase'] | null>(null)
  groupPhaseRef.current = groupTransition?.phase ?? null

  const clearGroupTransitionTimer = useCallback(() => {
    if (groupTransitionTimerRef.current !== null) {
      window.clearTimeout(groupTransitionTimerRef.current)
      groupTransitionTimerRef.current = null
    }
  }, [])

  useEffect(() => {
    if ((openingId || closingId) && groupTransition) {
      clearGroupTransitionTimer()
      setGroupTransition(null)
    }
  }, [openingId, closingId, groupTransition, clearGroupTransitionTimer])

  const enterGroup = useCallback(
    (groupId: string) => {
      if (openingId || closingId) return
      if (groupPhaseRef.current === 'entering-out' || groupPhaseRef.current === 'exiting-out') return
      setCardIntroDone(true)
      clearGroupTransitionTimer()
      if (prefersReducedMotion()) {
        lastGroupScrollTop = 0
        lastActiveGroupId = groupId
        setSelectedIds([])
        setSelectMode(false)
        setActiveGroupId(groupId)
        setGroupTransition(null)
        return
      }
      setGroupTransition({ phase: 'entering-out', targetGroupId: groupId })
      groupTransitionTimerRef.current = window.setTimeout(() => {
        lastGroupScrollTop = 0
        lastActiveGroupId = groupId
        setSelectedIds([])
        setSelectMode(false)
        setActiveGroupId(groupId)
        setGroupTransition({ phase: 'entering-in', groupId })
        groupTransitionTimerRef.current = window.setTimeout(() => {
          groupTransitionTimerRef.current = null
          setGroupTransition(null)
        }, GROUP_ENTER_IN_MS)
      }, GROUP_OUT_MS)
    },
    [openingId, closingId, clearGroupTransitionTimer]
  )

  const exitGroup = useCallback(() => {
    if (activeGroupId === null || openingId || closingId) return
    if (groupPhaseRef.current === 'entering-out' || groupPhaseRef.current === 'exiting-out') return
    const fromGroupId = activeGroupId
    setCardIntroDone(true)
    clearGroupTransitionTimer()
    if (prefersReducedMotion()) {
      lastActiveGroupId = null
      setSelectedIds([])
      setSelectMode(false)
      setActiveGroupId(null)
      setGroupTransition(null)
      return
    }
    setGroupTransition({ phase: 'exiting-out', fromGroupId })
    groupTransitionTimerRef.current = window.setTimeout(() => {
      lastActiveGroupId = null
      setSelectedIds([])
      setSelectMode(false)
      setActiveGroupId(null)
      setGroupTransition({
        phase: 'exiting-in',
        exitedGroupId: fromGroupId,
        skipStagger: lastMainScrollTop > 40
      })
      groupTransitionTimerRef.current = window.setTimeout(() => {
        groupTransitionTimerRef.current = null
        setGroupTransition(null)
      }, GROUP_EXIT_IN_MS)
    }, GROUP_OUT_MS)
  }, [activeGroupId, openingId, closingId, clearGroupTransitionTimer])

  const openGroup = useCallback((group: BookGroup) => enterGroup(group.id), [enterGroup])

  useEffect(() => {
    if (groupsSynced && activeGroupId && !groups.some((g) => g.id === activeGroupId)) {
      lastActiveGroupId = null
      setActiveGroupId(null)
    }
  }, [groupsSynced, activeGroupId, groups])

  const lastRestoredGroupRef = useRef<string | null | undefined>(undefined)
  // 回到书库或切换分组时的首帧恢复滚动；若刚刚打开并合上的书被顶到队首而滑出视口，先将其拉回可见区，
  // 否则 BookClosing 在 layout effect 里量不到合书目标卡片，用户也会停在离开前的旧行号。
  useLayoutEffect(() => {
    const grid = gridRef.current
    if (!grid) return
    if (lastRestoredGroupRef.current !== activeGroupId) {
      lastRestoredGroupRef.current = activeGroupId
      grid.scrollTop = activeGroupId ? lastGroupScrollTop : lastMainScrollTop
    }
    if (!closingId) return
    const escaped = typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(closingId) : closingId
    const card = grid.querySelector<HTMLElement>(`.book-card[data-book-id="${escaped}"]`)
    if (!card) return
    const gridRect = grid.getBoundingClientRect()
    const cardRect = card.getBoundingClientRect()
    if (cardRect.top < gridRect.top + 4 || cardRect.bottom > gridRect.bottom - 4) {
      const nextTop = Math.max(0, grid.scrollTop + (cardRect.top - gridRect.top) - 16)
      grid.scrollTop = nextTop
      if (activeGroupId) lastGroupScrollTop = nextTop
      else lastMainScrollTop = nextTop
    }
  }, [activeGroupId, closingId])

  useEffect(() => {
    lastSortBy = sortBy
    try {
      localStorage.setItem(SORT_STORAGE_KEY, sortBy)
    } catch {
      // 忽略写入失败
    }
  }, [sortBy])

  useEffect(() => {
    lastFilterBy = filterBy
    try {
      localStorage.setItem(FILTER_STORAGE_KEY, filterBy)
    } catch {
      // 忽略写入失败
    }
  }, [filterBy])

  useEffect(() => {
    try {
      if (activeGroupId) localStorage.setItem(GROUP_STORAGE_KEY, activeGroupId)
      else localStorage.removeItem(GROUP_STORAGE_KEY)
    } catch {
      // 忽略写入失败
    }
  }, [activeGroupId])

  // 响应全局 Ctrl+, 快捷开关设置弹窗
  useEffect(() => {
    const onToggle = (): void => {
      setSettingsTab('appearance')
      setShowSettings((open) => !open)
    }
    window.addEventListener('glide:toggle-settings', onToggle)
    return () => window.removeEventListener('glide:toggle-settings', onToggle)
  }, [])

  // 超期未备份柔和提醒（仅桌面版；首次使用先记录首见日期，避免首日打扰）
  useEffect(() => {
    if (deferSync || getShell() !== 'electron') return
    let cancelled = false
    void window.api.backup
      .getAutoConfig()
      .then((cfg) => {
        if (cancelled) return
        if (!cfg.remindDays || cfg.remindDays <= 0) {
          setBackupOverdueDays(null)
          return
        }
        const now = Date.now()
        const dayMs = 24 * 60 * 60 * 1000
        try {
          const dismissedAt = Number(localStorage.getItem(BACKUP_REMIND_DISMISSED_KEY) || '0')
          if (dismissedAt > 0 && now - dismissedAt < 3 * dayMs) {
            setBackupOverdueDays(null)
            return
          }
          let baseline = cfg.lastBackupAt
          if (!baseline) {
            const firstSeen = Number(localStorage.getItem(BACKUP_FIRST_SEEN_KEY) || '0')
            if (!firstSeen) {
              localStorage.setItem(BACKUP_FIRST_SEEN_KEY, String(now))
              setBackupOverdueDays(null)
              return
            }
            baseline = firstSeen
          }
          const elapsedDays = Math.floor((now - baseline) / dayMs)
          setBackupOverdueDays(elapsedDays >= cfg.remindDays ? elapsedDays : null)
        } catch {
          setBackupOverdueDays(null)
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [deferSync, showSettings])

  // 非错误的导入反馈在完成后自动淡出，不永久占着书架上方空间
  useEffect(() => {
    if (busy || !message || message.kind === 'bad') return
    const timer = window.setTimeout(() => setMessage(null), 4500)
    return () => window.clearTimeout(timer)
  }, [busy, message])

  // 书库快捷键：Ctrl+F / "/" 聚焦搜索框，Esc 清空筛选、多选或退出当前分组
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented) return
      if (openingId || closingId) return
      if (
        showSettings ||
        confirmDialog ||
        ctxMenu ||
        groupCtxMenu ||
        groupPickerMenu ||
        groupModal ||
        detailBook ||
        exportModal
      ) {
        return
      }
      const inInput = isInteractiveInputFocused(event.target)

      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
        event.preventDefault()
        searchInputRef.current?.focus()
        searchInputRef.current?.select()
        return
      }
      if (!inInput && event.key === '/' && !event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault()
        searchInputRef.current?.focus()
        searchInputRef.current?.select()
        return
      }
      if (event.key === 'Escape') {
        if (query) {
          event.preventDefault()
          setQuery('')
        } else if (filterBy !== 'all') {
          event.preventDefault()
          setFilterBy('all')
        } else if (selectMode || selectedIds.length > 0) {
          event.preventDefault()
          setSelectMode(false)
          setSelectedIds([])
        } else if (activeGroupId !== null) {
          event.preventDefault()
          exitGroup()
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [
    openingId,
    closingId,
    showSettings,
    confirmDialog,
    ctxMenu,
    groupCtxMenu,
    groupPickerMenu,
    groupModal,
    detailBook,
    exportModal,
    query,
    filterBy,
    selectMode,
    selectedIds.length,
    activeGroupId,
    exitGroup
  ])

  const openBookFromCard = useCallback(
    (targetBook: Book) => {
      const card = gridRef.current?.querySelector<HTMLElement>(
        `.book-card[data-book-id="${CSS?.escape ? CSS.escape(targetBook.id) : targetBook.id}"]`
      )
      const cover = card?.querySelector<HTMLElement>('.book-cover')
      const rect = cover?.getBoundingClientRect()
      const coverSrc = cover instanceof HTMLImageElement ? cover.currentSrc : null
      if (!rect || rect.width < 4) {
        onOpen(targetBook, {
          left: window.innerWidth / 2 - 85,
          top: window.innerHeight / 2 - 128,
          width: 170,
          height: 255,
          coverSrc
        })
        return
      }
      onOpen(targetBook, {
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height,
        coverSrc
      })
    },
    [onOpen]
  )

  const toggleSelectBook = useCallback((targetBook: Book) => {
    setSelectedIds((prev) =>
      prev.includes(targetBook.id)
        ? prev.filter((id) => id !== targetBook.id)
        : [...prev, targetBook.id]
    )
  }, [])

  // 书卡已 memo 化：这两个回调必须保持同一引用，否则每次渲染都会击穿缓存
  const showDetail = useCallback((targetBook: Book) => setDetailBook(targetBook), [])
  const showContextMenu = useCallback((targetBook: Book, x: number, y: number) => {
    setCtxMenu({ book: targetBook, x, y })
  }, [])
  const showGroupContextMenu = useCallback(
    (group: BookGroup, bookCount: number, x: number, y: number) => {
      setGroupCtxMenu({ group, bookCount, x, y })
    },
    []
  )

  const refresh = useCallback(async () => {
    const [list, groupList] = await Promise.all([
      window.api.books.list(),
      window.api.books.groups()
    ])
    lastBooksCache = list
    lastGroupsCache = groupList
    setBooks((prev) => reconcileById(prev, list, sameBook))
    setGroups((prev) => reconcileById(prev, groupList, sameBookGroup))
    setGroupsSynced(true)
    const idSet = new Set(list.map((b) => b.id))
    setSelectedIds((prev) => prev.filter((id) => idSet.has(id)))
  }, [])

  const initialMountSyncedRef = useRef(false)
  const mountedWithDeferRef = useRef(deferSync)
  useEffect(() => {
    if (deferSync) return
    if (!initialMountSyncedRef.current) {
      initialMountSyncedRef.current = true
      if (!mountedWithDeferRef.current) {
        refresh().catch((e: unknown) =>
          setMessage({ text: `读取书库失败：${String(e)}`, kind: 'bad' })
        )
      } else {
        // 合书时首帧靠乐观缓存立即挂出书卡，合书动画落位后再静默与数据库对齐进度/排序
        refresh().catch(() => {})
      }
    }
    if (!lastAppVersion) {
      window.api.app
        .getVersion()
        .then((v) => {
          lastAppVersion = v
          setVersion(v)
        })
        .catch(() => setVersion(''))
    }
  }, [deferSync, refresh])

  useEffect(() => {
    return window.api.books.onSeeded?.(() => {
      void refresh().catch(() => {})
    })
  }, [refresh])

  /**
   * 探测复习是否可用：浏览器 返回 available:false，入口要整块不渲染，
   * 不给用户一个点了没反应的按钮（SPEC §2.4）。结果缓存到模块级，回书库首帧就有入口。
   */
  useEffect(() => {
    if (deferSync) return
    let cancelled = false
    window.api.review
      .stats()
      .then((next) => {
        if (cancelled) return
        lastReviewStats = next
        setReviewStats(next)
      })
      .catch(() => {
        // 主进程复习服务没注册 / 浏览器版：当作不可用，不显示入口
        if (!cancelled) setReviewStats(null)
      })
    return () => {
      cancelled = true
    }
  }, [deferSync])

  /**
   * 导入流程：主进程只管存字节，元数据由渲染层用 foliate-js 解析后回填。
   * 这样不必在主进程里重写一个 OPF 解析器，也不会和阅读时的解析结果不一致。
   */
  const importFiles = useCallback(
    async (files: File[]) => {
      if (!files.length) return
      setBusy(true)
      setMessage({ text: files.length > 1 ? `准备导入 ${files.length} 个文件…` : '正在导入…', kind: 'info' })
      let imported = 0
      let duplicates = 0
      const importedBookIds: string[] = []
      const failures: string[] = []

      for (let index = 0; index < files.length; index += 1) {
        const file = files[index]
        if (files.length > 1) {
          setMessage({
            text: `正在导入 ${index + 1}/${files.length}：${file.name}`,
            kind: 'info'
          })
        }
        try {
          const bytes = new Uint8Array(await file.arrayBuffer())
          const result = await window.api.books.import(file.name, bytes)
          if (result.duplicate) {
            duplicates += 1
            continue
          }
          imported += 1
          importedBookIds.push(result.bookId)

          try {
            const parsed = await makeBook(file)
            const meta = normalizeMeta(parsed)
            const coverBlob = await parsed.getCover?.()
            const cover = coverBlob
              ? {
                  bytes: new Uint8Array(await coverBlob.arrayBuffer()),
                  mime: coverBlob.type || 'image/jpeg'
                }
              : null
            await window.api.books.saveMeta(result.bookId, meta, cover)
            parsed.destroy?.()
          } catch (e) {
            // 解析失败不阻断导入：书还在，只是先显示文件名占位
            console.warn('元数据解析失败', file.name, e)
          }
        } catch (e) {
          failures.push(`${file.name}（${e instanceof Error ? e.message : String(e)}）`)
        }
      }

      if (importedBookIds.length > 0 && activeGroupId) {
        try {
          await window.api.books.setGroup(importedBookIds, activeGroupId)
        } catch (e) {
          console.warn('导入后放入分组失败', e)
        }
      }

      await refresh()
      setBusy(false)

      const parts: string[] = []
      if (imported) parts.push(`导入 ${imported} 本`)
      if (duplicates) parts.push(`跳过重复 ${duplicates} 本`)
      if (failures.length) parts.push(`失败：${failures.join('、')}`)
      setMessage({
        text: parts.join(' · ') || '没有可导入的文件',
        kind: failures.length ? 'bad' : imported ? 'ok' : 'info'
      })
    },
    [activeGroupId, refresh]
  )

  /**
   * 导入入口：点隐藏的 <input type="file">，由系统弹文件选择器。
   * 用户也可以直接把文件拖到窗口上（见 onDrop），两条路最后都走同一条导入流水线。
   */
  const pickBooks = useCallback(() => {
    fileInputRef.current?.click()
  }, [])

  const onDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault()
      dragDepthRef.current = 0
      setDragging(false)
      const files = Array.from(e.dataTransfer.files)
      void importFiles(files)
    },
    [importFiles]
  )

  const removeBook = useCallback(
    async (book: Book) => {
      const ok = await confirm({
        title: '移除图书',
        message: `确定从书库删除《${book.title}》吗？`,
        detail: '阅读记录与笔记将从书库移除，原书文件将移至系统回收站。',
        confirmLabel: '确认删除',
        cancelLabel: '保留',
        tone: 'danger'
      })
      if (!ok) return
      await window.api.books.remove(book.id)
      dropCoverUrl(book.id)
      await refresh()
      setMessage({ text: `已移除《${book.title}》`, kind: 'info' })
    },
    [confirm, refresh]
  )

  const groupById = useMemo(() => new Map(groups.map((g) => [g.id, g])), [groups])
  const booksByGroup = useMemo(() => {
    const map = new Map<string, Book[]>()
    for (const book of books) {
      if (!book.groupId) continue
      const bucket = map.get(book.groupId)
      if (bucket) bucket.push(book)
      else map.set(book.groupId, [book])
    }
    return map
  }, [books])

  const activeGroup = activeGroupId ? groupById.get(activeGroupId) ?? null : null

  const handleMoveToGroup = useCallback(
    async (bookIds: string[], groupId: string | null) => {
      if (!bookIds.length) return
      await window.api.books.setGroup(bookIds, groupId)
      await refresh()
      setSelectedIds([])
      setSelectMode(false)
      if (groupId === null) {
        setMessage({ text: `已将 ${bookIds.length} 本书移出分组`, kind: 'info' })
      } else {
        const name = groupById.get(groupId)?.name ?? '分组'
        setMessage({ text: `已将 ${bookIds.length} 本书移入「${name}」`, kind: 'ok' })
      }
    },
    [groupById, refresh]
  )

  const handleDeleteGroup = useCallback(
    async (group: BookGroup) => {
      const count = (booksByGroup.get(group.id) ?? []).length
      const ok = await confirm({
        title: '解散分组',
        message: `确定解散分组「${group.name}」吗？`,
        detail:
          count > 0
            ? `分组内的 ${count} 本书都会保留并回到主书架，不会被删除。`
            : '将删除这个空分组，操作无法撤销。',
        confirmLabel: '确认解散',
        cancelLabel: '保留',
        tone: 'danger'
      })
      if (!ok) return
      await window.api.books.deleteGroup(group.id)
      setCardIntroDone(true)
      if (activeGroupId === group.id) {
        clearGroupTransitionTimer()
        lastActiveGroupId = null
        setActiveGroupId(null)
        if (!prefersReducedMotion()) {
          setGroupTransition({
            phase: 'exiting-in',
            exitedGroupId: '',
            skipStagger: lastMainScrollTop > 40
          })
          groupTransitionTimerRef.current = window.setTimeout(() => {
            groupTransitionTimerRef.current = null
            setGroupTransition(null)
          }, GROUP_EXIT_IN_MS)
        } else {
          setGroupTransition(null)
        }
      }
      await refresh()
      setMessage({ text: `已解散分组「${group.name}」`, kind: 'info' })
    },
    [activeGroupId, booksByGroup, clearGroupTransitionTimer, confirm, refresh]
  )

  const normalizedQuery = query.trim().toLowerCase()
  const isFilteringOrSearching = Boolean(normalizedQuery || filterBy !== 'all')

  const sortedGroups = useMemo(() => {
    if (activeGroupId !== null || isFilteringOrSearching) return []
    return sortGroupsList(groups, booksByGroup, sortBy)
  }, [activeGroupId, isFilteringOrSearching, groups, booksByGroup, sortBy])

  const visibleBooks = useMemo(() => {
    const scoped = activeGroupId
      ? books.filter((book) => book.groupId === activeGroupId)
      : isFilteringOrSearching
        ? books
        : books.filter((book) => !book.groupId)
    const filtered = scoped.filter((book) => {
      if (filterBy === 'reading' && !(book.percent > 0 && book.percent < 0.995)) return false
      if (filterBy === 'unread' && book.percent > 0) return false
      if (filterBy === 'done' && book.percent < 0.995) return false
      if (normalizedQuery) {
        const gName = book.groupId ? groupById.get(book.groupId)?.name ?? '' : ''
        return `${book.title} ${book.author ?? ''} ${gName}`
          .toLowerCase()
          .includes(normalizedQuery)
      }
      return true
    })
    return sortBooksList(filtered, sortBy)
  }, [books, activeGroupId, isFilteringOrSearching, filterBy, sortBy, normalizedQuery, groupById])

  const handleReorderCommit = useCallback(
    (orderedVisibleIds: string[]) => {
      const sortedAll = sortBooksList(books, sortBy)
      const visibleSet = new Set(orderedVisibleIds)
      let cursor = 0
      const fullOrderedIds = sortedAll.map((item) =>
        visibleSet.has(item.id) ? orderedVisibleIds[cursor++] : item.id
      )
      const orderIndex = new Map(fullOrderedIds.map((id, idx) => [id, idx]))
      const nextBooks = books.map((item) =>
        orderIndex.has(item.id) ? { ...item, sortOrder: orderIndex.get(item.id)! } : item
      )
      lastBooksCache = nextBooks
      setBooks(nextBooks)
      setSortBy('custom')
      void window.api.books.reorder(fullOrderedIds).catch((e: unknown) => {
        console.warn('保存书架排序失败', e)
      })
    },
    [books, sortBy]
  )

  const shelfDrag = useShelfDrag({
    gridRef,
    books: visibleBooks,
    disabled: Boolean(
      openingId ||
        closingId ||
        showSettings ||
        confirmDialog ||
        dragging ||
        selectMode ||
        groupModal ||
        groupTransition?.phase === 'entering-out' ||
        groupTransition?.phase === 'exiting-out'
    ),
    onReorderCommit: handleReorderCommit
  })

  const displayedBooks = shelfDrag.orderedBooks
  const orderKey = useMemo(
    () => [...sortedGroups.map((g) => g.id), ...displayedBooks.map((b) => b.id)].join('\0'),
    [sortedGroups, displayedBooks]
  )
  useGridFlip(gridRef, orderKey, activeGroupId ?? '__root__')

  const readingCount = books.filter((book) => book.percent > 0 && book.percent < 0.995).length
  const selectedIdSet = useMemo(() => new Set(selectedIds), [selectedIds])
  const selectedHasGrouped = useMemo(
    () => books.some((b) => selectedIdSet.has(b.id) && Boolean(b.groupId)),
    [books, selectedIdSet]
  )
  const activeGroupBooksCount = activeGroupId ? (booksByGroup.get(activeGroupId) ?? []).length : books.length
  const contextTargetBookIds =
    ctxMenu && selectedIdSet.has(ctxMenu.book.id) && selectedIds.length > 0
      ? selectedIds
      : ctxMenu
        ? [ctxMenu.book.id]
        : []
  const contextHasGroupedTarget = useMemo(() => {
    if (!contextTargetBookIds.length) return false
    const set = new Set(contextTargetBookIds)
    return books.some((b) => set.has(b.id) && Boolean(b.groupId))
  }, [books, contextTargetBookIds])
  const nextSort = (): void => {
    const index = BOOK_SORTS.findIndex((item) => item.id === sortBy)
    setCardIntroDone(true)
    setSortBy(BOOK_SORTS[(index + 1) % BOOK_SORTS.length].id)
  }
  const activeSortLabel = BOOK_SORTS.find((item) => item.id === sortBy)?.label ?? '最近阅读'
  const appearance = useAppearance()
  const cardFloat = appearance.libraryCardFloat
  /** 今天到期的卡数（主队列 + 精读）；review 不可用时入口整块不渲染 */
  const reviewAvailable = reviewStats?.available === true
  const reviewDue = reviewStats ? reviewStats.dueMain + reviewStats.dueSentence : 0

  const groupPhase = groupTransition?.phase ?? null
  const toolbarTitleClass =
    groupPhase === 'entering-out' || groupPhase === 'exiting-out'
      ? 'library__toolbar-title is-group-leaving'
      : groupPhase === 'entering-in'
        ? 'library__toolbar-title is-group-entering'
        : groupPhase === 'exiting-in'
          ? 'library__toolbar-title is-group-exiting'
          : 'library__toolbar-title'
  const gridGroupClass =
    groupPhase === 'entering-out'
      ? ' library__grid--group-entering-out'
      : groupPhase === 'entering-in'
        ? ' library__grid--group-entering-in'
        : groupPhase === 'exiting-out'
          ? ' library__grid--group-exiting-out'
          : groupPhase === 'exiting-in'
            ? ` library__grid--group-exiting-in${groupTransition?.phase === 'exiting-in' && groupTransition.skipStagger ? ' library__grid--no-stagger' : ''}`
            : ''
  const emptyGroupClass =
    groupPhase === 'entering-out'
      ? ' library__empty--group-entering-out'
      : groupPhase === 'entering-in'
        ? ' library__empty--group-entering-in'
        : groupPhase === 'exiting-out'
          ? ' library__empty--group-exiting-out'
          : groupPhase === 'exiting-in'
            ? ' library__empty--group-exiting-in'
            : ''

  return (
    <div
      className={`library${!cardFloat ? ' library--no-float' : ''}${dragging ? ' library--dragging' : ''}${returning || returnedRef.current ? ' library--returning' : ''}${cardIntroDone ? ' library--no-card-intro' : ''}`}
      onDragOver={(e) => {
        if (!e.dataTransfer?.types?.includes('Files')) return
        e.preventDefault()
        setDragging(true)
      }}
      onDragEnter={(e) => {
        if (!e.dataTransfer?.types?.includes('Files')) return
        e.preventDefault()
        dragDepthRef.current += 1
        setDragging(true)
      }}
      onDragLeave={(e) => {
        const target = e.relatedTarget as Node | null
        if (target && e.currentTarget.contains(target)) return
        dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
        if (dragDepthRef.current === 0) setDragging(false)
      }}
      onDrop={onDrop}
    >
      <header className="library__hero">
        <div className="library__masthead">
          <h1 className="library__title">
            <Wordmark size="md" />
          </h1>
          <p className="library__meta" aria-label="书库统计">
            <span>
              藏书 <b>{books.length}</b> 本
            </span>
            <span className="library__meta-sep" aria-hidden="true">·</span>
            <span>
              在读 <b>{readingCount}</b> 本
            </span>
          </p>
        </div>

        <div className="library__header-actions">
          <button
            className="btn btn--ghost"
            title="设置（Ctrl + ,）"
            onClick={() => {
              setSettingsTab('appearance')
              setShowSettings(true)
            }}
          >
            <Icon name="settings" size={15} />
            设置
          </button>
          {reviewAvailable && (
            <button
              ref={reviewBtnRef}
              className="btn library__review-btn"
              data-review-entry="true"
              onClick={() => {
                const rect = reviewBtnRef.current?.getBoundingClientRect()
                onReview(
                  rect && rect.width > 0 && rect.height > 0
                    ? {
                        x: rect.left + rect.width / 2,
                        y: rect.top + rect.height / 2,
                        width: rect.width,
                        height: rect.height
                      }
                    : undefined
                )
              }}
              title={
                reviewDue > 0
                  ? `今天有 ${reviewDue} 张卡片到期`
                  : '打开复习（今天没有到期卡片）'
              }
            >
              <Icon name="sparkles" size={15} className="library__review-icon" />
              复习
              {reviewDue > 0 && (
                <span className="badge" aria-label={`今天到期 ${reviewDue} 张`}>
                  {reviewDue > 99 ? '99+' : reviewDue}
                </span>
              )}
            </button>
          )}
          <button
            className="btn btn--primary library__import"
            disabled={busy}
            onClick={() => void pickBooks()}
          >
            {busy ? <span className="spinner" /> : <Icon name="upload" size={15} />}
            {busy ? '导入中…' : '导入图书'}
          </button>
        </div>

        <input
          ref={fileInputRef}
          type="file"
          accept=".epub,.pdf,.mobi,.azw3,.fb2,.cbz,.txt"
          multiple
          hidden
          onChange={(e) => {
            const files = Array.from(e.target.files ?? [])
            e.target.value = ''
            void importFiles(files)
          }}
        />
      </header>

      <div className="library__toolbar">
        <div className={toolbarTitleClass}>
          {activeGroup ? (
            <nav className="library__breadcrumb" aria-label="书架分组导航">
              <button
                type="button"
                className="library__back-btn"
                onClick={exitGroup}
                title="返回全部书架 (Esc)"
              >
                <Icon name="arrow-left" size={14} />
                <span>全部书架</span>
              </button>
              <span className="library__breadcrumb-sep" aria-hidden="true">/</span>
              <span className="library__section-title library__section-title--group">
                {activeGroup.name}
              </span>
            </nav>
          ) : (
            <span className="library__section-title">我的书架</span>
          )}
          <span className={`library__count${shelfDrag.draggingId ? ' is-reordering' : ''}`}>
            {shelfDrag.draggingId
              ? '拖拽调整顺序 · 松开落位 · Esc 取消'
              : activeGroup
                ? isFilteringOrSearching
                  ? `${visibleBooks.length} / ${activeGroupBooksCount} 本`
                  : `${activeGroupBooksCount} 本`
                : isFilteringOrSearching
                  ? `${visibleBooks.length} / ${books.length} 本`
                  : groups.length > 0
                    ? `${groups.length} 个分组 · 共 ${books.length} 本`
                    : `共 ${books.length} 本`}
          </span>
          {activeGroup && (
            <div className="library__group-actions">
              <button
                type="button"
                className="library__group-action-btn"
                onClick={() => setGroupModal({ mode: 'rename', group: activeGroup })}
                title="重命名分组"
              >
                <Icon name="pencil" size={12} />
                <span>重命名</span>
              </button>
              <button
                type="button"
                className="library__group-action-btn library__group-action-btn--danger"
                onClick={() => void handleDeleteGroup(activeGroup)}
                title="解散分组（书会回到主书架）"
              >
                <Icon name="trash" size={12} />
                <span>解散</span>
              </button>
            </div>
          )}
        </div>

        {(books.length > 0 || groups.length > 0) && (
          <div className="library__toolbar-controls">
            <div
              ref={filterThumb.trackRef}
              className={`library__filters${filterThumb.scrubbing ? ' is-scrubbing' : ''}`}
              role="group"
              aria-label="图书状态筛选"
              {...filterThumb.trackProps}
            >
              <SlidingThumb thumbProps={filterThumb.thumbProps} />
              {BOOK_FILTERS.map((item) => (
                <button
                  key={item.id}
                  ref={filterThumb.setItemRef(item.id)}
                  type="button"
                  className={`library__pill${filterBy === item.id ? ' is-active' : ''}`}
                  aria-pressed={filterBy === item.id}
                  onClick={() => {
                    if (filterThumb.shouldSuppressClick()) return
                    handleFilterChange(item.id)
                  }}
                >
                  <span className="sliding-item__inner">{item.label}</span>
                </button>
              ))}
            </div>
            <button
              type="button"
              className={`library__sort-btn${sortBy !== 'recent' ? ' is-active' : ''}`}
              onClick={nextSort}
              title="切换排序方式"
              aria-label={`排序方式：${activeSortLabel}，点击切换`}
            >
              <span>{activeSortLabel}</span>
              <span aria-hidden="true">↻</span>
            </button>
            {!activeGroup && (
              <button
                type="button"
                className="library__sort-btn"
                onClick={() => setGroupModal({ mode: 'create', bookIds: selectedIds })}
                title="新建书架分组"
              >
                <Icon name="plus" size={13} />
                <span>新建分组</span>
              </button>
            )}
            <button
              type="button"
              className={`library__sort-btn${selectMode || selectedIds.length > 0 ? ' is-active' : ''}`}
              aria-pressed={selectMode}
              onClick={() => {
                if (selectMode || selectedIds.length > 0) {
                  setSelectMode(false)
                  setSelectedIds([])
                } else {
                  setSelectMode(true)
                }
              }}
              title="批量选择图书并整理分组"
            >
              <Icon name="layers" size={13} />
              <span>{selectMode || selectedIds.length > 0 ? '退出多选' : '多选'}</span>
            </button>
            <div className="library__search">
              <Icon name="search" size={14} className="library__search-icon" />
              <input
                ref={searchInputRef}
                value={query}
                onChange={(e) => {
                  setCardIntroDone(true)
                  setQuery(e.target.value)
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Escape' && query) {
                    e.stopPropagation()
                    setQuery('')
                  }
                }}
                placeholder="搜索书名或作者 (/)"
                aria-label="搜索书名或作者"
                spellCheck={false}
              />
              {query && (
                <button className="library__search-clear" onClick={() => setQuery('')} aria-label="清空搜索">
                  <Icon name="close" size={12} />
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {(selectMode || selectedIds.length > 0) && (
        <div className="library__select-bar" role="region" aria-label="批量分组操作栏">
          <span className="library__select-info">
            {selectedIds.length > 0
              ? `已选 ${selectedIds.length} 本书`
              : '点击图书封面即可多选，然后一键整理进分组'}
          </span>
          <div className="library__select-actions">
            {visibleBooks.length > 0 && (
              <button
                type="button"
                className="library__select-link"
                onClick={() =>
                  setSelectedIds(
                    selectedIds.length === visibleBooks.length ? [] : visibleBooks.map((b) => b.id)
                  )
                }
              >
                {selectedIds.length === visibleBooks.length ? '取消全选' : `全选当前 (${visibleBooks.length})`}
              </button>
            )}
            <button
              type="button"
              className="btn library__select-btn"
              disabled={selectedIds.length === 0}
              onClick={(event) => {
                const rect = event.currentTarget.getBoundingClientRect()
                setGroupPickerMenu({ x: rect.left, y: rect.bottom + 6 })
              }}
            >
              <Icon name="layers" size={13} />
              移入分组…
            </button>
            {selectedHasGrouped && (
              <button
                type="button"
                className="btn library__select-btn"
                onClick={() => void handleMoveToGroup(selectedIds, null)}
              >
                <Icon name="arrow-left" size={13} />
                移出分组
              </button>
            )}
            <button
              type="button"
              className="library__select-link"
              onClick={() => {
                setSelectMode(false)
                setSelectedIds([])
              }}
            >
              完成
            </button>
          </div>
        </div>
      )}

      {backupOverdueDays !== null && !message && (
        <div className="library__message library__message--info" role="status">
          <Icon name="clock" size={14} />
          <span className="library__message-text">
            已超过 {backupOverdueDays} 天未备份书库与笔记，建议定期导出本地快照以防数据意外丢失。
          </span>
          <button
            type="button"
            className="btn btn--ghost btn--small"
            onClick={() => {
              setSettingsTab('backup')
              setShowSettings(true)
            }}
          >
            立即备份
          </button>
          <button
            type="button"
            className="library__message-close"
            onClick={() => {
              setBackupOverdueDays(null)
              try {
                localStorage.setItem(BACKUP_REMIND_DISMISSED_KEY, String(Date.now()))
              } catch {
                // 忽略
              }
            }}
            aria-label="稍后提醒"
            title="3 天内不再提醒"
          >
            <Icon name="close" size={11} />
          </button>
        </div>
      )}

      {message && (
        <div className={`library__message library__message--${message.kind}`} role="status">
          <Icon
            name={message.kind === 'bad' ? 'alert' : message.kind === 'ok' ? 'check' : 'info'}
            size={14}
          />
          <span className="library__message-text">{message.text}</span>
          <button
            type="button"
            className="library__message-close"
            onClick={() => setMessage(null)}
            aria-label="关闭提示"
          >
            <Icon name="close" size={11} />
          </button>
        </div>
      )}

      {books.length === 0 && groups.length === 0 ? (
        <div className="library__empty">
          <div className="library__empty-art" aria-hidden="true">
            <span className="library__empty-sun" />
            <span className="library__empty-orbit" />
            <span className="library__empty-book library__empty-book--1" />
            <span className="library__empty-book library__empty-book--2" />
            <span className="library__empty-book library__empty-book--3" />
            <span className="library__empty-ground" />
          </div>
          <p className="library__empty-title">书架还空着</p>
          <p className="library__empty-copy">
            把 EPUB 拖进这个窗口，或点右上角「导入图书」。
            <br />
            书只留在这台电脑上，划词解释才会上网。
          </p>
          <button
            className="btn btn--primary library__empty-action"
            onClick={() => void pickBooks()}
          >
            <Icon name="plus" size={15} />
            导入第一本书
          </button>
          <p className="library__empty-hint">支持 {SUPPORTED}（仅限无 DRM 文件）</p>
        </div>
      ) : isFilteringOrSearching && visibleBooks.length === 0 ? (
        <div className={`library__empty library__empty--search${emptyGroupClass}`}>
          <p className="library__empty-title">
            {normalizedQuery ? `没有找到「${query.trim()}」` : '当前筛选下没有图书'}
          </p>
          <p className="library__empty-copy">
            {normalizedQuery ? '换个书名或作者名试试，或切换筛选条件。' : '切换筛选标签，或点击显示全部图书。'}
          </p>
          <button
            className="btn"
            onClick={() => {
              setQuery('')
              setFilterBy('all')
            }}
          >
            {normalizedQuery ? '清空搜索与筛选' : '显示全部'}
          </button>
        </div>
      ) : activeGroup && visibleBooks.length === 0 ? (
        <div className={`library__empty library__empty--search${emptyGroupClass}`}>
          <p className="library__empty-title">「{activeGroup.name}」里还没有书</p>
          <p className="library__empty-copy">
            直接把书拖进来导入这个分组，或回到主书架把已有书籍右键「移入分组」。
          </p>
          <div className="library__empty-actions-row">
            <button type="button" className="btn btn--primary" onClick={() => void pickBooks()}>
              <Icon name="plus" size={15} />
              导入图书到本组
            </button>
            <button type="button" className="btn" onClick={exitGroup}>
              <Icon name="arrow-left" size={14} />
              返回全部书架
            </button>
          </div>
        </div>
      ) : (
        <ul
          className={`library__grid${shelfDrag.isActive ? ' library__grid--reordering' : ''}${gridGroupClass}`}
          ref={gridRef}
          onClickCapture={shelfDrag.onGridClickCapture}
          onScroll={(e) => {
            const grid = e.currentTarget
            if (activeGroupId) lastGroupScrollTop = grid.scrollTop
            else lastMainScrollTop = grid.scrollTop
            if (!isScrollingRef.current) {
              isScrollingRef.current = true
              grid.classList.add('is-scrolling')
            }
            if (scrollIdleTimerRef.current !== null) {
              window.clearTimeout(scrollIdleTimerRef.current)
            }
            scrollIdleTimerRef.current = window.setTimeout(() => {
              scrollIdleTimerRef.current = null
              isScrollingRef.current = false
              gridRef.current?.classList.remove('is-scrolling')
              if (!activeGroupId) {
                try {
                  localStorage.setItem(SCROLL_STORAGE_KEY, String(Math.round(lastMainScrollTop)))
                } catch {
                  // 忽略
                }
              }
            }, 110)
          }}
        >
          {sortedGroups.map((group, index) => (
            <GroupCard
              key={group.id}
              group={group}
              books={booksByGroup.get(group.id) ?? []}
              index={index}
              enteringTarget={
                groupTransition?.phase === 'entering-out' &&
                groupTransition.targetGroupId === group.id
              }
              justExited={
                groupTransition?.phase === 'exiting-in' &&
                groupTransition.exitedGroupId === group.id
              }
              onOpen={openGroup}
              onContextMenu={showGroupContextMenu}
            />
          ))}
          {displayedBooks.map((book, index) => (
            <BookCard
              key={book.id}
              book={book}
              index={sortedGroups.length + index}
              groupName={
                activeGroupId === null && isFilteringOrSearching && book.groupId
                  ? groupById.get(book.groupId)?.name ?? null
                  : null
              }
              onOpen={onOpen}
              onRemove={removeBook}
              onShowDetail={showDetail}
              onContextMenu={showContextMenu}
              selected={selectedIdSet.has(book.id)}
              selectMode={selectMode}
              onToggleSelect={toggleSelectBook}
              onPointerDown={shelfDrag.onCardPointerDown}
              opening={book.id === openingId}
              closing={book.id === closingId}
              closingHidden={book.id === closingId && hideClosingCard}
              holding={book.id === shelfDrag.holdingId}
              dragSource={book.id === shelfDrag.draggingId}
              dragDropping={book.id === shelfDrag.droppingId}
              justDropped={book.id === shelfDrag.justDroppedId}
              cardFloat={cardFloat}
              isScrollingRef={isScrollingRef}
            />
          ))}
          <li
            key={activeGroupId ? `add-${activeGroupId}` : 'add-root'}
            className="library__add-card"
            style={{ '--i': sortedGroups.length + displayedBooks.length } as React.CSSProperties}
          >
            <button
              className="library__add-button"
              onClick={() => void pickBooks()}
              disabled={busy}
            >
              <span className="library__add-frame">
                <span className="library__add-plus">
                  <Icon name="plus" size={24} />
                </span>
                <span className="library__add-label">{activeGroup ? '导入到此分组' : '导入图书'}</span>
                <span className="library__add-hint">或直接拖进来</span>
              </span>
              <span className="library__add-meta">EPUB · PDF · MOBI · TXT</span>
            </button>
          </li>
        </ul>
      )}

      <footer className="library__footer">
        <span className="library__footer-note">
          <Icon name="book" size={12} />
          本地存储 · 书籍不上传
        </span>
        <span>
          {books.length} 本 · v{version}
        </span>
      </footer>

      {dragging && (
        <div className="library__drop" aria-hidden="true">
          <div className="library__drop-card">
            <span className="library__drop-icon">
              <Icon name="upload" size={30} />
            </span>
            <p className="library__drop-title">松开，把书放上书架</p>
            <p className="library__drop-hint">支持 {SUPPORTED}</p>
          </div>
        </div>
      )}

      {shelfDrag.ghost && (
        <ShelfDragGhostOverlay ghost={shelfDrag.ghost} ghostRef={shelfDrag.ghostRef} />
      )}
      {ctxMenu && (
        <BookContextMenu
          book={ctxMenu.book}
          x={ctxMenu.x}
          y={ctxMenu.y}
          selectedCount={contextTargetBookIds.length}
          groups={groups}
          targetBookIds={contextTargetBookIds}
          hasGroupedTarget={contextHasGroupedTarget}
          onClose={() => setCtxMenu(null)}
          onOpenBook={openBookFromCard}
          onShowDetail={(b) => setDetailBook(b)}
          onMoveToGroup={(ids, gid) => void handleMoveToGroup(ids, gid)}
          onCreateGroupForBooks={(ids) => setGroupModal({ mode: 'create', bookIds: ids })}
          onExportSingle={(b) => setExportModal({ initialBookId: b.id, mode: 'single' })}
          onExportBatch={(b) => setExportModal({ initialBookId: b.id, mode: 'batch' })}
          onRemoveBook={(b) => void removeBook(b)}
        />
      )}
      {groupCtxMenu && (
        <GroupContextMenu
          group={groupCtxMenu.group}
          bookCount={groupCtxMenu.bookCount}
          x={groupCtxMenu.x}
          y={groupCtxMenu.y}
          onClose={() => setGroupCtxMenu(null)}
          onOpenGroup={(g) => enterGroup(g.id)}
          onRenameGroup={(g) => setGroupModal({ mode: 'rename', group: g })}
          onDeleteGroup={(g) => void handleDeleteGroup(g)}
        />
      )}
      {groupPickerMenu && (
        <GroupPickerMenu
          x={groupPickerMenu.x}
          y={groupPickerMenu.y}
          groups={groups}
          selectedCount={selectedIds.length}
          hasGroupedTarget={selectedHasGrouped}
          onClose={() => setGroupPickerMenu(null)}
          onMoveToGroup={(gid) => void handleMoveToGroup(selectedIds, gid)}
          onCreateGroup={() => setGroupModal({ mode: 'create', bookIds: selectedIds })}
        />
      )}
      {groupModal && (
        <GroupNameModal
          mode={groupModal.mode}
          initialName={groupModal.mode === 'rename' ? groupModal.group.name : ''}
          bookCount={groupModal.mode === 'create' ? groupModal.bookIds.length : 0}
          onClose={() => setGroupModal(null)}
          onSubmit={async (name) => {
            if (groupModal.mode === 'create') {
              const created = await window.api.books.createGroup(name, groupModal.bookIds)
              await refresh()
              setSelectedIds([])
              setSelectMode(false)
              setMessage({
                text:
                  groupModal.bookIds.length > 0
                    ? `已创建分组「${created.name}」并放入 ${groupModal.bookIds.length} 本书`
                    : `已创建分组「${created.name}」`,
                kind: 'ok'
              })
            } else {
              const updated = await window.api.books.renameGroup(groupModal.group.id, name)
              await refresh()
              setMessage({ text: `分组已重命名为「${updated.name}」`, kind: 'ok' })
            }
          }}
        />
      )}
      {detailBook && (
        <BookDetailModal
          book={detailBook}
          onClose={() => setDetailBook(null)}
          onOpenBook={openBookFromCard}
          onExportBook={(b) => setExportModal({ initialBookId: b.id, mode: 'single' })}
        />
      )}
      {exportModal && (
        <BookExportModal
          books={books}
          initialBookId={exportModal.initialBookId}
          initialMode={exportModal.mode}
          initialSelectedIds={
            selectedIds.length > 0
              ? Array.from(new Set([exportModal.initialBookId, ...selectedIds]))
              : [exportModal.initialBookId]
          }
          onClose={() => setExportModal(null)}
        />
      )}
      {showSettings && (
        <SettingsDialog initialTab={settingsTab} onClose={() => setShowSettings(false)} />
      )}
      {confirmDialog}
    </div>
  )
}
