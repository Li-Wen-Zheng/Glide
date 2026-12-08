// 复习调度单元测试（docs/15 §6 六条映射 + §8.2 预算截断）。
//
// 用法：node --experimental-strip-types scripts/srs-test.mjs
// 不需要网络、不需要数据库：grade.ts / queue.ts 是纯函数，schedule.ts 只依赖 ts-fsrs。
import assert from 'node:assert/strict'
import {
  DAILY_PASS_SCORE,
  effectiveDailyScore,
  isGradeLocked,
  localDateKey,
  nextDailyScore,
  resolveGrade,
  resolveSentenceStep,
  revealStageOf
} from '../src/core/srs/grade.ts'
import {
  DEFAULT_REVIEW_ORDER,
  assembleMainQueue,
  assembleSentenceQueue,
  budgetLimit,
  SENTENCE_DAILY_CAP
} from '../src/core/srs/queue.ts'
import {
  DEFAULT_SHORTCUTS,
  SHORTCUT_ACTIONS,
  SHORTCUT_GROUPS,
  assignShortcut
} from '../src/core/shortcuts.ts'
import {
  initialSrs,
  previewIntervals,
  restoreSnapshot,
  scheduleMainReview,
  scheduleReview,
  shouldMaster,
  snapshotOf
} from '../src/core/srs/schedule.ts'
import { classifyMainCardKind, classifySelectionKind, countEntryWords } from '../src/core/text/cardKind.ts'

let failed = 0
const check = (name, fn) => {
  try {
    fn()
    console.log(`PASS ${name}`)
  } catch (error) {
    failed += 1
    console.log(`FAIL ${name} :: ${error.message}`)
  }
}

// ---------------------------------------------------------------- 六条映射（docs/15 §6）

check('映射1 不认识 → Again(1)', () => {
  assert.equal(resolveGrade(1, 1, 5000), 1)
  assert.equal(resolveGrade(1, 2, 9999), 1)
  assert.equal(resolveGrade(1, 1, 0), 1)
})

check('映射2 模糊 → Hard(2)', () => {
  assert.equal(resolveGrade(2, 1, 5000), 2)
  assert.equal(resolveGrade(2, 2, 100), 2)
  assert.equal(resolveGrade(2, 1, 99999), 2)
})

check('映射3 认识+看了翻译 → Hard(2)', () => {
  assert.equal(resolveGrade(3, 2, 5000), 2)
  assert.equal(resolveGrade(3, 2, 100), 2)
  assert.equal(resolveGrade(3, 2, 99999), 2)
})

check('映射4 认识+第1段+>8000ms → Hard(2)', () => {
  assert.equal(resolveGrade(3, 1, 8001), 2)
  assert.equal(resolveGrade(3, 1, 60000), 2)
})

check('映射5 认识+第1段+3000–8000ms → Good(3)', () => {
  assert.equal(resolveGrade(3, 1, 3000), 3)
  assert.equal(resolveGrade(3, 1, 5000), 3)
  assert.equal(resolveGrade(3, 1, 8000), 3)
})

check('映射6 认识+第1段+<3000ms → Easy(4)', () => {
  assert.equal(resolveGrade(3, 1, 2999), 4)
  assert.equal(resolveGrade(3, 1, 0), 4)
})

check('揭示深度与防手滑锁', () => {
  assert.equal(revealStageOf(0), 1)
  assert.equal(revealStageOf(1), 1)
  assert.equal(revealStageOf(2), 2)
  assert.equal(isGradeLocked(1499), true)
  assert.equal(isGradeLocked(1500), false)
})

// ---------------------------------------------------------------- 预算截断（§8.2）

const row = (id, over = {}) => ({
  cardId: id,
  kind: 'word',
  state: 2,
  due: 0,
  stability: 10,
  createdAt: 0,
  ...over
})

check('预算截断：1 分钟 ÷ 10 秒 = 6 张，多余的顺延', () => {
  const now = Date.now()
  const rows = Array.from({ length: 10 }, (_, i) => row(`c${i}`, { due: now - 1000 }))
  const result = assembleMainQueue(rows, { budgetMinutes: 1, secondsPerCard: 10, now })
  assert.equal(result.limit, 6)
  assert.equal(result.rows.length, 6)
  assert.equal(result.spilled, 4)
})

