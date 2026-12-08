#!/usr/bin/env node
/**
 * 滚动阅读模式下「每章独立 + 边界续滚跨章」纯函数单测（不启动 Electron / DOM）。
 *
 * 覆盖：
 *   1. 章内正常滚动直接 passthrough 交给浏览器原生滚动；
 *   2. 惯性滑撞到底/顶时吃掉残余惯性，不顺手连跳章节；
 *   3. 在边界停稳后再轻轻滚一下，立刻切到下一章开头 / 上一章末尾；
 *   4. 惯性撞边界后持续用力推进超过保持时长与距离阈值时切章；
 *   5. 全书第一章开头（atStart）与最后一章末尾（atEnd）永远不越界触发切章；
 *   6. 跨章后的短冷却期内吸收同向残余惯性（防止短章连跳），但反向停手后可立刻切回；
 *   7. 小数 DPI 亚像素容差（start <= 1.5、viewSize - end <= 2）正常触发。
 *
 * 运行：node --experimental-strip-types scripts/scroll-boundary-test.mjs
 */

import assert from 'node:assert/strict'
import {
  SCROLL_CHAPTER_COOLDOWN_MS,
  SCROLL_EDGE_MOMENTUM_HOLD_MS,
  SCROLL_INERTIA_GAP_MS,
  createScrollBoundaryState,
  resetScrollBoundaryState,
  stepScrollBoundary
} from '../src/renderer/src/lib/scroll-boundary.ts'
import {
  chapterAtFraction,
  visibleSliderTicks
} from '../src/renderer/src/lib/chapter-markers.ts'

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

console.log('scroll-boundary-test:')

check('章内滚动与边界缺失时直接 passthrough', () => {
  const s = createScrollBoundaryState()
  assert.equal(
    stepScrollBoundary(s, 100, 1000, {
      atStart: false,
      atEnd: false,
      start: 200,
      end: 900,
      viewSize: 2400
    }),
    'passthrough'
  )
  assert.equal(
    stepScrollBoundary(s, 0, 1020, {
      atStart: false,
      atEnd: false,
      start: 1700,
      end: 2400,
      viewSize: 2400
    }),
    'passthrough'
  )
  assert.equal(stepScrollBoundary(s, 50, 1040, {}), 'passthrough')
})

check('在章节底部停稳后向下滚一格立刻切到下一章', () => {
  const s = createScrollBoundaryState()
  const bottom = { atStart: false, atEnd: false, start: 1700, end: 2400, viewSize: 2400 }
  assert.equal(stepScrollBoundary(s, 100, 5000, bottom), 'switch-next')
})

check('从静止贴着顶部向上滚（含细腻触控板多段小步累计）切到上一章', () => {
  const s = createScrollBoundaryState()
  const top = { atStart: false, atEnd: false, start: 0, end: 700, viewSize: 2400 }
  assert.equal(stepScrollBoundary(s, -12, 1000, top), 'consume')
  assert.equal(stepScrollBoundary(s, -14, 1016, top), 'consume')
  assert.equal(stepScrollBoundary(s, -12, 1032, top), 'switch-prev')
})

check('高速惯性滑到底部时停住不跳过章，停稳再滚一次才切章', () => {
  const s = createScrollBoundaryState()
  // 先在章内向下滚动
  assert.equal(
    stepScrollBoundary(s, 120, 1000, {
      atStart: false,
      atEnd: false,
      start: 1620,
      end: 2320,
      viewSize: 2400
    }),
    'passthrough'
  )
  // 紧接着惯性冲到底（16ms 后）
  const bottom = { atStart: false, atEnd: false, start: 1700, end: 2400, viewSize: 2400 }
  assert.equal(stepScrollBoundary(s, 90, 1016, bottom), 'consume')
  // 短暂衰减惯性（总额不足 120 且未超 260ms）：继续吃掉不切章
  assert.equal(stepScrollBoundary(s, 25, 1040, bottom), 'consume')
  assert.equal(stepScrollBoundary(s, 15, 1080, bottom), 'consume')
  assert.equal(stepScrollBoundary(s, 10, 1140, bottom), 'consume')
  // 停稳超过惯性间隔后，主动再滚一格 → 立刻切换
  const afterPause = 1140 + SCROLL_INERTIA_GAP_MS + 40
  assert.equal(stepScrollBoundary(s, 48, afterPause, bottom), 'switch-next')
})

