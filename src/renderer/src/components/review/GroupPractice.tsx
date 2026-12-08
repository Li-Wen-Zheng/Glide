import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  CardCatalogCard,
  CardCatalogStatusFilter,
  ReviewCard as ReviewCardData,
  ReviewQueueItem
} from '@core/types'
import { formatBinding } from '@core/shortcuts'
import { Icon } from '../Icon'
import ReviewCard from './Card'
import type { ReviewGradePayload } from './Card'
import CardEditModal from './CardEditModal'
import type { GroupPracticeLaunch, GroupStudyMode } from './GroupStudyModal'
import {
  ListenPracticeCard,
  SpeedPracticeCard,
  SpellPracticeCard
} from './PracticeCards'
import { isInteractiveInputFocused } from '../../lib/dom-utils'
import { useShortcuts } from '../../lib/shortcuts-store'

interface GroupPracticeProps {
  launch: GroupPracticeLaunch
  onExit: () => void
  onNotify: (text: string, kind?: 'ok' | 'bad' | 'info') => void
  onMutate: () => void
  onJumpToBook?: (card: ReviewCardData) => void
}

interface PracticeUndoEntry {
  queue: ReviewQueueItem[]
  resolvedIds: string[]
  missedIds: string[]
  attempts: number
  turn: number
  undoSrsCardId?: string
}

const MODE_BADGE: Record<GroupStudyMode, string> = {
  review: '复习模式',
  speed: '极速速刷',
  listen: '听音辨义',
  spell: '语境拼写'
}

const SCOPE_BADGE: Partial<Record<CardCatalogStatusFilter, string>> = {
  all: '全部卡片',
  'reviewed-today': '今日已学',
  due: '今天到期',
  active: '学习中',
  mastered: '已掌握'
}

function patchQueueItem(
  item: ReviewQueueItem,
  updated: CardCatalogCard
): ReviewQueueItem {
  if (item.card.id !== updated.id) return item
  return {
    ...item,
    card: {
      ...item.card,
      surface: updated.surface,
      gloss: updated.gloss,
      context: updated.context,
      contextTranslation: updated.contextTranslation,
      chapterLabel: updated.chapterLabel,
      hitStart: updated.hitStart,
      hitEnd: updated.hitEnd
    }
  }
}

