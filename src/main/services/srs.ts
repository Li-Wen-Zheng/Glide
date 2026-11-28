import { createEmptyCard, fsrs, generatorParameters, Rating } from 'ts-fsrs'
import type { ReviewGradeResult, ReviewRating } from '@core/types'
import * as reviewRepo from '../db/repositories/review'

/**
 * FSRS 调度封装。
 *
 * 只暴露两个动作：给新词建卡、按评分推进。算法细节交给 ts-fsrs，
 * 上层（IPC / 界面）不应该知道 stability、difficulty 这些概念。
 */
type FsrsCard = ReturnType<typeof createEmptyCard>

const scheduler = fsrs(
  generatorParameters({
    // 抖一点间隔，避免所有卡堆在同一天到期
    enable_fuzz: true,
    // 学习阶段用分钟级间隔，符合"当天反复看几次"的习惯
    enable_short_term: true
  })
)

export function createCard(wordId: string, now = new Date()): void {
  const card = createEmptyCard(now)
  reviewRepo.ensureCard(wordId, card.due.getTime())
}

export function grade(wordId: string, rating: ReviewRating, now = new Date()): ReviewGradeResult {
  const row = reviewRepo.getCard(wordId)
  if (!row) throw new Error('这条收藏还没有复习卡片')

  const card: FsrsCard = {
    due: new Date(row.due_at),
    stability: row.stability,
    difficulty: row.difficulty,
    scheduled_days: row.scheduled_days,
    learning_steps: row.learning_steps,
    reps: row.reps,
    lapses: row.lapses,
    state: row.state as FsrsCard['state'],
    last_review: row.last_review_at ? new Date(row.last_review_at) : undefined
  }

  // ts-fsrs 的 Rating 枚举还包含 Manual=0，而 next() 只接受 1–4 的评分
  const { card: next } = scheduler.next(card, now, rating as unknown as Parameters<typeof scheduler.next>[2])

  reviewRepo.saveCard(wordId, {
    due: next.due,
    stability: next.stability,
    difficulty: next.difficulty,
    scheduled_days: next.scheduled_days,
    learning_steps: next.learning_steps,
    reps: next.reps,
    lapses: next.lapses,
    state: next.state as unknown as number,
    last_review: next.last_review
  })
  reviewRepo.logReview(wordId, rating, next.state as unknown as number, next.due.getTime(), now.getTime())

  return {
    wordId,
    dueAt: next.due.getTime(),
    state: next.state as unknown as number,
    scheduledDays: next.scheduled_days
  }
}
