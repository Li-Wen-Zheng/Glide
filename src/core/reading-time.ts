/**
 * 阅读时长统计、跨零点归属与日历热力图纯函数（core/ 层，不依赖 Electron 或 Node）。
 *
 * 规则：
 *   - 单次连续阅读段的全部时长，统一归入「开始阅读那一刻」所在的本地自然日（YYYY-MM-DD）；
 *     例如 23:40 开始、00:25 结束的 45 分钟，整段计入 23:40 那天，不按零点切分。
 */

import type { BookReadingStats, ReadingDaySummary } from './types'

export interface ReadingSessionRecord {
  startedAt: number
  endedAt: number
  durationSeconds: number
}

export interface HeatmapCell {
  day: string
  durationSeconds: number
  sessionCount: number
  crossMidnightCount: number
  level: 0 | 1 | 2 | 3 | 4
  /** 0 = 周一 .. 6 = 周日 */
  weekday: number
  isToday: boolean
}

export interface HeatmapMonthLabel {
  weekIndex: number
  label: string
}

export interface HeatmapGrid {
  year: number
  /** 按周列排列：每列固定 7 行（周一到周日），不属于该年的前后补位格为 null */
  weeks: Array<Array<HeatmapCell | null>>
  monthLabels: HeatmapMonthLabel[]
  totalSeconds: number
  activeDays: number
  maxSeconds: number
}

export interface MonthGrid {
  year: number
  /** 1..12 */
  month: number
  /** 按周列排列：每列固定 7 行（周一到周日），不属于本月的补位格为 null */
  weeks: Array<Array<HeatmapCell | null>>
  totalSeconds: number
  activeDays: number
  maxSeconds: number
}

const WEEKDAY_ZH = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

