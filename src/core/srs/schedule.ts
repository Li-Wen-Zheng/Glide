/**
 * FSRS 调度封装（docs/15 §8）。
 *
 * 为什么锁 ts-fsrs@5.x：v6 的 engines 是 node >= 24，而本项目 engines 是 >= 22、
 * 开发机是 Node 22，装 v6 每次 npm install 都会 EBADENGINE 警告；实测 5.4.2 与 6.0.1
 * 在同参数下调度结果完全一致（见 docs/11 ADR）。rollback / repeat 都是现成的。
 *
 * DB 字段与 ts-fsrs Card 的对应（cards_srs 没有 elapsed_days / scheduled_days 列）：
 *   - learning_steps ↔ step（主队列存 FSRS 步号；精读队列存阶梯档，一列两用，一卡只在一个队列）
 *   - scheduled_days 由 (due - last_review) 推出，elapsed_days 由 (now - last_review) 推出
 *   - stability_fast 是 FSRS-7 快分量，ts-fsrs 5.x 尚未实现，落库留 NULL（列先占位）
 */
import { FSRS, State, generatorParameters } from 'ts-fsrs'
import type { Card as FsrsCard, Grade as FsrsGrade } from 'ts-fsrs'
import { DAILY_PASS_SCORE, effectiveDailyScore, localDateKey, nextDailyScore } from './grade.ts'
import type { Grade } from './grade.ts'

const DAY_MS = 86400000

let fsrs: FSRS | null = null

function engine(): FSRS {
  if (!fsrs) {
    fsrs = new FSRS(
      generatorParameters({
        enable_fuzz: false,
        // docs/15 §8.1：learning steps 1m / 10m，当天走完
        learning_steps: ['1m', '10m'],
        relearning_steps: ['10m']
      })
    )
  }
  return fsrs
}

/** cards_srs 表里的一行（调度相关列） */
export interface SrsState {
  state: number
  due: number
  stability: number | null
  difficulty: number | null
  reps: number
  lapses: number
  /** 主队列 = FSRS learning_steps 下标；精读队列 = 阶梯档 0..3 */
  step: number
  mastered: number
  lastReview: number | null
  /** 今日累计通过分（达到 DAILY_PASS_SCORE 当天方不再复习） */
  dailyScore?: number
  /** 今日分对应的本地日期（YYYY-MM-DD） */
  dailyDate?: string | null
}

/** 撤销快照：card_reviews.before_state 存的就是这个（§6「误按必须能救」） */
export interface SrsSnapshot {
  state: number
  due: number
  stability: number | null
  difficulty: number | null
  reps: number
  lapses: number
  step: number
  mastered: number
  lastReview: number | null
  dailyScore?: number
  dailyDate?: string | null
}

export function snapshotOf(s: SrsState): SrsSnapshot {
  return {
    state: s.state,
    due: s.due,
    stability: s.stability,
    difficulty: s.difficulty,
    reps: s.reps,
    lapses: s.lapses,
    step: s.step,
    mastered: s.mastered,
    lastReview: s.lastReview,
    dailyScore: s.dailyScore ?? 0,
    dailyDate: s.dailyDate ?? null
  }
}

function toFsrsCard(s: SrsState, now: number): FsrsCard {
  const last = s.lastReview ?? s.due
  const scheduledDays = Math.max(0, Math.round((s.due - last) / DAY_MS))
  const elapsedDays = Math.max(0, (now - last) / DAY_MS)
  return {
    due: new Date(s.due),
    stability: s.stability ?? 0,
    difficulty: s.difficulty ?? 0,
    elapsed_days: elapsedDays,
    scheduled_days: scheduledDays,
    reps: s.reps,
    lapses: s.lapses,
    learning_steps: s.step,
    state: s.state as FsrsCard['state'],
    last_review: s.lastReview ? new Date(s.lastReview) : undefined
  }
}

function fromFsrsCard(
  card: FsrsCard,
  mastered: number,
  dailyScore = 0,
  dailyDate: string | null = null
): SrsState {
  return {
    state: card.state as number,
    due: card.due.getTime(),
    stability: card.stability,
    difficulty: card.difficulty,
    reps: card.reps,
    lapses: card.lapses,
    step: card.learning_steps ?? 0,
    mastered,
    lastReview: card.last_review ? new Date(card.last_review).getTime() : null,
    dailyScore,
    dailyDate
  }
}

export interface ScheduleResult {
  next: SrsState
  /** 本次调度的间隔天数（写进 card_reviews.interval_after） */
  intervalDays: number
  stabilityBefore: number | null
  stabilityAfter: number | null
}

export interface MainScheduleResult extends ScheduleResult {
  /** 本次是否达到今日分数线（false = 当天后续仍要继续复习） */
  passedToday: boolean
}

function startOfTomorrow(now: number): number {
  const d = new Date(now)
  d.setHours(24, 0, 0, 0)
  return d.getTime()
}

