import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  CardCatalogCard,
  CardCatalogGroup,
  CardCatalogGroupBy,
  CardCatalogKindFilter,
  CardCatalogStatusFilter
} from '@core/types'
import { Icon } from '../Icon'
import { SlidingThumb } from '../SlidingThumb'
import CardEditModal from './CardEditModal'
import CatalogConfirmModal from './CatalogConfirmModal'
import CatalogDetail from './CatalogDetail'
import {
  KIND_SHORT,
  formatDue,
  groupLabel,
  type ConfirmAction
} from './catalogFormatters'
import GroupStudyModal from './GroupStudyModal'
import type { GroupPracticeLaunch } from './GroupStudyModal'
import ReviewExportModal from './ReviewExportModal'
import { isInteractiveInputFocused } from '../../lib/dom-utils'
import { useSlidingThumb } from '../../lib/use-sliding-thumb'
import '../../styles/review-catalog.css'

/**
 * 「全部卡片」总览与管理（docs/15 §8.5 + 卡片编辑 / 删除 / 批量管理）。
 *
 * 复习页的第二视图，不是新路由：进来时复习队列、进度、撤销栈都还在；
 * 只有真改了卡片（编辑 / 删除 / 标记已掌握 / 重置进度），退出时才通知复习页刷新队列。
 *
 * 三种分组：按书（同名书按 bookId 分开）、按加入日期、按到期日期（已掌握单列）。
 * 每组首次按需加载 80 张，多的点「加载更多」；搜索时退化成平铺结果。
 */

const PAGE_SIZE = 80

const SEGMENTS: Array<{ value: CardCatalogGroupBy; label: string; icon: 'book' | 'calendar' }> = [
  { value: 'book', label: '按书', icon: 'book' },
  { value: 'added', label: '按加入日期', icon: 'calendar' },
  { value: 'due', label: '按到期日期', icon: 'calendar' }
]
const SEGMENT_ORDER: readonly CardCatalogGroupBy[] = SEGMENTS.map((item) => item.value)

const STATUS_FILTERS: Array<{ value: CardCatalogStatusFilter; label: string }> = [
  { value: 'all', label: '全部状态' },
  { value: 'due', label: '今天到期' },
  { value: 'reviewed-today', label: '今日已学' },
  { value: 'active', label: '学习中' },
  { value: 'mastered', label: '已掌握' },
  { value: 'missing-gloss', label: '缺释义' }
]

const KIND_FILTERS: Array<{ value: CardCatalogKindFilter; label: string }> = [
  { value: 'all', label: '全部类型' },
  { value: 'word', label: '单词' },
  { value: 'phrase', label: '词组' },
  { value: 'sentence', label: '句子' }
]

interface CatalogProps {
  /** 返回复习（Esc 在没有搜索词 / 没展开行 / 没选框时才走这里） */
  onBack: () => void
  /** 轻提示（复用复习页的 Toast） */
  onNotify: (text: string, kind?: 'ok' | 'bad' | 'info') => void
  /** 卡片数据在总览里发生增删改 / 毕业状态变化时通知父层 */
  onMutate?: () => void
  /** 启动当前分组或检索结果的练习模式 */
  onStartPractice?: (launch: GroupPracticeLaunch) => void
  /** 「回书中原位」跳转原书对应句子并高亮（#9） */
  onJumpToBook?: (card: CardCatalogCard) => void
}

