import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  CardCatalogGroupBy,
  CardCatalogKindFilter,
  CardCatalogStatusFilter,
  CardGroupSessionCounts,
  GroupSessionOrder,
  ReviewQueueItem
} from '@core/types'
import { Icon } from '../Icon'
import type { IconName } from '../Icon'
import { useAnimatedHeight } from '../../lib/use-animated-height'
import { useModalClose } from '../../lib/use-modal-close'

export type GroupStudyMode = 'review' | 'speed' | 'listen' | 'spell'

export interface GroupPracticeLaunch {
  title: string
  groupBy: CardCatalogGroupBy
  groupKey: string | null
  query: string
  status: CardCatalogStatusFilter
  kind: CardCatalogKindFilter
  mode: GroupStudyMode
  order: GroupSessionOrder
  syncSrs: boolean
  items: ReviewQueueItem[]
}

interface GroupStudyModalProps {
  title: string
  groupBy: CardCatalogGroupBy
  groupKey: string | null
  query: string
  initialStatus: CardCatalogStatusFilter
  kind: CardCatalogKindFilter
  onClose: () => void
  onStart: (launch: GroupPracticeLaunch) => void
}

const SCOPE_OPTIONS: Array<{
  value: CardCatalogStatusFilter
  label: string
  countKey: keyof CardGroupSessionCounts
}> = [
  { value: 'all', label: '全部卡片', countKey: 'all' },
  { value: 'reviewed-today', label: '今日已学', countKey: 'reviewedToday' },
  { value: 'due', label: '今天到期', countKey: 'due' },
  { value: 'active', label: '学习中', countKey: 'active' },
  { value: 'mastered', label: '已掌握', countKey: 'mastered' }
]

const MODE_OPTIONS: Array<{
  value: GroupStudyMode
  label: string
  icon: IconName
  desc: string
}> = [
  {
    value: 'review',
    label: '复习模式',
    icon: 'book',
    desc: '与每日复习相同：先判认识与否，再核对释义与整句翻译'
  },
  {
    value: 'speed',
    label: '极速速刷',
    icon: 'play',
    desc: '直出释义快速过一遍，1 再看 / 空格或 2 过卡，无防误触停顿'
  },
  {
    value: 'listen',
    label: '听音辨义',
    icon: 'speaker',
    desc: '遮住词形先听读音回想词义，核对后再看原句与释义'
  },
  {
    value: 'spell',
    label: '语境拼写',
    icon: 'pencil',
    desc: '结合释义与挖空原句拼写出词条（自动跳过纯句子卡）'
  }
]

const ORDER_OPTIONS: Array<{ value: GroupSessionOrder; label: string }> = [
  { value: 'catalog', label: '词表默认' },
  { value: 'random', label: '随机洗牌' },
  { value: 'added-desc', label: '最新加入' },
  { value: 'added-asc', label: '最早加入' },
  { value: 'alpha', label: '字母 A–Z' }
]

function normalizeInitialScope(status: CardCatalogStatusFilter): CardCatalogStatusFilter {
  if (
    status === 'due' ||
    status === 'reviewed-today' ||
    status === 'active' ||
    status === 'mastered'
  ) {
    return status
  }
  return 'all'
}

