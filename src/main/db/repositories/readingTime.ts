import { isCrossMidnightSession, localDateKey } from '@core/reading-time'
import type { ReadingSessionRecord } from '@core/reading-time'
import type { BookReadingStats, ReadingDaySummary, ReadingSessionInput } from '@core/types'
import { getDb } from '../connection'

interface DailyAggRow {
  day: string
  duration_seconds: number
  session_count: number
  cross_midnight_count: number
}

/**
 * 写入或更新一次连续阅读分段。
 *
 * 关键规则：跨零点整段算开始那天，因此 `day` 始终按 `startedAt` 的本地自然日生成；
 * 更新冲突时取 MAX，避免心跳与卸载补写乱序导致时长倒退。
 */
export function upsertReadingSession(input: ReadingSessionInput): void {
  const sessionId = typeof input.sessionId === 'string' ? input.sessionId.trim().slice(0, 128) : ''
  const bookId = typeof input.bookId === 'string' ? input.bookId.trim() : ''
  if (!sessionId || !bookId) return

  const startedAt = Number(input.startedAt)
  const endedAt = Number(input.endedAt)
  const durationSeconds = Math.round(Number(input.durationSeconds))
  if (!Number.isFinite(startedAt) || !Number.isFinite(endedAt) || !Number.isFinite(durationSeconds)) {
    return
  }
  if (startedAt <= 0 || durationSeconds < 1) return

  const clampedDuration = Math.min(86400 * 7, durationSeconds)
  const safeEndedAt = Math.max(startedAt, endedAt)
  const day = localDateKey(startedAt)
  const crossMidnight = isCrossMidnightSession(startedAt, safeEndedAt) ? 1 : 0

  // 书已被删除时不因外键报错（卸载补写可能与删除竞态）
  const exists = getDb().prepare('SELECT 1 FROM books WHERE id = ? LIMIT 1').get(bookId)
  if (!exists) return

  getDb()
    .prepare(
      `INSERT INTO reading_sessions (
         id, book_id, day, started_at, ended_at, duration_seconds, cross_midnight
       ) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         ended_at = MAX(reading_sessions.ended_at, excluded.ended_at),
         duration_seconds = MAX(reading_sessions.duration_seconds, excluded.duration_seconds),
         cross_midnight = MAX(reading_sessions.cross_midnight, excluded.cross_midnight)`
    )
    .run(sessionId, bookId, day, startedAt, safeEndedAt, clampedDuration, crossMidnight)
}

/** 某一天（按开始日）的全部阅读分段，给「日」视图按小时分桶用 */
export function listSessionsForDay(bookId: string, day: string): ReadingSessionRecord[] {
  const rows = getDb()
    .prepare(
      `SELECT started_at, ended_at, duration_seconds
         FROM reading_sessions
        WHERE book_id = ? AND day = ? AND duration_seconds > 0`
    )
    .all(bookId, day) as unknown as Array<{
    started_at: number
    ended_at: number
    duration_seconds: number
  }>

  return rows.map((row) => ({
    startedAt: Number(row.started_at),
    endedAt: Number(row.ended_at),
    durationSeconds: Number(row.duration_seconds) || 0
  }))
}

/** 今天（本地自然日）所有书籍的累计阅读秒数（可优化项 #13） */
export function getTodayTotalReadingSeconds(now = Date.now()): number {
  const day = localDateKey(now)
  const row = getDb()
    .prepare(
      `SELECT COALESCE(SUM(duration_seconds), 0) AS total
         FROM reading_sessions
        WHERE day = ? AND duration_seconds > 0`
    )
    .get(day) as { total: number | null } | undefined
  return Number(row?.total) || 0
}

/** 查询单本书的累计阅读时长与按天明细（最近日期在前） */
export function getBookReadingStats(bookId: string): BookReadingStats {
  const rows = getDb()
    .prepare(
      `SELECT day,
              SUM(duration_seconds) AS duration_seconds,
              COUNT(*) AS session_count,
              SUM(cross_midnight) AS cross_midnight_count
         FROM reading_sessions
        WHERE book_id = ? AND duration_seconds > 0
        GROUP BY day
        ORDER BY day DESC`
    )
    .all(bookId) as unknown as DailyAggRow[]

  const daily: ReadingDaySummary[] = rows.map((row) => ({
    day: row.day,
    durationSeconds: Number(row.duration_seconds) || 0,
    sessionCount: Number(row.session_count) || 0,
    crossMidnightCount: Number(row.cross_midnight_count) || 0
  }))

  let totalSeconds = 0
  let sessionCount = 0
  for (const item of daily) {
    totalSeconds += item.durationSeconds
    sessionCount += item.sessionCount
  }

  return {
    bookId,
    totalSeconds,
    activeDays: daily.length,
    sessionCount,
    firstDay: daily.length ? daily[daily.length - 1].day : null,
    lastDay: daily.length ? daily[0].day : null,
    daily
  }
}
