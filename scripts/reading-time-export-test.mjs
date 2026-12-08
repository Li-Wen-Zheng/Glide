#!/usr/bin/env node
/**
 * 阅读时长统计、跨零点归属、日历热力图与 Markdown 导出纯单元测试。
 *
 * 运行：node --experimental-strip-types scripts/reading-time-export-test.mjs
 */

import assert from 'node:assert/strict'
import {
  aggregateReadingSessions,
  availableHeatmapYears,
  buildDayHourlyBuckets,
  buildHeatmapGrid,
  buildMonthGrid,
  formatDayLabel,
  formatDurationChinese,
  heatmapLevelFor,
  isCrossMidnightSession,
  localDateKey
} from '../src/core/reading-time.ts'
import {
  allocateUniqueFileNames,
  buildBookExportMarkdown,
  safeExportFileName
} from '../src/core/export/markdown.ts'

let passed = 0
const failures = []

function check(name, fn) {
  try {
    fn()
    passed += 1
    console.log(`  PASS  ${name}`)
  } catch (error) {
    failures.push({ name, error })
    console.log(`  FAIL  ${name}`)
    const detail = error instanceof Error ? error.message : String(error)
    console.log(`        ${detail.split('\n').join('\n        ')}`)
  }
}

check('localDateKey 与 isCrossMidnightSession 使用本地自然日', () => {
  const beforeMidnight = new Date(2026, 11, 3, 23, 50, 0).getTime()
  const afterMidnight = new Date(2026, 11, 4, 0, 25, 0).getTime()
  const sameDayEnd = new Date(2026, 11, 3, 23, 59, 0).getTime()

  assert.equal(localDateKey(beforeMidnight), '2026-12-03')
  assert.equal(localDateKey(afterMidnight), '2026-12-04')
  assert.equal(isCrossMidnightSession(beforeMidnight, afterMidnight), true)
  assert.equal(isCrossMidnightSession(beforeMidnight, sameDayEnd), false)
})

check('跨零点连续阅读整段归入开始那天，不拆分到次日', () => {
  const crossStart = new Date(2026, 11, 3, 23, 45, 0).getTime()
  const crossEnd = new Date(2026, 11, 4, 0, 35, 0).getTime() // 50 分钟
  const prevStart = new Date(2026, 11, 1, 20, 0, 0).getTime()
  const prevEnd = new Date(2026, 11, 1, 20, 15, 0).getTime() // 15 分钟

  const stats = aggregateReadingSessions('book-1', [
    { startedAt: crossStart, endedAt: crossEnd, durationSeconds: 3000 },
    { startedAt: prevStart, endedAt: prevEnd, durationSeconds: 900 }
  ])

  assert.equal(stats.totalSeconds, 3900)
  assert.equal(stats.activeDays, 2)
  assert.equal(stats.sessionCount, 2)
  assert.equal(stats.firstDay, '2026-12-01')
  assert.equal(stats.lastDay, '2026-12-03')
  assert.deepEqual(stats.daily, [
    {
      day: '2026-12-03',
      durationSeconds: 3000,
      sessionCount: 1,
      crossMidnightCount: 1
    },
    {
      day: '2026-12-01',
      durationSeconds: 900,
      sessionCount: 1,
      crossMidnightCount: 0
    }
  ])
  // 次日 2026-12-04 不该被分出条目
  assert.equal(stats.daily.some((d) => d.day === '2026-12-04'), false)
})