export default function ReviewCatalog({
  onBack,
  onNotify,
  onMutate,
  onStartPractice,
  onJumpToBook
}: CatalogProps): React.JSX.Element {
  const [groupBy, setGroupBy] = useState<CardCatalogGroupBy>('book')
  const [groups, setGroups] = useState<CardCatalogGroup[]>([])
  const [totals, setTotals] = useState({ total: 0, dueTotal: 0, masteredTotal: 0 })
  const [allTotal, setAllTotal] = useState(0)
  const [query, setQuery] = useState('')
  /** 防抖后的搜索词：空串 = 分组模式 */
  const [applied, setApplied] = useState('')
  const [statusFilter, setStatusFilter] = useState<CardCatalogStatusFilter>('all')
  const [kindFilter, setKindFilter] = useState<CardCatalogKindFilter>('all')
  const [openGroup, setOpenGroup] = useState<string | null>(null)
  const segmentThumb = useSlidingThumb({
    value: groupBy,
    order: SEGMENT_ORDER,
    onChange: (next) => {
      setGroupBy(next)
      setOpenGroup(null)
    }
  })
  const [groupRows, setGroupRows] = useState<
    Record<string, { cards: CardCatalogCard[]; hasMore: boolean }>
  >({})
  const [searchResult, setSearchResult] = useState<{
    cards: CardCatalogCard[]
    hasMore: boolean
  } | null>(null)
  const [openCard, setOpenCard] = useState<string | null>(null)
  const [editingCard, setEditingCard] = useState<CardCatalogCard | null>(null)
  const [confirmAction, setConfirmAction] = useState<ConfirmAction | null>(null)
  const [showExport, setShowExport] = useState(false)
  const [studyTarget, setStudyTarget] = useState<{
    title: string
    groupBy: CardCatalogGroupBy
    groupKey: string | null
    query: string
  } | null>(null)
  const [batchMode, setBatchMode] = useState(false)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set())
  const [reloadToken, setReloadToken] = useState(0)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [mutating, setMutating] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const seqRef = useRef(0)
  const openGroupRef = useRef<string | null>(openGroup)
  openGroupRef.current = openGroup
  const searchInputRef = useRef<HTMLInputElement | null>(null)

  const hasCatalog = typeof window.api?.review?.catalog === 'function'
  const onlyDue = statusFilter === 'due'

  // 搜索防抖 150ms：边打边搜会把主进程打满
  useEffect(() => {
    const timer = window.setTimeout(() => setApplied(query.trim()), 150)
    return () => window.clearTimeout(timer)
  }, [query])

  // 分组 / 搜索的主加载：分组态单次 IPC 同时取回分组与首组卡片，避免打开总览时两次往返卡顿
  useEffect(() => {
    if (!hasCatalog) {
      setLoading(false)
      setError('当前版本没有「全部卡片」接口：请完全退出应用后重新打开')
      return
    }
    const seq = (seqRef.current += 1)
    setLoading(true)
    setError(null)
    setOpenCard(null)
    void (async () => {
      try {
        if (applied) {
          const result = await window.api.review.catalog({
            groupBy,
            query: applied,
            onlyDue,
            status: statusFilter,
            kind: kindFilter,
            limit: PAGE_SIZE
          })
          if (seq !== seqRef.current) return
          setSearchResult({ cards: result.cards, hasMore: result.hasMore })
          setTotals({
            total: result.total,
            dueTotal: result.dueTotal,
            masteredTotal: result.masteredTotal ?? 0
          })
          setGroups([])
          setGroupRows({})
          setOpenGroup(null)
          return
        }
        const preferred = openGroupRef.current
        const result = await window.api.review.catalog({
          groupBy,
          includeFirstGroup: true,
          preferredGroupKey: preferred,
          onlyDue,
          status: statusFilter,
          kind: kindFilter,
          limit: PAGE_SIZE
        })
        if (seq !== seqRef.current) return
        const nextOpen =
          result.activeGroupKey !== undefined
            ? result.activeGroupKey
            : preferred !== null && result.groups.some((group) => group.key === preferred)
              ? preferred
              : result.groups[0]?.key ?? null
        setSearchResult(null)
        setGroups(result.groups)
        setTotals({
          total: result.total,
          dueTotal: result.dueTotal,
          masteredTotal: result.masteredTotal ?? 0
        })
        if (statusFilter === 'all' && kindFilter === 'all') {
          setAllTotal(result.total)
        }
        setOpenGroup(nextOpen)
        // 兼容旧主进程：若主进程未识别 includeFirstGroup 而回空卡片，下面的按需 effect 会自动补拉一次
        if (
          nextOpen !== null &&
          (result.activeGroupKey !== undefined || result.cards.length > 0 || (result.groups[0]?.count ?? 0) === 0)
        ) {
          setGroupRows({ [nextOpen]: { cards: result.cards, hasMore: result.hasMore } })
        } else {
          setGroupRows({})
        }
      } catch (loadError) {
        if (seq === seqRef.current) {
          setError(loadError instanceof Error ? loadError.message : String(loadError))
        }
      } finally {
        if (seq === seqRef.current) setLoading(false)
      }
    })()
  }, [applied, groupBy, hasCatalog, kindFilter, onlyDue, reloadToken, statusFilter])

  // 切换到其他分组时按需加载（每组只拉一次）。注意空串是「无书」的合法 key，不能当假值
  useEffect(() => {
    if (applied || openGroup === null) return
    if (groupRows[openGroup]) return
    if (!hasCatalog) return
    let alive = true
    const key = openGroup
    void window.api.review
      .catalog({
        groupBy,
        groupKey: key,
        skipTotals: true,
        onlyDue,
        status: statusFilter,
        kind: kindFilter,
        limit: PAGE_SIZE
      })
      .then((result) => {
        if (!alive) return
        setGroupRows((previous) => ({
          ...previous,
          [key]: { cards: result.cards, hasMore: result.hasMore }
        }))
      })
      .catch((loadError: unknown) => {
        if (!alive) return
        setError(loadError instanceof Error ? loadError.message : String(loadError))
      })
    return () => {
      alive = false
    }
  }, [applied, groupBy, groupRows, hasCatalog, kindFilter, onlyDue, openGroup, statusFilter])

  const triggerReload = useCallback(() => {
    setSelectedIds(new Set())
    setReloadToken((n) => n + 1)
    onMutate?.()
  }, [onMutate])

  /** 当前视图中可见且已加载的卡片列表（用于全选本页） */
  const visibleLoadedCards = useMemo(() => {
    if (applied) return searchResult?.cards ?? []
    if (openGroup === null) return []
    return groupRows[openGroup]?.cards ?? []
  }, [applied, groupRows, openGroup, searchResult])

  const loadMore = useCallback(async (): Promise<void> => {
    if (loadingMore || !hasCatalog) return
    setLoadingMore(true)
    try {
      if (applied && searchResult) {
        const result = await window.api.review.catalog({
          groupBy,
          query: applied,
          skipTotals: true,
          onlyDue,
          status: statusFilter,
          kind: kindFilter,
          limit: PAGE_SIZE,
          offset: searchResult.cards.length
        })
        setSearchResult((previous) =>
          previous
            ? { cards: [...previous.cards, ...result.cards], hasMore: result.hasMore }
            : previous
        )
      } else if (openGroup !== null) {
        const current = groupRows[openGroup]
        if (!current) return
        const result = await window.api.review.catalog({
          groupBy,
          groupKey: openGroup,
          skipTotals: true,
          onlyDue,
          status: statusFilter,
          kind: kindFilter,
          limit: PAGE_SIZE,
          offset: current.cards.length
        })
        setGroupRows((previous) => ({
          ...previous,
          [openGroup]: {
            cards: [...(previous[openGroup]?.cards ?? []), ...result.cards],
            hasMore: result.hasMore
          }
        }))
      }
    } catch (loadError) {
      onNotify(`加载失败：${loadError instanceof Error ? loadError.message : String(loadError)}`, 'bad')
    } finally {
      setLoadingMore(false)
    }
  }, [
    applied,
    groupBy,
    groupRows,
    hasCatalog,
    kindFilter,
    loadingMore,
    onNotify,
    onlyDue,
    openGroup,
    searchResult,
    statusFilter
  ])

  // Esc 分层：弹窗优先 → 清批量选择 → 清搜索词 → 收展开行 → 返回复习
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      if (document.querySelector('.modal-backdrop')) return
      event.preventDefault()
      if (batchMode && selectedIds.size > 0) {
        setSelectedIds(new Set())
        return
      }
      if (query) {
        setQuery('')
        searchInputRef.current?.blur()
        return
      }
      if (openCard) {
        setOpenCard(null)
        return
      }
      onBack()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [batchMode, onBack, openCard, query, selectedIds.size])

  const handleCardSaved = useCallback(
    (updated: CardCatalogCard) => {
      setEditingCard(null)
      onNotify('卡片修改已保存', 'ok')
      onMutate?.()
      const replaceInList = (list: CardCatalogCard[]): CardCatalogCard[] =>
        list.map((c) => (c.id === updated.id ? updated : c))
      setSearchResult((prev) => (prev ? { ...prev, cards: replaceInList(prev.cards) } : prev))
      setGroupRows((prev) => {
        const next: typeof prev = {}
        for (const [k, v] of Object.entries(prev)) {
          next[k] = { ...v, cards: replaceInList(v.cards) }
        }
        return next
      })
    },
    [onMutate, onNotify]
  )

  const handleToggleMastered = useCallback(
    async (card: CardCatalogCard) => {
      if (mutating) return
      setMutating(true)
      const nextMastered = !card.mastered
      try {
        await window.api.review.master(card.id, nextMastered)
        onNotify(
          nextMastered ? '已设为已掌握，不再进入每日队列' : '已恢复到复习队列',
          'ok'
        )
        triggerReload()
      } catch (err) {
        onNotify(`操作失败：${err instanceof Error ? err.message : String(err)}`, 'bad')
      } finally {
        setMutating(false)
      }
    },
    [mutating, onNotify, triggerReload]
  )

  const handleDeleteCards = useCallback(
    async (ids: string[]) => {
      if (mutating || !ids.length) return
      setMutating(true)
      try {
        const res = await window.api.review.removeCards(ids)
        if (!res.ok) {
          onNotify(res.message ?? '删除失败', 'bad')
          return
        }
        setConfirmAction(null)
        onNotify(`已删除 ${res.count} 张卡片`, 'ok')
        triggerReload()
      } catch (err) {
        onNotify(`删除失败：${err instanceof Error ? err.message : String(err)}`, 'bad')
      } finally {
        setMutating(false)
      }
    },
    [mutating, onNotify, triggerReload]
  )

  const handleDeleteGroup = useCallback(
    async (group: CardCatalogGroup) => {
      if (mutating) return
      setMutating(true)
      try {
        const res = await window.api.review.removeGroup({
          groupBy,
          groupKey: group.key,
          onlyDue,
          status: statusFilter,
          kind: kindFilter,
          query: applied
        })
        if (!res.ok) {
          onNotify(res.message ?? '删除分组失败', 'bad')
          return
        }
        setConfirmAction(null)
        onNotify(`已删除「${groupLabel(groupBy, group)}」的 ${res.count} 张卡片`, 'ok')
        triggerReload()
      } catch (err) {
        onNotify(`删除分组失败：${err instanceof Error ? err.message : String(err)}`, 'bad')
      } finally {
        setMutating(false)
      }
    },
    [applied, groupBy, kindFilter, mutating, onNotify, onlyDue, statusFilter, triggerReload]
  )

  const handleBatchMaster = useCallback(
    async (mastered: boolean) => {
      const ids = [...selectedIds]
      if (mutating || !ids.length) return
      setMutating(true)
      try {
        const res = await window.api.review.masterBatch(ids, mastered)
        if (!res.ok) {
          onNotify(res.message ?? '批量操作失败', 'bad')
          return
        }
        onNotify(
          mastered
            ? `已将 ${res.count} 张卡片设为已掌握`
            : `已将 ${res.count} 张卡片恢复复习`,
          'ok'
        )
        triggerReload()
      } catch (err) {
        onNotify(`操作失败：${err instanceof Error ? err.message : String(err)}`, 'bad')
      } finally {
        setMutating(false)
      }
    },
    [mutating, onNotify, selectedIds, triggerReload]
  )

  const handleResetProgress = useCallback(
    async (ids: string[]) => {
      if (mutating || !ids.length) return
      setMutating(true)
      try {
        const res = await window.api.review.resetProgress(ids)
        if (!res.ok) {
          onNotify(res.message ?? '重置进度失败', 'bad')
          return
        }
        setConfirmAction(null)
        onNotify(`已重置 ${res.count} 张卡片的学习进度`, 'ok')
        triggerReload()
      } catch (err) {
        onNotify(`重置进度失败：${err instanceof Error ? err.message : String(err)}`, 'bad')
      } finally {
        setMutating(false)
      }
    },
    [mutating, onNotify, triggerReload]
  )

  const toggleSelectId = useCallback((id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }, [])

  const selectAllLoaded = useCallback(() => {
    setSelectedIds(new Set(visibleLoadedCards.map((c) => c.id)))
  }, [visibleLoadedCards])

  const renderCard = (card: CardCatalogCard): React.JSX.Element => {
    const isSentence = card.kind === 'sentence'
    const dueInfo = formatDue(card.due)
    const isSelected = selectedIds.has(card.id)
    const secondaryText = isSentence
      ? card.contextTranslation || '句子精读卡（无翻译）'
      : card.gloss || '未填释义'
    const secondaryEmpty = isSentence ? !card.contextTranslation : !card.gloss

    return (
      <li key={card.id} className={`catalog__item${isSelected ? ' is-selected' : ''}`}>
        <div className={`catalog__row-wrap${openCard === card.id ? ' is-open' : ''}`}>
          {batchMode && (
            <label className="catalog__check" title="选择此卡片">
              <input
                type="checkbox"
                checked={isSelected}
                onChange={() => toggleSelectId(card.id)}
              />
            </label>
          )}
          <button
            type="button"
            className={`catalog__row${openCard === card.id ? ' is-open' : ''}`}
            aria-expanded={openCard === card.id}
            onClick={() => {
              if (batchMode) {
                toggleSelectId(card.id)
              } else {
                setOpenCard((previous) => (previous === card.id ? null : card.id))
              }
            }}
          >
            <span className="catalog__word-cell">
              <span className={`catalog__kind catalog__kind--${card.kind}`}>
                {KIND_SHORT[card.kind]}
              </span>
              <span className="catalog__word">{card.surface}</span>
            </span>
            <span className={`catalog__gloss${secondaryEmpty ? ' is-empty' : ''}`}>
              {secondaryText}
            </span>
            <span
              className={`catalog__meta${
                card.mastered
                  ? ' is-mastered'
                  : dueInfo.tone === 'due' || dueInfo.tone === 'today'
                    ? ' is-due'
                    : ''
              }`}
            >
              {card.mastered ? '已掌握' : dueInfo.text}
            </span>
          </button>

          {!batchMode && (
            <div className="catalog__row-actions">
              <button
                type="button"
                className="catalog__icon-btn"
                title="修改卡片"
                aria-label={`修改 ${card.surface}`}
                disabled={mutating}
                onClick={(e) => {
                  e.stopPropagation()
                  setEditingCard(card)
                }}
              >
                <Icon name="pencil" size={12} />
              </button>
              <button
                type="button"
                className={`catalog__icon-btn${card.mastered ? ' is-on' : ''}`}
                title={card.mastered ? '恢复复习' : '设为已掌握'}
                aria-label={card.mastered ? `恢复复习 ${card.surface}` : `设为已掌握 ${card.surface}`}
                disabled={mutating}
                onClick={(e) => {
                  e.stopPropagation()
                  void handleToggleMastered(card)
                }}
              >
                <Icon name="check" size={12} />
              </button>
              <button
                type="button"
                className="catalog__icon-btn catalog__icon-btn--danger"
                title="删除卡片"
                aria-label={`删除 ${card.surface}`}
                disabled={mutating}
                onClick={(e) => {
                  e.stopPropagation()
                  setConfirmAction({ kind: 'delete-one', card })
                }}
              >
                <Icon name="trash" size={12} />
              </button>
            </div>
          )}
        </div>
        {openCard === card.id && !batchMode && (
          <CatalogDetail
            card={card}
            busy={mutating}
            onNotify={onNotify}
            onEdit={setEditingCard}
            onToggleMastered={(target) => void handleToggleMastered(target)}
            onReset={(target) => setConfirmAction({ kind: 'reset-one', card: target })}
            onDelete={(target) => void handleDeleteCards([target.id])}
            onJumpToBook={onJumpToBook}
          />
        )}
      </li>
    )
  }

  const renderRows = (
    rows: { cards: CardCatalogCard[]; hasMore: boolean } | undefined
  ): React.JSX.Element => {
    if (!rows) {
      return (
        <div className="catalog__loading">
          <span className="spinner" />
          <span>读取这组卡片…</span>
        </div>
      )
    }
    if (!rows.cards.length) {
      return <p className="catalog__empty-row">这一组没有符合条件的卡片</p>
    }
    return (
      <>
        <div className="catalog__table-head" aria-hidden="true">
          <span>词条</span>
          <span>{kindFilter === 'sentence' ? '整句译文' : '释义 / 译文'}</span>
          <span>状态</span>
        </div>
        <ul className="catalog__rows">
          {rows.cards.map(renderCard)}
        </ul>
        {rows.hasMore && (
          <div className="catalog__more">
            <button
              type="button"
              className="review__cta review__cta--quiet"
              disabled={loadingMore}
              onClick={() => void loadMore()}
            >
              {loadingMore ? '加载中…' : `加载更多（已显示 ${rows.cards.length} 张）`}
            </button>
          </div>
        )}
      </>
    )
  }

  const renderGrouped = (): React.JSX.Element => {
    if (!groups.length) {
      const hasFilters = statusFilter !== 'all' || kindFilter !== 'all'
      return (
        <div className="catalog__empty">
          <span className="review__empty-icon">
            <Icon name="layers" size={22} />
          </span>
          <h3 className="review__empty-title">
            {hasFilters ? '当前筛选下没有卡片' : '还没有卡片'}
          </h3>
          <p className="review__empty-copy">
            {hasFilters
              ? '试着切换状态或类型筛选条件，查看全部卡片。'
              : '阅读时选中单词或句子，在划词菜单里点「加入复习」，这里就会按书和日期把它们排好。'}
          </p>
          {hasFilters && (
            <button
              type="button"
              className="review__cta review__cta--quiet"
              onClick={() => {
                setStatusFilter('all')
                setKindFilter('all')
              }}
            >
              重置筛选
            </button>
          )}
        </div>
      )
    }
    return (
      <>
        {groups.map((group) => {
          const open = openGroup === group.key
          const masteredCount = group.masteredCount ?? 0
          const masteredPct = group.count > 0 ? Math.min(100, Math.round((masteredCount / group.count) * 100)) : 0
          return (
            <section key={group.key} className={`catalog__group${open ? ' is-open' : ''}`}>
              <div className="catalog__group-sticky">
                <div className="catalog__group-bar">
                  <button
                    type="button"
                    className={`catalog__group-head${open ? ' is-open' : ''}`}
                    aria-expanded={open}
                    onClick={() => setOpenGroup(open ? null : group.key)}
                  >
                    <span className="catalog__group-badge" aria-hidden="true">
                      <Icon
                        name={groupBy === 'book' ? 'book' : 'calendar'}
                        size={14}
                        className="catalog__group-icon"
                      />
                    </span>
                    <span className="catalog__group-label">{groupLabel(groupBy, group)}</span>
                    {masteredCount > 0 && group.key !== 'mastered' && (
                      <span
                        className="catalog__group-meter"
                        title={`掌握进度 ${masteredPct}%（${masteredCount}/${group.count}）`}
                        aria-hidden="true"
                      >
                        <span
                          className="catalog__group-meter-fill"
                          style={{ width: `${masteredPct}%` }}
                        />
                      </span>
                    )}
                    <span className="catalog__group-count">{group.count} 张</span>
                    {group.dueCount > 0 && (
                      <span className="catalog__group-due">到期 {group.dueCount}</span>
                    )}
                    {masteredCount > 0 && group.key !== 'mastered' && (
                      <span className="catalog__group-mastered">已掌握 {masteredCount}</span>
                    )}
                    <Icon name="chevron-right" size={14} className="catalog__group-chevron" />
                  </button>
                  {onStartPractice && group.count > 0 && (
                    <button
                      type="button"
                      className="catalog__group-study"
                      title={`复习或练习「${groupLabel(groupBy, group)}」`}
                      disabled={mutating}
                      onClick={() =>
                        setStudyTarget({
                          title: groupLabel(groupBy, group),
                          groupBy,
                          groupKey: group.key,
                          query: ''
                        })
                      }
                    >
                      <Icon name="play" size={11} />
                      复习
                    </button>
                  )}
                  {batchMode && (
                    <button
                      type="button"
                      className="catalog__group-del"
                      title="删除这一整组卡片"
                      disabled={mutating}
                      onClick={() => setConfirmAction({ kind: 'delete-group', group })}
                    >
                      <Icon name="trash" size={12} />
                      删整组
                    </button>
                  )}
                </div>
              </div>
              {open && <div className="catalog__group-body">{renderRows(groupRows[group.key])}</div>}
            </section>
          )
        })}
        <p className="catalog__groups-foot">
          共 {groups.length} 个分组 · 点击分组标题展开或收起，点右侧「复习」可按状态与模式组内练习
        </p>
      </>
    )
  }

  const renderSearch = (): React.JSX.Element => {
    if (!searchResult || !searchResult.cards.length) {
      return (
        <div className="catalog__empty">
          <span className="review__empty-icon">
            <Icon name="search" size={22} />
          </span>
          <h3 className="review__empty-title">没有匹配的卡片</h3>
          <p className="review__empty-copy">试试更短的词，或者切换状态 / 类型筛选条件。</p>
        </div>
      )
    }
    return (
      <section className="catalog__search-panel">
        <div className="catalog__search-bar">
          <span className="catalog__search-bar-title">
            搜索「{applied}」· 已显示 {searchResult.cards.length}
            {searchResult.hasMore ? '+' : ''} 条
          </span>
          <div className="catalog__search-actions">
            {onStartPractice && (
              <button
                type="button"
                className="catalog__search-study"
                disabled={mutating}
                onClick={() =>
                  setStudyTarget({
                    title: `搜索「${applied}」`,
                    groupBy,
                    groupKey: null,
                    query: applied
                  })
                }
              >
                <Icon name="play" size={11} />
                复习结果
              </button>
            )}
            <button
              type="button"
              className="catalog__search-reset"
              onClick={() => setQuery('')}
            >
              清空搜索
            </button>
          </div>
        </div>
        <div className="catalog__table-head" aria-hidden="true">
          <span>词条</span>
          <span>{kindFilter === 'sentence' ? '整句译文' : '释义 / 译文'}</span>
          <span>状态</span>
        </div>
        <ul className="catalog__rows">
          {searchResult.cards.map(renderCard)}
        </ul>
        {searchResult.hasMore && (
          <div className="catalog__more">
            <button
              type="button"
              className="review__cta review__cta--quiet"
              disabled={loadingMore}
              onClick={() => void loadMore()}
            >
              {loadingMore ? '加载中…' : `加载更多（已显示 ${searchResult.cards.length} 张）`}
            </button>
          </div>
        )}
      </section>
    )
  }

  return (
    <div className={`catalog${batchMode ? ' catalog--batch' : ''}`}>
      <header className="catalog__head">
        <button
          type="button"
          className="review__action"
          onClick={onBack}
          title="返回复习（Esc）"
        >
          <Icon name="arrow-left" size={14} />
          复习
        </button>
        <div className="catalog__title">
          <h2 className="catalog__title-main">全部卡片</h2>
          <div className="catalog__title-meta">
            <span className="catalog__stat-pill">共 {totals.total} 张</span>
            <span className="catalog__stat-pill catalog__stat-pill--due">
              今天到期 {totals.dueTotal}
            </span>
            {totals.masteredTotal > 0 && (
              <span className="catalog__stat-pill catalog__stat-pill--mastered">
                已掌握 {totals.masteredTotal}
              </span>
            )}
          </div>
        </div>
        <div className="catalog__head-actions">
          <button
            type="button"
            className="review__action catalog__export-btn"
            data-catalog-export
            disabled={loading || Math.max(allTotal, totals.total) === 0}
            onClick={() => setShowExport(true)}
            title="导出全部或当前筛选卡片（CSV / TSV / Markdown）"
          >
            <Icon name="download" size={13} />
            导出
          </button>
          <button
            type="button"
            className={`review__action catalog__batch-toggle${batchMode ? ' is-on' : ''}`}
            onClick={() => {
              setBatchMode((prev) => !prev)
              setSelectedIds(new Set())
            }}
          >
            <Icon name="layers" size={13} />
            {batchMode ? '退出批量' : '批量管理'}
          </button>
        </div>
      </header>

      <div className="catalog__tools">
        <div className="catalog__tools-main">
          <div
            ref={segmentThumb.trackRef}
            className={`catalog__segments${segmentThumb.scrubbing ? ' is-scrubbing' : ''}`}
            role="tablist"
            aria-label="分组方式"
            {...segmentThumb.trackProps}
          >
            <SlidingThumb thumbProps={segmentThumb.thumbProps} />
            {SEGMENTS.map((segment) => (
              <button
                key={segment.value}
                ref={segmentThumb.setItemRef(segment.value)}
                type="button"
                role="tab"
                aria-selected={groupBy === segment.value}
                className={`catalog__segment${groupBy === segment.value ? ' is-on' : ''}`}
                data-group-by={segment.value}
                onClick={() => {
                  if (segmentThumb.shouldSuppressClick()) return
                  setGroupBy(segment.value)
                  setOpenGroup(null)
                }}
              >
                <span className="sliding-item__inner">
                  <Icon name={segment.icon} size={12} />
                  {segment.label}
                </span>
              </button>
            ))}
          </div>

          <label className="catalog__search">
            <Icon name="search" size={13} />
            <input
              ref={searchInputRef}
              type="search"
              value={query}
              placeholder="搜单词、释义或原句"
              aria-label="搜索卡片"
              onChange={(event) => setQuery(event.target.value)}
            />
            {query && (
              <button
                type="button"
                className="catalog__search-clear"
                aria-label="清空搜索"
                onClick={() => setQuery('')}
              >
                <Icon name="close" size={12} />
              </button>
            )}
          </label>
        </div>

        <div className="catalog__filters-row">
          <div className="catalog__filter-group" role="group" aria-label="按状态筛选">
            {STATUS_FILTERS.map((item) => (
              <button
                key={item.value}
                type="button"
                className={`catalog__filter${statusFilter === item.value ? ' is-on' : ''}`}
                aria-pressed={statusFilter === item.value}
                onClick={() => setStatusFilter(item.value)}
              >
                {item.label}
              </button>
            ))}
          </div>
          <span className="catalog__filter-divider" aria-hidden="true" />
          <div className="catalog__filter-group" role="group" aria-label="按类型筛选">
            {KIND_FILTERS.map((item) => (
              <button
                key={item.value}
                type="button"
                className={`catalog__filter${kindFilter === item.value ? ' is-on' : ''}`}
                aria-pressed={kindFilter === item.value}
                onClick={() => setKindFilter(item.value)}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>

        {batchMode && (
          <div className="catalog__batch-bar">
            <span className="catalog__batch-count">
              已选 <b>{selectedIds.size}</b> 张
            </span>
            <button
              type="button"
              className="catalog__act"
              disabled={!visibleLoadedCards.length || mutating}
              onClick={selectAllLoaded}
            >
              全选本组已加载（{visibleLoadedCards.length}）
            </button>
            {selectedIds.size > 0 && (
              <>
                <button
                  type="button"
                  className="catalog__act"
                  disabled={mutating}
                  onClick={() => setSelectedIds(new Set())}
                >
                  取消选择
                </button>
                <button
                  type="button"
                  className="catalog__act"
                  disabled={mutating}
                  onClick={() => void handleBatchMaster(true)}
                >
                  设为已掌握
                </button>
                <button
                  type="button"
                  className="catalog__act"
                  disabled={mutating}
                  onClick={() => void handleBatchMaster(false)}
                >
                  恢复复习
                </button>
                <button
                  type="button"
                  className="catalog__act"
                  disabled={mutating}
                  onClick={() => setConfirmAction({ kind: 'reset-batch', ids: [...selectedIds] })}
                >
                  重置进度
                </button>
                <button
                  type="button"
                  className="catalog__act catalog__act--danger"
                  disabled={mutating}
                  onClick={() =>
                    setConfirmAction({ kind: 'delete-batch', ids: [...selectedIds] })
                  }
                >
                  <Icon name="trash" size={12} />
                  删除所选（{selectedIds.size}）
                </button>
              </>
            )}
          </div>
        )}
      </div>

      <div
        className="catalog__body"
        data-catalog-mode={applied ? 'search' : 'groups'}
        data-catalog-loading={loading ? 'true' : 'false'}
      >
        {loading ? (
          <div className="catalog__loading">
            <span className="spinner" />
            <span>正在整理卡片…</span>
          </div>
        ) : error ? (
          <div className="catalog__empty">
            <span className="review__empty-icon">
              <Icon name="alert" size={22} />
            </span>
            <h3 className="review__empty-title">卡片没取到</h3>
            <p className="review__empty-copy">{error}</p>
            <div className="review__empty-actions">
              <button type="button" className="review__cta" onClick={onBack}>
                返回复习
              </button>
            </div>
          </div>
        ) : applied ? (
          renderSearch()
        ) : (
          renderGrouped()
        )}
      </div>

      {studyTarget && (
        <GroupStudyModal
          title={studyTarget.title}
          groupBy={studyTarget.groupBy}
          groupKey={studyTarget.groupKey}
          query={studyTarget.query}
          initialStatus={statusFilter}
          kind={kindFilter}
          onClose={() => setStudyTarget(null)}
          onStart={(launch) => {
            setStudyTarget(null)
            onStartPractice?.(launch)
          }}
        />
      )}

      {editingCard && (
        <CardEditModal
          card={editingCard}
          onClose={() => setEditingCard(null)}
          onSaved={handleCardSaved}
        />
      )}

      {showExport && (
        <ReviewExportModal
          totalCount={Math.max(allTotal, totals.total)}
          filteredCount={applied ? (searchResult?.cards.length ?? 0) : totals.total}
          filteredHasMore={Boolean(applied && searchResult?.hasMore)}
          hasActiveFilter={statusFilter !== 'all' || kindFilter !== 'all' || Boolean(applied)}
          groupBy={groupBy}
          activeGroup={(() => {
            if (openGroup === null || applied) return null
            const found = groups.find((g) => g.key === openGroup)
            return found ? { key: found.key, label: groupLabel(groupBy, found), count: found.count } : null
          })()}
          statusFilter={statusFilter}
          kindFilter={kindFilter}
          searchQuery={applied}
          onClose={() => setShowExport(false)}
          onExported={(res) => {
            setShowExport(false)
            onNotify(`已导出 ${res.count ?? 0} 张卡片`, 'ok')
          }}
        />
      )}

      {confirmAction && (
        <CatalogConfirmModal
          action={confirmAction}
          groupBy={groupBy}
          busy={mutating}
          onCancel={() => {
            if (!mutating) setConfirmAction(null)
          }}
          onConfirm={() => {
            if (confirmAction.kind === 'delete-one') {
              void handleDeleteCards([confirmAction.card.id])
            } else if (confirmAction.kind === 'delete-batch') {
              void handleDeleteCards(confirmAction.ids)
            } else if (confirmAction.kind === 'delete-group') {
              void handleDeleteGroup(confirmAction.group)
            } else if (confirmAction.kind === 'reset-one') {
              void handleResetProgress([confirmAction.card.id])
            } else if (confirmAction.kind === 'reset-batch') {
              void handleResetProgress(confirmAction.ids)
            }
          }}
        />
      )}
    </div>
  )
}