check('惯性撞边界后用户持续用力推进（超过时长与距离阈值）触发切章', () => {
  const s = createScrollBoundaryState()
  assert.equal(
    stepScrollBoundary(s, 100, 1000, {
      atStart: false,
      atEnd: false,
      start: 1650,
      end: 2350,
      viewSize: 2400
    }),
    'passthrough'
  )
  const bottom = { atStart: false, atEnd: false, start: 1700, end: 2400, viewSize: 2400 }
  assert.equal(stepScrollBoundary(s, 100, 1050, bottom), 'consume')
  assert.equal(stepScrollBoundary(s, 80, 1160, bottom), 'consume')
  assert.equal(
    stepScrollBoundary(s, 80, 1050 + SCROLL_EDGE_MOMENTUM_HOLD_MS + 10, bottom),
    'switch-next'
  )
})

check('全书首章顶部与末章底部（atStart/atEnd）永远不越界切换', () => {
  const s = createScrollBoundaryState()
  assert.equal(
    stepScrollBoundary(s, -200, 1000, {
      atStart: true,
      atEnd: false,
      start: 0,
      end: 700,
      viewSize: 2400
    }),
    'passthrough'
  )
  assert.equal(
    stepScrollBoundary(s, 200, 2000, {
      atStart: false,
      atEnd: true,
      start: 1700,
      end: 2400,
      viewSize: 2400
    }),
    'passthrough'
  )
})

check('短章跨章冷却：阻止连续跳过极短章节，反向停手后可及时回切', () => {
  const s = createScrollBoundaryState()
  const shortChapter = { atStart: false, atEnd: false, start: 0, end: 700, viewSize: 700 }
  assert.equal(stepScrollBoundary(s, 60, 1000, shortChapter), 'switch-next')
  // 同向残余滚轮到达同样只有一屏的短章：冷却期内消费，不连跳
  assert.equal(stepScrollBoundary(s, 60, 1080, shortChapter), 'consume')
  assert.equal(
    stepScrollBoundary(s, 60, 1000 + SCROLL_CHAPTER_COOLDOWN_MS - 20, shortChapter),
    'consume'
  )
  // 冷却期结束后停手再滚：恢复可切
  assert.equal(
    stepScrollBoundary(s, 60, 1080 + SCROLL_CHAPTER_COOLDOWN_MS + SCROLL_INERTIA_GAP_MS, shortChapter),
    'switch-next'
  )

  // 若用户在冷却期内停手后反向滚动（切回上一章）：允许立刻响应
  const s2 = createScrollBoundaryState()
  assert.equal(stepScrollBoundary(s2, 60, 1000, shortChapter), 'switch-next')
  assert.equal(stepScrollBoundary(s2, -60, 1000 + SCROLL_INERTIA_GAP_MS + 30, shortChapter), 'switch-prev')
})

check('Windows DPI 小数像素容差（start=0.75、viewSize-end=1.4）与 resetScrollBoundaryState', () => {
  const s = createScrollBoundaryState()
  assert.equal(
    stepScrollBoundary(s, -45, 2000, {
      atStart: false,
      atEnd: false,
      start: 0.75,
      end: 700.75,
      viewSize: 2400
    }),
    'switch-prev'
  )
  resetScrollBoundaryState(s, true)
  assert.equal(
    stepScrollBoundary(s, 45, 2010, {
      atStart: false,
      atEnd: false,
      start: 1698.6,
      end: 2398.6,
      viewSize: 2400
    }),
    'switch-next'
  )
})

check('底栏进度章节标记：chapterAtFraction 与 visibleSliderTicks 去重限流', () => {
  const markers = [
    { fraction: 0, label: 'Chapter 1' },
    { fraction: 0.25, label: 'Chapter 2' },
    { fraction: 0.255, label: 'Chapter 2b' },
    { fraction: 0.6, label: 'Chapter 3' },
    { fraction: 0.995, label: 'End' }
  ]
  assert.equal(chapterAtFraction(markers, 0), 'Chapter 1')
  assert.equal(chapterAtFraction(markers, 0.249), 'Chapter 2')
  assert.equal(chapterAtFraction(markers, 0.45), 'Chapter 2b')
  assert.equal(chapterAtFraction(markers, 0.8), 'Chapter 3')
  assert.equal(chapterAtFraction([], 0.5), '')

  const ticks = visibleSliderTicks(markers)
  assert.deepEqual(ticks, [0.25, 0.6])

  const dense = Array.from({ length: 60 }, (_, i) => ({
    fraction: (i + 1) / 62,
    label: `Ch ${i + 1}`
  }))
  assert.ok(visibleSliderTicks(dense, 20, 0.01).length <= 20)
})

console.log(`\n${passed} passed, ${failures.length} failed`)
if (failures.length > 0) process.exit(1)