export default function GroupStudyModal({
  title,
  groupBy,
  groupKey,
  query,
  initialStatus,
  kind,
  onClose,
  onStart
}: GroupStudyModalProps): React.JSX.Element {
  const { closing, beginClose } = useModalClose(onClose)
  const [status, setStatus] = useState<CardCatalogStatusFilter>(() =>
    normalizeInitialScope(initialStatus)
  )
  const [mode, setMode] = useState<GroupStudyMode>('review')
  const [order, setOrder] = useState<GroupSessionOrder>('catalog')
  const [syncDueSrs, setSyncDueSrs] = useState(true)
  const [items, setItems] = useState<ReviewQueueItem[]>([])
  const [counts, setCounts] = useState<CardGroupSessionCounts>({
    all: 0,
    due: 0,
    reviewedToday: 0,
    active: 0,
    mastered: 0
  })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const seqRef = useRef(0)
  const modalRef = useRef<HTMLDivElement | null>(null)

  const loadGroupQueue = useCallback(async () => {
    const api = window.api?.review?.groupQueue
    if (typeof api !== 'function') {
      setLoading(false)
      setError('当前版本不支持分组复习接口：请完全退出应用后再试')
      return
    }
    const seq = (seqRef.current += 1)
    setLoading(true)
    setError(null)
    try {
      const result = await api({
        groupBy,
        groupKey,
        query,
        status,
        kind,
        order,
        limit: 200
      })
      if (seq !== seqRef.current) return
      setItems(result.items)
      setCounts(result.counts)
    } catch (err) {
      if (seq !== seqRef.current) return
      setError(`读取分组卡片失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      if (seq === seqRef.current) setLoading(false)
    }
  }, [groupBy, groupKey, kind, order, query, status])

  useEffect(() => {
    void loadGroupQueue()
  }, [loadGroupQueue])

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

  const effectiveItems =
    mode === 'spell' ? items.filter((entry) => entry.card.kind !== 'sentence') : items
  const spellSkippedCount = items.length - effectiveItems.length
  const canSyncSrs = mode === 'review' && status === 'due'
  const effectiveSyncSrs = canSyncSrs && syncDueSrs

  useAnimatedHeight(modalRef, [canSyncSrs, mode, spellSkippedCount, error, loading])

  const handleStart = (): void => {
    if (!effectiveItems.length || loading) return
    onStart({
      title,
      groupBy,
      groupKey,
      query,
      status,
      kind,
      mode,
      order,
      syncSrs: effectiveSyncSrs,
      items: effectiveItems
    })
  }

  return (
    <div
      className={`modal-backdrop${closing ? ' is-closing' : ''}`}
      role="dialog"
      aria-modal="true"
      aria-labelledby="group-study-title"
      onClick={(event) => {
        if (event.target === event.currentTarget) beginClose()
      }}
    >
      <div ref={modalRef} className="modal group-study-modal">
        <header className="modal__header">
          <h2 id="group-study-title">
            <Icon name="layers" size={15} />
            <span>分组学习 · {title}</span>
          </h2>
          <button type="button" className="btn btn--ghost btn--small" onClick={beginClose}>
            <Icon name="close" size={14} />
            关闭
          </button>
        </header>

        <div className="modal__body group-study__body">
          <section className="group-study__section">
            <div className="group-study__head">
              <span className="group-study__label">复习范围</span>
              {kind !== 'all' && (
                <span className="group-study__sub">
                  已保留类型筛选：{kind === 'word' ? '单词' : kind === 'phrase' ? '词组' : '句子'}
                </span>
              )}
            </div>
            <div className="group-study__chips" role="group" aria-label="选择组内卡片范围">
              {SCOPE_OPTIONS.map((opt) => {
                const active = status === opt.value
                const count = counts[opt.countKey]
                return (
                  <button
                    key={opt.value}
                    type="button"
                    className={`group-study__chip${active ? ' is-active' : ''}`}
                    aria-pressed={active}
                    onClick={() => setStatus(opt.value)}
                  >
                    <span>{opt.label}</span>
                    <span className="group-study__chip-num">{count}</span>
                  </button>
                )
              })}
            </div>
          </section>

          <section className="group-study__section">
            <div className="group-study__head">
              <span className="group-study__label">学习模式</span>
            </div>
            <div className="group-study__modes" role="group" aria-label="选择学习模式">
              {MODE_OPTIONS.map((opt) => {
                const active = mode === opt.value
                return (
                  <button
                    key={opt.value}
                    type="button"
                    className={`group-study__mode${active ? ' is-active' : ''}`}
                    aria-pressed={active}
                    onClick={() => setMode(opt.value)}
                  >
                    <span className="group-study__mode-top">
                      <Icon name={opt.icon} size={14} />
                      <strong>{opt.label}</strong>
                    </span>
                    <span className="group-study__mode-desc">{opt.desc}</span>
                  </button>
                )
              })}
            </div>
          </section>

          <section className="group-study__section">
            <div className="group-study__head">
              <span className="group-study__label">出词顺序</span>
            </div>
            <div className="group-study__chips" role="group" aria-label="选择出词顺序">
              {ORDER_OPTIONS.map((opt) => {
                const active = order === opt.value
                return (
                  <button
                    key={opt.value}
                    type="button"
                    className={`group-study__chip${active ? ' is-active' : ''}`}
                    aria-pressed={active}
                    onClick={() => setOrder(opt.value)}
                  >
                    {opt.label}
                  </button>
                )
              })}
            </div>
          </section>

          <div className="modal__stage">
            {canSyncSrs ? (
              <label className="group-study__sync">
                <input
                  type="checkbox"
                  checked={syncDueSrs}
                  onChange={(event) => setSyncDueSrs(event.target.checked)}
                />
                <span>同步写入每日复习调度（按 1/2/空格 推进记忆间隔与今日分数）</span>
              </label>
            ) : (
              <p className="group-study__hint">
                {mode === 'spell' && spellSkippedCount > 0
                  ? `已自动跳过 ${spellSkippedCount} 张句子卡；本次作为巩固练习，不会打乱原有 FSRS 记忆排程。`
                  : '本次作为组内巩固练习，不会打乱原有 FSRS 到期时间与已掌握状态。'}
              </p>
            )}

            {error && (
              <div className="notice notice--bad modal__panel-enter" role="alert">
                {error}
              </div>
            )}
          </div>

          <div className="modal__actions group-study__footer">
            <button type="button" className="btn" onClick={beginClose}>
              取消
            </button>
            <button
              type="button"
              className="btn btn--primary"
              disabled={loading || effectiveItems.length === 0}
              onClick={handleStart}
            >
              {loading
                ? '读取卡片…'
                : effectiveItems.length > 0
                  ? `开始学习（${effectiveItems.length} 张）`
                  : '当前范围暂无可学卡片'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