/** 时间戳 → 本地自然日 YYYY-MM-DD（只读本地年/月/日，不受 UTC 偏移影响） */
export function localDateKey(timestampMs: number): string {
  const date = new Date(timestampMs)
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`
}

/** 这段阅读是否跨过了本地零点（开始与结束不在同一个自然日） */
export function isCrossMidnightSession(startedAt: number, endedAt: number): boolean {
  if (!Number.isFinite(startedAt) || !Number.isFinite(endedAt) || endedAt <= startedAt) return false
  return localDateKey(startedAt) !== localDateKey(endedAt)
}

/** 把任意一组阅读分段按开始当天聚合成累计统计 + 按天列表（倒序） */
export function aggregateReadingSessions(
  bookId: string,
  sessions: ReadonlyArray<ReadingSessionRecord>
): BookReadingStats {
  const byDay = new Map<string, ReadingDaySummary>()
  let totalSeconds = 0
  let sessionCount = 0

  for (const session of sessions) {
    const duration = Math.max(0, Math.round(session.durationSeconds))
    if (!Number.isFinite(duration) || duration <= 0) continue
    if (!Number.isFinite(session.startedAt) || session.startedAt <= 0) continue

    const day = localDateKey(session.startedAt)
    const crossMidnight = isCrossMidnightSession(session.startedAt, session.endedAt) ? 1 : 0

    totalSeconds += duration
    sessionCount += 1

    const existing = byDay.get(day)
    if (existing) {
      existing.durationSeconds += duration
      existing.sessionCount += 1
      existing.crossMidnightCount += crossMidnight
    } else {
      byDay.set(day, {
        day,
        durationSeconds: duration,
        sessionCount: 1,
        crossMidnightCount: crossMidnight
      })
    }
  }

  const daily = Array.from(byDay.values()).sort((a, b) => b.day.localeCompare(a.day))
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

/** 格式化阅读时长（中文友好展示） */
export function formatDurationChinese(totalSeconds: number): string {
  const sec = Math.max(0, Math.round(totalSeconds))
  if (sec <= 0) return '0 分钟'
  if (sec < 60) return `${sec} 秒`

  const hours = Math.floor(sec / 3600)
  const minutes = Math.floor((sec % 3600) / 60)
  const remSeconds = sec % 60

  if (hours > 0) {
    return minutes > 0 ? `${hours} 小时 ${minutes} 分钟` : `${hours} 小时`
  }
  return remSeconds > 0 && minutes < 5 ? `${minutes} 分 ${remSeconds} 秒` : `${minutes} 分钟`
}

/** 格式化日期标签：今天 / 昨天 / YYYY-MM-DD 周几 */
export function formatDayLabel(day: string, nowMs = Date.now()): { title: string; sub: string } {
  const today = localDateKey(nowMs)
  const yesterday = localDateKey(nowMs - 86_400_000)
  const [y, m, d] = day.split('-').map(Number)
  const date = new Date(y, (m || 1) - 1, d || 1)
  const weekday = WEEKDAY_ZH[date.getDay()] ?? ''
  if (day === today) return { title: `${day} · 今天`, sub: weekday }
  if (day === yesterday) return { title: `${day} · 昨天`, sub: weekday }
  return { title: day, sub: weekday }
}

/**
 * 热力图色阶（0..4）：
 *   0：无阅读
 *   1：< 10 分钟（哪怕只读了几十秒也显色，不丢失短时阅读痕迹）
 *   2：10 – 30 分钟
 *   3：30 – 60 分钟
 *   4：≥ 60 分钟
 */
export function heatmapLevelFor(durationSeconds: number): 0 | 1 | 2 | 3 | 4 {
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) return 0
  if (durationSeconds < 600) return 1
  if (durationSeconds < 1800) return 2
  if (durationSeconds < 3600) return 3
  return 4
}

/** 列出可供切换的年份（按升序，永远至少包含当前年） */
export function availableHeatmapYears(
  daily: ReadonlyArray<ReadingDaySummary>,
  currentYear = new Date().getFullYear()
): number[] {
  const years = new Set<number>([currentYear])
  for (const item of daily) {
    const year = Number(item.day.slice(0, 4))
    if (Number.isInteger(year) && year >= 1970 && year <= 2100) years.add(year)
  }
  return Array.from(years).sort((a, b) => a - b)
}

/**
 * 构建某个月的日历网格（周一为每周第一行，周日为最后一行）。
 * 与年视图同一套格子与色阶，只是把范围收窄到一个月，方便下钻到「日」。
 */
export function buildMonthGrid(
  daily: ReadonlyArray<ReadingDaySummary>,
  year: number,
  month: number,
  nowMs = Date.now()
): MonthGrid {
  const byDay = new Map<string, ReadingDaySummary>()
  for (const item of daily) {
    byDay.set(item.day, item)
  }

  const todayKey = localDateKey(nowMs)
  const daysInMonth = new Date(year, month, 0).getDate()
  // JS getDay(): 周日=0..周六=6 → 转成 周一=0..周日=6
  const startWeekday = (new Date(year, month - 1, 1).getDay() + 6) % 7

  const weeks: Array<Array<HeatmapCell | null>> = []
  let currentWeek: Array<HeatmapCell | null> = Array.from({ length: startWeekday }, () => null)
  let totalSeconds = 0
  let activeDays = 0
  let maxSeconds = 0

  for (let d = 1; d <= daysInMonth; d += 1) {
    const key = `${year}-${pad2(month)}-${pad2(d)}`
    const summary = byDay.get(key)
    const durationSeconds = summary?.durationSeconds ?? 0

    if (durationSeconds > 0) {
      totalSeconds += durationSeconds
      activeDays += 1
      if (durationSeconds > maxSeconds) maxSeconds = durationSeconds
    }

    currentWeek.push({
      day: key,
      durationSeconds,
      sessionCount: summary?.sessionCount ?? 0,
      crossMidnightCount: summary?.crossMidnightCount ?? 0,
      level: heatmapLevelFor(durationSeconds),
      weekday: (new Date(year, month - 1, d).getDay() + 6) % 7,
      isToday: key === todayKey
    })

    if (currentWeek.length === 7) {
      weeks.push(currentWeek)
      currentWeek = []
    }
  }

  if (currentWeek.length > 0) {
    while (currentWeek.length < 7) currentWeek.push(null)
    weeks.push(currentWeek)
  }

  return { year, month, weeks, totalSeconds, activeDays, maxSeconds }
}

/**
 * 把某一天的阅读时长按小时分桶（返回 24 项，单位秒，0 点在前）。
 *
 * 只统计「开始于当天」的分段，与按天统计同口径：跨零点那部分不拆到次日，
 * 而是并入当晚 23:00–24:00 那一格，保证 24 格加起来等于当天总时长。
 */
export function buildDayHourlyBuckets(
  sessions: ReadonlyArray<ReadingSessionRecord>,
  day: string
): number[] {
  const buckets = new Array<number>(24).fill(0)

  for (const session of sessions) {
    const duration = Math.max(0, Math.round(session.durationSeconds))
    if (!Number.isFinite(duration) || duration <= 0) continue
    if (!Number.isFinite(session.startedAt) || session.startedAt <= 0) continue
    if (localDateKey(session.startedAt) !== day) continue

    const end = session.startedAt + duration * 1000
    let cursor = session.startedAt
    while (cursor < end) {
      const at = new Date(cursor)
      const hour = at.getHours()
      const nextHour = new Date(at.getFullYear(), at.getMonth(), at.getDate(), hour + 1).getTime()
      const chunkEnd = Math.min(end, nextHour)
      // 越过零点之后的部分一律记到当晚最后一格
      const index = localDateKey(cursor) === day ? hour : 23
      buckets[index] += (chunkEnd - cursor) / 1000
      cursor = chunkEnd
    }
  }

  return buckets.map((value) => Math.round(value))
}

/**
 * 构建整年日历热力图网格（周一为每周第一行，周日为最后一行）。
 * 全部按本地日历构建，绝不混用 UTC。
 */
export function buildHeatmapGrid(
  daily: ReadonlyArray<ReadingDaySummary>,
  year: number,
  nowMs = Date.now()
): HeatmapGrid {
  const byDay = new Map<string, ReadingDaySummary>()
  for (const item of daily) {
    byDay.set(item.day, item)
  }

  const todayKey = localDateKey(nowMs)
  const firstOfYear = new Date(year, 0, 1)
  const lastOfYear = new Date(year, 11, 31)
  // JS getDay(): 周日=0..周六=6 → 转成 周一=0..周日=6
  const startWeekday = (firstOfYear.getDay() + 6) % 7

  const weeks: Array<Array<HeatmapCell | null>> = []
  const monthLabels: HeatmapMonthLabel[] = []
  let currentWeek: Array<HeatmapCell | null> = Array.from({ length: startWeekday }, () => null)

  let totalSeconds = 0
  let activeDays = 0
  let maxSeconds = 0
  let lastMonthLabeledWeek = -3

  for (
    let cursor = new Date(year, 0, 1);
    cursor <= lastOfYear;
    cursor = new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate() + 1)
  ) {
    const m = cursor.getMonth() + 1
    const d = cursor.getDate()
    const key = `${year}-${pad2(m)}-${pad2(d)}`
    const weekday = (cursor.getDay() + 6) % 7
    const summary = byDay.get(key)
    const durationSeconds = summary?.durationSeconds ?? 0

    if (durationSeconds > 0) {
      totalSeconds += durationSeconds
      activeDays += 1
      if (durationSeconds > maxSeconds) maxSeconds = durationSeconds
    }

    const weekIndex = weeks.length
    if (d === 1 && weekIndex - lastMonthLabeledWeek >= 2) {
      monthLabels.push({ weekIndex, label: `${m}月` })
      lastMonthLabeledWeek = weekIndex
    }

    currentWeek.push({
      day: key,
      durationSeconds,
      sessionCount: summary?.sessionCount ?? 0,
      crossMidnightCount: summary?.crossMidnightCount ?? 0,
      level: heatmapLevelFor(durationSeconds),
      weekday,
      isToday: key === todayKey
    })

    if (currentWeek.length === 7) {
      weeks.push(currentWeek)
      currentWeek = []
    }
  }

  if (currentWeek.length > 0) {
    while (currentWeek.length < 7) currentWeek.push(null)
    weeks.push(currentWeek)
  }

  return {
    year,
    weeks,
    monthLabels,
    totalSeconds,
    activeDays,
    maxSeconds
  }
}