check('预算截断：learning 今日卡插队最前，也占预算', () => {
  const now = Date.now()
  const rows = [
    row('old-1', { due: now - 5000, stability: 1, state: 2 }),
    row('learn-1', { due: now - 100, state: 1, createdAt: now - 60_000 }),
    row('learn-2', { due: now - 200, state: 1, createdAt: now - 30_000 }),
    row('old-2', { due: now - 4000, stability: 2, state: 2 })
  ]
  const result = assembleMainQueue(rows, { budgetMinutes: 1, secondsPerCard: 20, now })
  assert.equal(result.limit, 3)
  assert.deepEqual(
    result.rows.map((r) => r.cardId),
    ['learn-2', 'learn-1', 'old-1']
  )
  assert.equal(result.spilled, 1)
})

check('预算截断：stability 升序、due 升序', () => {
  const now = Date.now()
  const rows = [
    row('s5', { due: now - 1000, stability: 5 }),
    row('s1', { due: now - 2000, stability: 1 }),
    row('s1b', { due: now - 3000, stability: 1 })
  ]
  const result = assembleMainQueue(rows, { budgetMinutes: 10, secondsPerCard: 10, now })
  assert.deepEqual(
    result.rows.map((r) => r.cardId),
    ['s1b', 's1', 's5']
  )
})

check('预算截断：未到期的卡不进队列', () => {
  const now = Date.now()
  const rows = [row('due', { due: now - 1 }), row('future', { due: now + 10_000 })]
  const result = assembleMainQueue(rows, { budgetMinutes: 10, secondsPerCard: 10, now })
  assert.deepEqual(
    result.rows.map((r) => r.cardId),
    ['due']
  )
})

check('预算下限：0 预算也不把队列堵死', () => {
  assert.equal(budgetLimit(0, 10), 1)
  assert.equal(budgetLimit(15, 0), 1)
})

check('精读队列：每天最多 3 句，不占主预算', () => {
  const now = Date.now()
  const rows = Array.from({ length: 5 }, (_, i) => row(`s${i}`, { kind: 'sentence', due: now - i }))
  const result = assembleSentenceQueue(rows, { now })
  assert.equal(result.limit, SENTENCE_DAILY_CAP)
  assert.equal(result.rows.length, 3)
  assert.equal(result.spilled, 2)
})

check('队列排序：added-desc（默认业务口径）/ added-asc / alpha / random / due', () => {
  const now = Date.now()
  assert.equal(DEFAULT_REVIEW_ORDER, 'added-desc')
  const rows = [
    row('b', { surface: 'banana', createdAt: 1000, seq: 1, due: now - 3000, stability: 20 }),
    row('a', { surface: 'apple', createdAt: 1000, seq: 2, due: now - 1000, stability: 5 }),
    row('c', { surface: 'cherry', createdAt: 2000, seq: 3, due: now - 2000, stability: 10 })
  ]
  assert.deepEqual(
    assembleMainQueue(rows, { now, order: 'added-desc' }).rows.map((r) => r.cardId),
    ['c', 'a', 'b']
  )
  assert.deepEqual(
    assembleMainQueue(rows, { now, order: 'added-asc' }).rows.map((r) => r.cardId),
    ['b', 'a', 'c']
  )
  assert.deepEqual(
    assembleMainQueue(rows, { now, order: 'alpha' }).rows.map((r) => r.cardId),
    ['a', 'b', 'c']
  )
  assert.deepEqual(
    assembleMainQueue(rows, { now, order: 'due' }).rows.map((r) => r.cardId),
    ['a', 'c', 'b']
  )
  // 随机顺序：同集合不丢卡，且注入不同随机序列能给出不同排列
  let seed = 0.2
  const rng = () => {
    seed = (seed * 9301 + 49297) % 233280
    return seed / 233280
  }
  const shuffled = assembleMainQueue(rows, { now, order: 'random', rng }).rows.map((r) => r.cardId)
  assert.equal(shuffled.length, 3)
  assert.deepEqual([...shuffled].sort(), ['a', 'b', 'c'])
})

