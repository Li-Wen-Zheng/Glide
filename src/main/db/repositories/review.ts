import type { ReviewStats, VocabWord } from '@core/types'
import { getDb } from '../connection'
import { mapWordRow } from './vocab'
import type { VocabRow } from './vocab'

export interface CardRow {
  word_id: string
  due_at: number
  stability: number
  difficulty: number
  scheduled_days: number
  learning_steps: number
  reps: number
  lapses: number
  state: number
  last_review_at: number | null
}

const DAY_MS = 24 * 60 * 60 * 1000

function startOfToday(now = new Date()): number {
  const d = new Date(now)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

const endOfToday = (now = new Date()): number => startOfToday(now) + DAY_MS
const endOfTomorrow = (now = new Date()): number => endOfToday(now) + DAY_MS

/** 新词入库时顺手建一张复习卡，due 就是现在，所以立刻进入今日队列 */
export function ensureCard(wordId: string, dueAt = Date.now()): void {
  getDb()
    .prepare(
      `INSERT INTO vocab_reviews (word_id, due_at) VALUES (?, ?)
       ON CONFLICT(word_id) DO NOTHING`
    )
    .run(wordId, dueAt)
}

export function getCard(wordId: string): CardRow | null {
  const row = getDb()
    .prepare('SELECT * FROM vocab_reviews WHERE word_id = ?')
    .get(wordId) as unknown as CardRow | undefined
  return row ?? null
}

export interface CardUpdate {
  due: Date
  stability: number
  difficulty: number
  scheduled_days: number
  learning_steps: number
  reps: number
  lapses: number
  state: number
  last_review?: Date
}

export function saveCard(wordId: string, card: CardUpdate): void {
  getDb()
    .prepare(
      `UPDATE vocab_reviews SET
         due_at = ?, stability = ?, difficulty = ?, scheduled_days = ?,
         learning_steps = ?, reps = ?, lapses = ?, state = ?, last_review_at = ?
       WHERE word_id = ?`
    )
    .run(
      card.due.getTime(),
      card.stability,
      card.difficulty,
      card.scheduled_days,
      card.learning_steps,
      card.reps,
      card.lapses,
      card.state,
      card.last_review ? card.last_review.getTime() : null,
      wordId
    )
}

/** 今日队列：到期时间在今天结束之前的一律算"该复习" */
export function listDue(limit = 50, now = new Date()): VocabWord[] {
  const rows = getDb()
    .prepare(
      `SELECT w.*, r.due_at, r.state, r.reps
         FROM vocab_reviews r
         JOIN vocab_words w ON w.id = r.word_id
        WHERE r.due_at < ?
        ORDER BY r.due_at ASC
        LIMIT ?`
    )
    .all(endOfToday(now), limit) as unknown as VocabRow[]
  return rows.map(mapWordRow)
}

export function logReview(
  wordId: string,
  rating: number,
  state: number,
  dueAt: number,
  reviewedAt: number
): void {
  getDb()
    .prepare(
      `INSERT INTO review_logs (word_id, rating, state, due_at, reviewed_at)
       VALUES (?, ?, ?, ?, ?)`
    )
    .run(wordId, rating, state, dueAt, reviewedAt)
}

export function stats(now = new Date()): ReviewStats {
  const db = getDb()
  const one = (sql: string, ...params: unknown[]): number =>
    (db.prepare(sql).get(...(params as never[])) as { n: number }).n

  return {
    total: one('SELECT COUNT(*) AS n FROM vocab_words'),
    dueToday: one('SELECT COUNT(*) AS n FROM vocab_reviews WHERE due_at < ?', endOfToday(now)),
    dueTomorrow: one(
      'SELECT COUNT(*) AS n FROM vocab_reviews WHERE due_at >= ? AND due_at < ?',
      endOfToday(now),
      endOfTomorrow(now)
    ),
    learned: one('SELECT COUNT(*) AS n FROM vocab_reviews WHERE state >= 2'),
    reviewedToday: one('SELECT COUNT(*) AS n FROM review_logs WHERE reviewed_at >= ?', startOfToday(now))
  }
}