check('日历热力图按本地星期与月份正确铺格并计算等级', () => {
  assert.equal(heatmapLevelFor(0), 0)
  assert.equal(heatmapLevelFor(120), 1)
  assert.equal(heatmapLevelFor(900), 2)
  assert.equal(heatmapLevelFor(2400), 3)
  assert.equal(heatmapLevelFor(4200), 4)

  const daily = [
    { day: '2026-12-03', durationSeconds: 3000, sessionCount: 1, crossMidnightCount: 1 },
    { day: '2026-01-01', durationSeconds: 4500, sessionCount: 2, crossMidnightCount: 0 }
  ]
  const years = availableHeatmapYears(daily, 2026)
  assert.deepEqual(years, [2026])

  const grid = buildHeatmapGrid(daily, 2026, new Date(2026, 11, 4, 12, 0, 0).getTime())
  assert.equal(grid.year, 2026)
  assert.ok(grid.weeks.length >= 52 && grid.weeks.length <= 54)
  assert.equal(grid.totalSeconds, 7500)
  assert.equal(grid.activeDays, 2)
  const cells = grid.weeks.flat().filter(Boolean)
  assert.equal(cells.length, 365)
  const dec03 = cells.find((c) => c.day === '2026-12-03')
  const dec04 = cells.find((c) => c.day === '2026-12-04')
  assert.equal(dec03?.level, 3)
  assert.equal(dec03?.crossMidnightCount, 1)
  assert.equal(dec04?.level, 0)
  assert.equal(dec04?.isToday, true)
})

check('月视图按周铺格，只收当月并沿用同一套色阶', () => {
  const daily = [
    { day: '2026-12-03', durationSeconds: 3000, sessionCount: 1, crossMidnightCount: 1 },
    { day: '2026-11-30', durationSeconds: 4500, sessionCount: 2, crossMidnightCount: 0 }
  ]
  const grid = buildMonthGrid(daily, 2026, 12, new Date(2026, 11, 4, 12, 0, 0).getTime())

  // 2026-12-01 是周二：周一为首行时，第一周前面补 1 个空格；12 月 31 天 → 共 5 周
  assert.equal(grid.weeks.length, 5)
  assert.equal(grid.weeks[0][0], null)
  assert.equal(grid.weeks[0][1]?.day, '2026-12-01')
  assert.equal(grid.weeks[4][3]?.day, '2026-12-31')
  assert.equal(grid.weeks[4][4], null)

  const cells = grid.weeks.flat().filter(Boolean)
  assert.equal(cells.length, 31)
  assert.equal(grid.totalSeconds, 3000)
  assert.equal(grid.activeDays, 1)
  assert.equal(cells.find((c) => c.day === '2026-12-03')?.level, 3)
  assert.equal(cells.find((c) => c.day === '2026-12-04')?.isToday, true)
  assert.equal(cells.some((c) => c.day === '2026-11-30'), false)
})

check('日视图按小时分桶，跨零点溢出并入 23 点那一格', () => {
  const crossStart = new Date(2026, 11, 3, 23, 45, 0).getTime()
  const crossEnd = new Date(2026, 11, 4, 0, 35, 0).getTime() // 50 分钟
  const morning = new Date(2026, 11, 3, 9, 30, 0).getTime()
  const boundary = new Date(2026, 11, 3, 10, 50, 0).getTime() // 跨 11 点
  const otherDay = new Date(2026, 11, 2, 20, 0, 0).getTime()

  const buckets = buildDayHourlyBuckets(
    [
      { startedAt: crossStart, endedAt: crossEnd, durationSeconds: 3000 },
      { startedAt: morning, endedAt: morning + 1800_000, durationSeconds: 1800 },
      { startedAt: boundary, endedAt: boundary + 1200_000, durationSeconds: 1200 },
      { startedAt: otherDay, endedAt: otherDay + 600_000, durationSeconds: 600 }
    ],
    '2026-12-03'
  )

  assert.equal(buckets.length, 24)
  assert.equal(buckets[9], 1800)
  assert.equal(buckets[10], 600)
  assert.equal(buckets[11], 600)
  // 23:45 起读的 50 分钟整段留在当天，全部落在最后一格
  assert.equal(buckets[23], 3000)
  assert.equal(
    buckets.reduce((sum, value) => sum + value, 0),
    6000
  )

  // 次日不因为这段跨零点阅读而多出任何时长
  const nextDay = buildDayHourlyBuckets(
    [{ startedAt: crossStart, endedAt: crossEnd, durationSeconds: 3000 }],
    '2026-12-04'
  )
  assert.equal(nextDay.reduce((sum, value) => sum + value, 0), 0)
})

