/**
 * 每日队列组装（docs/15 §8.2）——纯函数，输入是已按 SQL 取出的到期行。
 *
 * 四条规则：
 *   1. 取到期卡（due <= now、未毕业）；
 *   2. 超预算 → 只取预算内，其余顺延明天（不压缩预算、不合并、不加班）；
 *   3. 今日新建、learning 未走完的卡 → 插队最前（分钟级，必须当天完成）；
 *   4. 精读队列单独取，不占主预算，每天最多 SENTENCE_DAILY_CAP 句。
 */

/** 每日预算（分钟），超时顺延——永不加班 */
export const DEFAULT_BUDGET_MINUTES = 15
/** 预估单卡用时：预算换算成卡片上限用（实测 8–12s，留一点余量） */
export const DEFAULT_SECONDS_PER_CARD = 10
/** 精读队列每日上限（§7） */
export const SENTENCE_DAILY_CAP = 3

/**
 * 复习队列出词顺序：
 *   - added-desc：最新加入优先（默认——阅读时刚收的词先练，避免被老词库压住）
 *   - added-asc ：最早加入优先
 *   - random    ：随机打乱（每次进入重排）
 *   - alpha     ：字母顺序 A–Z
 *   - due       ：记忆调度优先（stability ASC, due ASC）
 */
export const REVIEW_ORDERS = ['added-desc', 'added-asc', 'random', 'alpha', 'due'] as const
export type ReviewOrder = (typeof REVIEW_ORDERS)[number]
export const DEFAULT_REVIEW_ORDER: ReviewOrder = 'added-desc'

export function isReviewOrder(value: unknown): value is ReviewOrder {
  return typeof value === 'string' && (REVIEW_ORDERS as readonly string[]).includes(value)
}

/** 队列行：卡片内容 + 调度状态的合并视图（repository 拼好再传进来） */
export interface QueueRow {
  cardId: string
  kind: 'word' | 'phrase' | 'sentence'
  state: number
  due: number
  stability: number | null
  createdAt: number
  /** 词条原文（字母顺序排序用） */
  surface?: string
  /** 插入序号（SQLite rowid）：同毫秒批量导入时用来稳定区分先后 */
  seq?: number
}

export interface AssembleOptions {
  /** 预算（分钟） */
  budgetMinutes?: number
  /** 单卡预估秒数 */
  secondsPerCard?: number
  /** 当前时刻 */
  now: number
  /** 出词排序方式；不传时保持历史纯函数口径（stability ASC, due ASC） */
  order?: ReviewOrder
  /** 随机顺序时的随机数源（测试可注入固定种子） */
  rng?: () => number
}

export interface AssembleResult {
  rows: QueueRow[]
  /** 预算装不下、顺延明天的张数 */
  spilled: number
  /** 本次队列的卡片上限（= 预算 ÷ 单卡预估） */
  limit: number
}

/** 预算 → 卡片上限。至少 1 张，避免 0 预算把队列彻底堵死 */
export function budgetLimit(budgetMinutes: number, secondsPerCard: number): number {
  if (!Number.isFinite(budgetMinutes) || budgetMinutes <= 0) return 1
  if (!Number.isFinite(secondsPerCard) || secondsPerCard <= 0) return 1
  return Math.max(1, Math.floor((budgetMinutes * 60) / secondsPerCard))
}

function isLearningToday(row: QueueRow, now: number): boolean {
  if (row.state !== 1) return false
  const startOfDay = new Date(now)
  startOfDay.setHours(0, 0, 0, 0)
  return row.createdAt >= startOfDay.getTime()
}

function shuffleInPlace<T>(items: T[], rng: () => number): void {
  for (let i = items.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1))
    const tmp = items[i]
    items[i] = items[j]
    items[j] = tmp
  }
}

export function sortQueueRows(
  rows: QueueRow[],
  order: ReviewOrder,
  rng: () => number = Math.random
): void {
  if (order === 'random') {
    shuffleInPlace(rows, rng)
    return
  }
  if (order === 'added-desc') {
    rows.sort((a, b) => b.createdAt - a.createdAt || (b.seq ?? 0) - (a.seq ?? 0) || a.due - b.due)
    return
  }
  if (order === 'added-asc') {
    rows.sort((a, b) => a.createdAt - b.createdAt || (a.seq ?? 0) - (b.seq ?? 0) || a.due - b.due)
    return
  }
  if (order === 'alpha') {
    rows.sort((a, b) => {
      const sa = (a.surface ?? '').trim().toLowerCase()
      const sb = (b.surface ?? '').trim().toLowerCase()
      if (sa !== sb) return sa.localeCompare(sb, 'en', { sensitivity: 'base' })
      return b.createdAt - a.createdAt || a.due - b.due
    })
    return
  }
  rows.sort((a, b) => {
    const sa = a.stability ?? 0
    const sb = b.stability ?? 0
    if (sa !== sb) return sa - sb
    return a.due - b.due
  })
}

/**
 * 主队列组装：learning 今日卡最前（按 due），其余按所选顺序排列（默认业务层传 added-desc），
 * 再按预算截断，剩下的全部顺延。
 */
export function assembleMainQueue(rows: QueueRow[], opts: AssembleOptions): AssembleResult {
  const budgetMinutes = opts.budgetMinutes ?? DEFAULT_BUDGET_MINUTES
  const secondsPerCard = opts.secondsPerCard ?? DEFAULT_SECONDS_PER_CARD
  const limit = budgetLimit(budgetMinutes, secondsPerCard)
  const order: ReviewOrder = opts.order ?? 'due'
  const rng = opts.rng ?? Math.random

  const learning: QueueRow[] = []
  const rest: QueueRow[] = []
  for (const row of rows) {
    if (row.due > opts.now) continue
    if (isLearningToday(row, opts.now)) learning.push(row)
    else rest.push(row)
  }
  learning.sort((a, b) => a.due - b.due)
  sortQueueRows(rest, order, rng)

  const ordered = [...learning, ...rest]
  const kept = ordered.slice(0, limit)
  return { rows: kept, spilled: ordered.length - kept.length, limit }
}

/**
 * 精读队列组装：不占主预算，按所选顺序或 due 顺序取，每天最多 cap 句。
 * 句子卡绝不进 FSRS 主队列（§7）——它们从各自的 SQL 来，这里只做限量。
 */
export function assembleSentenceQueue(
  rows: QueueRow[],
  opts: { now: number; cap?: number; order?: ReviewOrder; rng?: () => number }
): AssembleResult {
  const cap = opts.cap ?? SENTENCE_DAILY_CAP
  const due = rows.filter((r) => r.due <= opts.now)
  if (opts.order && opts.order !== 'due') {
    sortQueueRows(due, opts.order, opts.rng ?? Math.random)
  } else {
    due.sort((a, b) => a.due - b.due)
  }
  const kept = due.slice(0, cap)
  return { rows: kept, spilled: due.length - kept.length, limit: cap }
}