check('快捷键分组完整且冲突检测按阅读/复习作用域隔离', () => {
  const grouped = SHORTCUT_GROUPS.flatMap((g) => g.actions)
  assert.equal(grouped.length, SHORTCUT_ACTIONS.length)
  assert.deepEqual(new Set(grouped), new Set(SHORTCUT_ACTIONS))

  // 阅读页绑定 W 不应解除复习页 W（reviewSpeakSentence）
  const r1 = assignShortcut(DEFAULT_SHORTCUTS, 'bookmark', { key: 'w', ctrl: false, shift: false, alt: false })
  assert.deepEqual(r1.cleared, [])
  assert.equal(r1.map.reviewSpeakSentence?.key, 'w')

  // 阅读页内绑定 Ctrl+F 会解除同作用域的 search
  const r2 = assignShortcut(DEFAULT_SHORTCUTS, 'bookmark', { key: 'f', ctrl: true, shift: false, alt: false })
  assert.deepEqual(r2.cleared, ['search'])
  assert.equal(r2.map.search, null)

  // 复习页内互相冲突仍会解除对方
  const r3 = assignShortcut(DEFAULT_SHORTCUTS, 'reviewSpeakWord', { key: 'w', ctrl: false, shift: false, alt: false })
  assert.deepEqual(r3.cleared, ['reviewSpeakSentence'])
  assert.equal(r3.map.reviewSpeakSentence, null)
})

// ---------------------------------------------------------------- schedule.ts 真跑 ts-fsrs

check('入队初始状态：单词/词组与句子卡均立刻到期（due = now）', () => {
  const now = Date.parse('2026-12-01T10:00:00')
  const main = initialSrs('main', now)
  assert.equal(main.due, now)
  assert.equal(main.dailyScore, 0)
  const sentence = initialSrs('sentence', now)
  assert.equal(sentence.due, now)
  assert.equal(sentence.step, 0)
})

check('每日分数线：Again 清零，Hard(+1)/Good(+2)/首轮Easy(+3) 当天继续复习，过线才推迟到明天以后', () => {
  assert.equal(DAILY_PASS_SCORE, 5)
  const now = Date.parse('2026-12-01T10:00:00')
  const today = localDateKey(now)
  const s0 = initialSrs('main', now)

  // 1) Good (+2 -> 2/5)：未过线，当天继续（due <= now, passedToday=false）
  const r1 = scheduleMainReview(s0, 3, now)
  assert.equal(r1.passedToday, false)
  assert.equal(r1.next.dailyScore, 2)
  assert.equal(r1.next.dailyDate, today)
  assert.equal(r1.next.due, now)
  assert.equal(r1.intervalDays, 0)

  // 2) Hard (+1 -> 3/5)：未过线，当天继续
  const r2 = scheduleMainReview(r1.next, 2, now + 30_000)
  assert.equal(r2.passedToday, false)
  assert.equal(r2.next.dailyScore, 3)
  assert.equal(r2.next.due, now + 30_000)

  // 3) Again (清零 -> 0/5)：推翻之前累计分，当天重新连续认识
  const r3 = scheduleMainReview(r2.next, 1, now + 60_000)
  assert.equal(r3.passedToday, false)
  assert.equal(r3.next.dailyScore, 0)
  assert.equal(r3.next.due, now + 60_000)

  // 4) Easy (+3 -> 3/5)：未过线，当天仍继续复习一次
  const r4 = scheduleMainReview(r3.next, 4, now + 90_000)
  assert.equal(r4.passedToday, false)
  assert.equal(r4.next.dailyScore, 3)
  assert.equal(r4.next.due, now + 90_000)

  // 5) Good (+2 -> 5/5)：达到分数线，今天彻底不再复习（due >= 明天 00:00）
  const r5 = scheduleMainReview(r4.next, 3, now + 120_000)
  assert.equal(r5.passedToday, true)
  assert.equal(r5.next.dailyScore, 5)
  assert.ok(r5.intervalDays >= 1)
  const tomorrow = new Date(now)
  tomorrow.setHours(24, 0, 0, 0)
  assert.ok(r5.next.due >= tomorrow.getTime())

  // 6) 次日跨天：effectiveDailyScore 自动归零，重新计分
  assert.equal(effectiveDailyScore(r5.next.dailyScore, r5.next.dailyDate, tomorrow.getTime() + 1000), 0)
  assert.equal(nextDailyScore(4, 2), 5)
})