export default function GroupPractice({
  launch,
  onExit,
  onNotify,
  onMutate,
  onJumpToBook
}: GroupPracticeProps): React.JSX.Element {
  const [baseItems, setBaseItems] = useState<ReviewQueueItem[]>(() => [...launch.items])
  const [queue, setQueue] = useState<ReviewQueueItem[]>(() => [...launch.items])
  const [resolvedIds, setResolvedIds] = useState<Set<string>>(() => new Set())
  const [missedIds, setMissedIds] = useState<Set<string>>(() => new Set())
  const [attempts, setAttempts] = useState(0)
  const [turn, setTurn] = useState(0)
  const [undoStack, setUndoStack] = useState<PracticeUndoEntry[]>([])
  const [busy, setBusy] = useState(false)
  const [editingItem, setEditingItem] = useState<ReviewQueueItem | null>(null)
  const shortcuts = useShortcuts()

  const baseItemsRef = useRef(baseItems)
  baseItemsRef.current = baseItems
  const queueRef = useRef(queue)
  queueRef.current = queue
  const resolvedRef = useRef(resolvedIds)
  resolvedRef.current = resolvedIds
  const missedRef = useRef(missedIds)
  missedRef.current = missedIds
  const attemptsRef = useRef(attempts)
  attemptsRef.current = attempts
  const turnRef = useRef(turn)
  turnRef.current = turn
  const undoStackRef = useRef(undoStack)
  undoStackRef.current = undoStack
  const busyRef = useRef(false)
  const onExitRef = useRef(onExit)
  onExitRef.current = onExit

  const current = queue[0] ?? null
  const uniqueTotal = Math.max(baseItems.length, resolvedIds.size)
  const progressPercent =
    uniqueTotal > 0 ? Math.min(100, Math.round((resolvedIds.size / uniqueTotal) * 100)) : 100

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.key !== 'Escape') return
      if (document.querySelector('.modal-backdrop')) return
      event.preventDefault()
      onExitRef.current()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  const advanceLocal = useCallback((passed: boolean, recordUndo = true) => {
    const prevQueue = queueRef.current
    const head = prevQueue[0]
    if (!head) return

    if (recordUndo) {
      setUndoStack((prev) => [
        ...prev.slice(-29),
        {
          queue: prevQueue,
          resolvedIds: [...resolvedRef.current],
          missedIds: [...missedRef.current],
          attempts: attemptsRef.current,
          turn: turnRef.current
        }
      ])
    }

    const rest = prevQueue.slice(1)
    if (!passed) {
      // 没记住 / 选错：不立刻判完，隔 3 张后再出现巩固一遍
      const insertAt = Math.min(3, rest.length)
      rest.splice(insertAt, 0, head)
      setMissedIds((prev) => new Set(prev).add(head.card.id))
    } else {
      setResolvedIds((prev) => new Set(prev).add(head.card.id))
    }
    setAttempts((n) => n + 1)
    setQueue(rest)
    setTurn((t) => t + 1)
  }, [])

  const submitReviewModeGrade = useCallback(
    async (payload: ReviewGradePayload): Promise<boolean> => {
      const head = queueRef.current[0]
      if (!head || busyRef.current) return false

      if (!launch.syncSrs) {
        const isKnow = head.card.kind === 'sentence' ? payload.raw >= 2 : payload.raw >= 2
        advanceLocal(isKnow, true)
        return true
      }

      busyRef.current = true
      setBusy(true)
      try {
        const result = await window.api.review.grade({
          cardId: head.card.id,
          rawGrade: payload.raw,
          revealStage: payload.revealStage,
          elapsedMs: payload.elapsedMs
        })
        if (!result.ok) {
          onNotify(result.message ?? '保存评分失败', 'bad')
          return false
        }
        onMutate()

        const prevQueue = queueRef.current
        const snapshotEntry: PracticeUndoEntry = {
          queue: prevQueue,
          resolvedIds: [...resolvedRef.current],
          missedIds: [...missedRef.current],
          attempts: attemptsRef.current,
          turn: turnRef.current,
          undoSrsCardId: head.card.kind !== 'sentence' ? head.card.id : undefined
        }
        setUndoStack((prev) => [...prev.slice(-29), snapshotEntry])

        const updatedHead: ReviewQueueItem =
          result.srs && result.preview
            ? { ...head, srs: result.srs, preview: result.preview }
            : head
        const rest = prevQueue.slice(1)
        const passedToday = result.passedToday !== false
        if (!passedToday) {
          const insertAt = Math.min(3, rest.length)
          rest.splice(insertAt, 0, updatedHead)
          setMissedIds((prev) => new Set(prev).add(head.card.id))
        } else {
          setResolvedIds((prev) => new Set(prev).add(head.card.id))
        }
        setAttempts((n) => n + 1)
        setQueue(rest)
        setTurn((t) => t + 1)
        return true
      } catch (err) {
        onNotify(`评分保存失败：${err instanceof Error ? err.message : String(err)}`, 'bad')
        return false
      } finally {
        busyRef.current = false
        setBusy(false)
      }
    },
    [advanceLocal, launch.syncSrs, onMutate, onNotify]
  )

  const undoLast = useCallback(async () => {
    const stack = undoStackRef.current
    if (!stack.length || busyRef.current) return
    const last = stack[stack.length - 1]
    if (last.undoSrsCardId) {
      busyRef.current = true
      setBusy(true)
      try {
        const res = await window.api.review.undo(last.undoSrsCardId)
        if (!res.ok) {
          onNotify(res.message ?? '没法撤销上一张', 'bad')
          return
        }
        onMutate()
      } catch (err) {
        onNotify(`撤销失败：${err instanceof Error ? err.message : String(err)}`, 'bad')
        return
      } finally {
        busyRef.current = false
        setBusy(false)
      }
    }
    setUndoStack((prev) => prev.slice(0, -1))
    setQueue(last.queue)
    setResolvedIds(new Set(last.resolvedIds))
    setMissedIds(new Set(last.missedIds))
    setAttempts(last.attempts)
    setTurn(last.turn + 1)
  }, [onMutate, onNotify])

  const restartAll = useCallback((onlyMissed: boolean) => {
    const source = onlyMissed
      ? baseItemsRef.current.filter((item) => missedRef.current.has(item.card.id))
      : baseItemsRef.current
    if (!source.length) return
    const nextQueue = [...source]
    if (launch.order === 'random') {
      for (let i = nextQueue.length - 1; i > 0; i -= 1) {
        const j = Math.floor(Math.random() * (i + 1))
        const tmp = nextQueue[i]
        nextQueue[i] = nextQueue[j]
        nextQueue[j] = tmp
      }
    }
    setQueue(nextQueue)
    setResolvedIds(new Set())
    setMissedIds(new Set())
    setAttempts(0)
    setUndoStack([])
    setTurn((t) => t + 1)
  }, [launch.order])

  const handleCardEdited = useCallback(
    (updated: CardCatalogCard) => {
      setEditingItem(null)
      setBaseItems((prev) => prev.map((entry) => patchQueueItem(entry, updated)))
      setQueue((prev) => prev.map((entry) => patchQueueItem(entry, updated)))
      onMutate()
      onNotify('卡片修改已保存', 'ok')
    },
    [onMutate, onNotify]
  )

  const handleCardContentFilled = useCallback(
    (cardId: string, context: string, patch: { contextTranslation?: string; gloss?: string }) => {
      const apply = (entry: ReviewQueueItem): ReviewQueueItem => {
        if (entry.card.id !== cardId || entry.card.context !== context) return entry
        return {
          ...entry,
          card: {
            ...entry.card,
            contextTranslation:
              !entry.card.contextTranslation.trim() && patch.contextTranslation
                ? patch.contextTranslation
                : entry.card.contextTranslation,
            gloss: !entry.card.gloss.trim() && patch.gloss ? patch.gloss : entry.card.gloss
          }
        }
      }
      setBaseItems((prev) => prev.map(apply))
      setQueue((prev) => prev.map(apply))
    },
    []
  )

  const missedCount = missedIds.size
  const firstTryPassed = Math.max(0, baseItems.length - missedCount)
  const wordKey = shortcuts.reviewSpeakWord ? formatBinding(shortcuts.reviewSpeakWord) : null
  const sentenceKey = shortcuts.reviewSpeakSentence
    ? formatBinding(shortcuts.reviewSpeakSentence)
    : null

  return (
    <>
      <div className="review__topbar">
        <div
          className="review__progress"
          role="progressbar"
          aria-label="分组练习进度"
          aria-valuemin={0}
          aria-valuemax={Math.max(uniqueTotal, 1)}
          aria-valuenow={resolvedIds.size}
        >
          <span className="review__progress-fill" style={{ width: `${progressPercent}%` }} />
        </div>

        <div className="review__bar">
          <button
            type="button"
            className="review__action"
            onClick={onExit}
            title="返回全部卡片（Esc）"
          >
            <Icon name="arrow-left" size={14} />
            全部卡片
          </button>
          <span className="review__count" data-practice-count>
            {resolvedIds.size} / {uniqueTotal}
          </span>
          <span className="practice__pill">{launch.title}</span>
          <span className="practice__pill practice__pill--mode">
            {MODE_BADGE[launch.mode]}
          </span>
          <span className="practice__pill practice__pill--quiet">
            {SCOPE_BADGE[launch.status] ?? '当前筛选'}
          </span>
          {launch.syncSrs && (
            <span className="practice__pill practice__pill--sync" title="评分将正式更新今日队列与记忆间隔">
              同步调度
            </span>
          )}
          <div className="review__tools">
            {undoStack.length > 0 && (
              <button
                type="button"
                className="review__action"
                disabled={busy}
                onClick={() => void undoLast()}
                title="撤销上一张（←）"
              >
                <Icon name="arrow-left" size={13} />
                撤销
              </button>
            )}
            {current && (
              <button
                type="button"
                className="review__action"
                disabled={busy}
                onClick={() => setEditingItem(current)}
                title="修改当前卡片"
              >
                <Icon name="pencil" size={13} />
                修改
              </button>
            )}
            <button
              type="button"
              className="review__action"
              disabled={busy}
              onClick={() => restartAll(false)}
              title="重新打乱并重头开始"
            >
              重来
            </button>
          </div>
        </div>
      </div>

      <main className="review__stage">
        <div className="review__stage-body">
          {current ? (
            launch.mode === 'review' ? (
              <ReviewCard
                key={`practice-review:${current.card.id}:${turn}`}
                item={current}
                active={!editingItem}
                busy={busy}
                shortcuts={shortcuts}
                onGrade={submitReviewModeGrade}
                onUndo={() => void undoLast()}
                onEdit={() => setEditingItem(current)}
                onContentFilled={handleCardContentFilled}
                onJumpToBook={onJumpToBook}
                onNotify={(text) => onNotify(text, 'bad')}
              />
            ) : launch.mode === 'speed' ? (
              <SpeedPracticeCard
                key={`practice-speed:${current.card.id}:${turn}`}
                item={current}
                active={!editingItem}
                onDone={(passed) => advanceLocal(passed, true)}
                onUndo={() => void undoLast()}
                onEdit={() => setEditingItem(current)}
                onNotify={(text) => onNotify(text, 'bad')}
              />
            ) : launch.mode === 'listen' ? (
              <ListenPracticeCard
                key={`practice-listen:${current.card.id}:${turn}`}
                item={current}
                active={!editingItem}
                onDone={(passed) => advanceLocal(passed, true)}
                onUndo={() => void undoLast()}
                onEdit={() => setEditingItem(current)}
                onNotify={(text) => onNotify(text, 'bad')}
              />
            ) : (
              <SpellPracticeCard
                key={`practice-spell:${current.card.id}:${turn}`}
                item={current}
                active={!editingItem}
                onDone={(passed) => advanceLocal(passed, true)}
                onUndo={() => void undoLast()}
                onEdit={() => setEditingItem(current)}
                onNotify={(text) => onNotify(text, 'bad')}
              />
            )
          ) : (
            <div className="review__empty">
              <span className="review__empty-icon">
                <Icon name="check" size={22} />
              </span>
              <h2 className="review__empty-title">这一组学完了</h2>
              <p className="review__empty-copy">
                完成「{launch.title}」的 {uniqueTotal} 张卡片（{MODE_BADGE[launch.mode]}
                {launch.syncSrs ? ' · 已同步写入记忆调度' : ' · 本次不改变原有排程'}）。
              </p>
              <div className="review__empty-stats">
                <span>
                  一次记住 <b>{firstTryPassed}</b> 张
                </span>
                <span>
                  强化重练 <b>{missedCount}</b> 张
                </span>
                <span>
                  累计作答 <b>{attempts}</b> 次
                </span>
              </div>
              <div className="review__empty-actions">
                {missedCount > 0 && (
                  <button
                    type="button"
                    className="review__cta"
                    onClick={() => restartAll(true)}
                  >
                    只练本次错词（{missedCount} 张）
                  </button>
                )}
                <button
                  type="button"
                  className={missedCount > 0 ? 'review__cta review__cta--quiet' : 'review__cta'}
                  onClick={() => restartAll(false)}
                >
                  再刷一遍
                </button>
                <button
                  type="button"
                  className="review__cta review__cta--quiet"
                  onClick={onExit}
                >
                  返回全部卡片
                </button>
              </div>
            </div>
          )}
        </div>
      </main>

      <footer className="review__keys" aria-hidden="true">
        {launch.mode === 'spell' ? (
          <span>
            <kbd>Enter</kbd>提交 / 下一张
          </span>
        ) : launch.mode === 'speed' ? (
          <span>
            <kbd>1</kbd>没记住 <kbd>空格</kbd> / <kbd>2</kbd>过了
          </span>
        ) : (
          <span>
            <kbd>1</kbd>不认识 / 选错了 <kbd>空格</kbd>显示 / 下一个词
          </span>
        )}
        {(wordKey || sentenceKey) && (
          <span>
            {wordKey && (
              <>
                <kbd>{wordKey}</kbd>单词发音
              </>
            )}
            {wordKey && sentenceKey && ' '}
            {sentenceKey && (
              <>
                <kbd>{sentenceKey}</kbd>整句发音
              </>
            )}
          </span>
        )}
        <span>
          <kbd>←</kbd>撤销
        </span>
        <span>
          <kbd>Esc</kbd>全部卡片
        </span>
      </footer>

      {editingItem && (
        <CardEditModal
          card={editingItem.card}
          onClose={() => setEditingItem(null)}
          onSaved={handleCardEdited}
        />
      )}
    </>
  )
}