check('中文时长与日期格式化', () => {
  assert.equal(formatDurationChinese(0), '0 分钟')
  assert.equal(formatDurationChinese(45), '45 秒')
  assert.equal(formatDurationChinese(195), '3 分 15 秒')
  assert.equal(formatDurationChinese(750), '12 分钟')
  assert.equal(formatDurationChinese(5400), '1 小时 30 分钟')
  const todayMs = new Date(2026, 11, 4, 9, 0, 0).getTime()
  const lblToday = formatDayLabel('2026-12-04', todayMs)
  const lblYesterday = formatDayLabel('2026-12-03', todayMs)
  assert.equal(lblToday.title, '2026-12-04 · 今天')
  assert.equal(lblYesterday.title, '2026-12-03 · 昨天')
})

check('批量导出文件名安全清洗与重名去重', () => {
  assert.equal(safeExportFileName('Test: Book/Name?* "A"'), 'Test_ Book_Name__ _A_')
  const names = allocateUniqueFileNames([
    { id: '1', title: '小王子' },
    { id: '2', title: '小王子' },
    { id: '3', title: '小王子:' },
    { id: '4', title: '悉达多' }
  ])
  assert.equal(names.get('1'), '小王子.md')
  assert.equal(names.get('2'), '小王子 (2).md')
  assert.equal(names.get('3'), '小王子_.md')
  assert.equal(names.get('4'), '悉达多.md')
})

check('Markdown 导出按三个复选框自由组合输出章节', () => {
  const book = { id: 'b1', title: '百年孤独', author: '马尔克斯', percent: 0.42 }
  const stats = {
    bookId: 'b1',
    totalSeconds: 3000,
    activeDays: 1,
    sessionCount: 1,
    firstDay: '2026-12-03',
    lastDay: '2026-12-03',
    daily: [{ day: '2026-12-03', durationSeconds: 3000, sessionCount: 1, crossMidnightCount: 1 }]
  }
  const highlights = [
    {
      id: 'h1',
      bookId: 'b1',
      chapterIndex: 0,
      chapterLabel: '第一章',
      cfiStart: 'epubcfi(/6/2!/4/2:0)',
      cfiEnd: 'epubcfi(/6/2!/4/2:10)',
      quote: '许多年以后，奥雷里亚诺上校站在行刑队面前。',
      prefix: '',
      suffix: '',
      kind: 'note',
      color: 'green',
      style: 'underline',
      note: '经典的循环开篇。',
      createdAt: 1700000000000,
      updatedAt: 1700000000000
    }
  ]

  const allOn = buildBookExportMarkdown({
    book,
    stats,
    highlights,
    options: { includeNotes: true, includeDuration: true, includeDaily: true }
  })
  assert.match(allOn, /## 阅读时长/)
  assert.match(allOn, /## 每日明细/)
  assert.match(allOn, /## 笔记与高亮/)
  assert.match(allOn, /含跨零点整段计入/)
  assert.match(allOn, /经典的循环开篇/)

  const notesOnly = buildBookExportMarkdown({
    book,
    stats,
    highlights,
    options: { includeNotes: true, includeDuration: false, includeDaily: false }
  })
  assert.doesNotMatch(notesOnly, /## 阅读时长/)
  assert.doesNotMatch(notesOnly, /## 每日明细/)
  assert.match(notesOnly, /## 笔记与高亮/)

  const durationOnly = buildBookExportMarkdown({
    book,
    stats,
    highlights,
    options: { includeNotes: false, includeDuration: true, includeDaily: false }
  })
  assert.match(durationOnly, /## 阅读时长/)
  assert.doesNotMatch(durationOnly, /## 每日明细/)
  assert.doesNotMatch(durationOnly, /## 笔记与高亮/)

  const dailyOnly = buildBookExportMarkdown({
    book,
    stats,
    highlights,
    options: { includeNotes: false, includeDuration: false, includeDaily: true }
  })
  assert.doesNotMatch(dailyOnly, /## 阅读时长/)
  assert.match(dailyOnly, /## 每日明细/)
  assert.doesNotMatch(dailyOnly, /## 笔记与高亮/)
})

console.log(`\n${passed}/${passed + failures.length} passed`)
if (failures.length) process.exit(1)