/** 走一次 FSRS：raw 评分已经过 resolveGrade 映射 */
export function scheduleReview(
  current: SrsState,
  grade: Grade,
  now: number
): ScheduleResult {
  const card = toFsrsCard(current, now)
  const result = engine().repeat(card, new Date(now))[grade as FsrsGrade]
  return {
    next: fromFsrsCard(result.card, current.mastered, current.dailyScore ?? 0, current.dailyDate ?? null),
    intervalDays: result.card.scheduled_days ?? 0,
    stabilityBefore: current.stability,
    stabilityAfter: result.card.stability
  }
}

/**
 * 主队列评分（FSRS + 每日分数线）：
 *   - Again(1)：今日分清零，留在当天继续复习；
 *   - Hard(2) / Good(3) / 未过线的 Easy(4)：累计今日分但未达 DAILY_PASS_SCORE，
 *     保持 FSRS 长期状态不变、due 留在 now（当天后续反复出现）；
 *   - 过线（nextScore >= DAILY_PASS_SCORE）：推进一次 FSRS，并保证下次到期至少在明天。
 */
export function scheduleMainReview(
  current: SrsState,
  grade: Grade,
  now: number
): MainScheduleResult {
  const today = localDateKey(now)
  const prevScore = effectiveDailyScore(current.dailyScore, current.dailyDate, now)
  const nextScore = nextDailyScore(prevScore, grade)
  const passedToday = nextScore >= DAILY_PASS_SCORE

  if (grade === 1) {
    const alreadyLapsedToday =
      current.dailyDate === today &&
      (current.state === State.Learning || current.state === State.Relearning) &&
      current.reps > 0
    if (alreadyLapsedToday) {
      return {
        passedToday: false,
        next: {
          ...current,
          due: now,
          step: 0,
          dailyScore: 0,
          dailyDate: today,
          lastReview: now
        },
        intervalDays: 0,
        stabilityBefore: current.stability,
        stabilityAfter: current.stability
      }
    }
    const res = scheduleReview(current, 1, now)
    return {
      passedToday: false,
      next: {
        ...res.next,
        due: now,
        dailyScore: 0,
        dailyDate: today
      },
      intervalDays: 0,
      stabilityBefore: res.stabilityBefore,
      stabilityAfter: res.stabilityAfter
    }
  }

  if (!passedToday) {
    return {
      passedToday: false,
      next: {
        ...current,
        due: now,
        dailyScore: nextScore,
        dailyDate: today
      },
      intervalDays: 0,
      stabilityBefore: current.stability,
      stabilityAfter: current.stability
    }
  }

  let res = scheduleReview(current, grade, now)
  const tomorrow = startOfTomorrow(now)
  if (
    res.next.due < tomorrow ||
    res.next.state === State.Learning ||
    res.next.state === State.Relearning
  ) {
    const stepped =
      res.next.state === State.Learning
        ? scheduleReview({ ...res.next, step: 1 }, Math.max(grade, 3) as Grade, now)
        : res.next.state === State.Relearning
          ? scheduleReview(res.next, Math.max(grade, 3) as Grade, now)
          : res
    const minDue = Math.max(stepped.next.due, tomorrow)
    const days = Math.max(1, Math.round((minDue - now) / DAY_MS))
    res = {
      ...stepped,
      next: {
        ...stepped.next,
        state: State.Review as number,
        step: 0,
        due: minDue
      },
      intervalDays: days
    }
  }

  const finalDays = Math.max(1, res.intervalDays, Math.round((res.next.due - now) / DAY_MS))
  return {
    passedToday: true,
    next: {
      ...res.next,
      dailyScore: nextScore,
      dailyDate: today
    },
    intervalDays: finalDays,
    stabilityBefore: res.stabilityBefore,
    stabilityAfter: res.stabilityAfter
  }
}

/**
 * 按钮上显示的间隔预览（§6「认识 · 12 天」）：
 * 未过今日分数线前显示 0（界面展示「今天」），过线的一步展示真实下一间隔天数。
 */
export function previewIntervals(
  current: SrsState,
  now: number
): Record<1 | 2 | 3, number> {
  return {
    1: scheduleMainReview(current, 1, now).intervalDays,
    2: scheduleMainReview(current, 2, now).intervalDays,
    3: scheduleMainReview(current, 3, now).intervalDays
  }
}

/**
 * 撤销上一张（§6）：把 cards_srs 恢复到 review 前的快照。
 * 不走 ts-fsrs 的 revlog 重放——before_state 是整行快照，恢复是确定性的。
 */
export function restoreSnapshot(snapshot: SrsSnapshot): SrsState {
  return { ...snapshot }
}

/** 空卡的初始调度状态（入队时写库用：单词/词组与句子卡均设为 due = now，加入后当天即可复习） */
export function initialSrs(_queue: 'main' | 'sentence', now: number): SrsState {
  return {
    state: State.New,
    due: now,
    stability: null,
    difficulty: null,
    reps: 0,
    lapses: 0,
    step: 0,
    mastered: 0,
    lastReview: null,
    dailyScore: 0,
    dailyDate: null
  }
}

/** 毕业判定（§8.3）：连续 3 次 Good 及以上且 stability > 60 */
export function shouldMaster(stability: number | null, recentGrades: number[]): boolean {
  if ((stability ?? 0) <= 60) return false
  const streak = recentGrades.slice(-3)
  return streak.length === 3 && streak.every((g) => g >= 3)
}