check('scheduleReview：Good 后 reps+1 且 due 后移', () => {
  const now = Date.parse('2026-12-01T10:00:00')
  const s0 = initialSrs('main', now)
  const { next, intervalDays } = scheduleReview(s0, 3, now + 60_000)
  assert.equal(next.reps, 1)
  assert.ok(next.due > now + 60_000)
  assert.ok(intervalDays >= 0)
})

check('previewIntervals：三个键都有预览天数', () => {
  const now = Date.parse('2026-12-01T10:00:00')
  const s0 = initialSrs('main', now)
  const preview = previewIntervals(s0, now + 60_000)
  assert.equal(typeof preview[1], 'number')
  assert.equal(typeof preview[2], 'number')
  assert.equal(typeof preview[3], 'number')
})

check('撤销快照：restore 后状态一致', () => {
  const now = Date.now()
  const s0 = initialSrs('main', now)
  const snap = snapshotOf(s0)
  const { next } = scheduleReview(s0, 4, now + 60_000)
  assert.notEqual(next.due, s0.due)
  const restored = restoreSnapshot(snap)
  assert.deepEqual(restored, s0)
})

check('毕业判定：连续 3 次 Good 且 stability > 60', () => {
  assert.equal(shouldMaster(61, [3, 3, 3]), true)
  assert.equal(shouldMaster(61, [3, 4, 3]), true)
  assert.equal(shouldMaster(60, [3, 3, 3]), false)
  assert.equal(shouldMaster(61, [3, 2, 3]), false)
  assert.equal(shouldMaster(61, [3, 3]), false)
})

check('句子阶梯：D+1 → D+7 → D+30 → 毕业；没懂退回明天', () => {
  assert.deepEqual(resolveSentenceStep(0, 1), { step: 0, days: 1, mastered: false })
  assert.deepEqual(resolveSentenceStep(2, 1), { step: 0, days: 1, mastered: false })
  assert.deepEqual(resolveSentenceStep(0, 2), { step: 1, days: 7, mastered: false })
  assert.deepEqual(resolveSentenceStep(1, 2), { step: 2, days: 30, mastered: false })
  assert.deepEqual(resolveSentenceStep(2, 2), { step: 3, days: 0, mastered: true })
})

// ---------------------------------------------------------------- cardKind.ts 词/词组/句子判定

check('主队列词卡判定：单个单词 → word，两个及以上词 → phrase', () => {
  assert.equal(countEntryWords('abroad'), 1)
  assert.equal(classifyMainCardKind('abnormal'), 'word')
  assert.equal(classifyMainCardKind('well-known'), 'word')
  assert.equal(classifyMainCardKind("can't"), 'word')
  assert.equal(classifyMainCardKind('a.m.'), 'word')
  assert.equal(classifyMainCardKind('a yard across'), 'phrase')
  assert.equal(classifyMainCardKind('academic year'), 'phrase')
  assert.equal(classifyMainCardKind('account book'), 'phrase')
  assert.equal(classifyMainCardKind('aching head'), 'phrase')
  assert.equal(classifyMainCardKind('across from'), 'phrase')
  assert.equal(classifyMainCardKind('act as'), 'phrase')
  assert.equal(classifyMainCardKind('depend on (sb.)'), 'phrase')
})

check('阅读器划词判定：区分拖选单词、词组、缩写短语与完整句子', () => {
  assert.equal(classifySelectionKind('abroad', 'selection'), 'word')
  assert.equal(classifySelectionKind('"abroad,"', 'selection'), 'word')
  assert.equal(classifySelectionKind('take for granted', 'selection'), 'phrase')
  assert.equal(classifySelectionKind('in the long run', 'selection'), 'phrase')
  assert.equal(classifySelectionKind('depend on sb.', 'selection'), 'phrase')
  assert.equal(classifySelectionKind('The ferry was late.', 'selection'), 'sentence')
  assert.equal(classifySelectionKind('What happened?', 'selection'), 'sentence')
  assert.equal(classifySelectionKind('She opened the door', 'selection'), 'sentence')
  assert.equal(classifySelectionKind('Well, I suppose', 'selection'), 'sentence')
  assert.equal(classifySelectionKind('这是一个长句子', 'selection'), 'sentence')
  assert.equal(classifySelectionKind('a yard across', 'sentence'), 'sentence')
})

if (failed) {
  console.log(`\n${failed} 项失败`)
  process.exit(1)
}
console.log('\n全部通过')
