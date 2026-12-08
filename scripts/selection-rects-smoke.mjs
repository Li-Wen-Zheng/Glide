#!/usr/bin/env node
/**
 * 行矩形合并冒烟测试（纯函数，不碰 DOM）。
 *
 * 直接 import renderer/lib/selection.ts 的 mergeLineRects，用普通
 * `{ left, top, width, height, right, bottom, order }` 对象喂数据：
 *   - 双栏/双页排版里，同 top 的两栏不能并成一条跨中缝的宽条；
 *   - 行内碎片（斜体/<em>/标点）要合并成一行；
 *   - 91px 高的行内元素不能把上下相邻行串起来；
 *   - 负间距（行内盒重叠）只允许小范围合并。
 *
 * 运行：npm.cmd run smoke:rects
 */

import assert from 'node:assert/strict'
import { mergeLineRects } from '../src/renderer/src/lib/selection.ts'

let passed = 0
/** @type {Array<{ name: string, error: unknown }>} */
const failures = []

/** @param {string} name @param {() => void} fn */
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

/** 一字不差的普通矩形对象（和 getClientRects 的字段一致） */
function rect(left, top, width, height, order) {
  return { left, top, width, height, right: left + width, bottom: top + height, order }
}

/** 合并结果的可读摘要，断言失败时好定位 */
function summary(lines) {
  return lines.map((line) => ({
    left: line.left,
    top: line.top,
    width: line.width,
    height: line.height,
    order: line.order
  }))
}

// ---------------------------------------------------------------- 双栏/双页
check('两栏同 top、中缝 gap 16：不合并', () => {
  const lines = mergeLineRects([
    rect(0, 100, 200, 20, 0),
    rect(216, 100, 200, 20, 1)
  ])
  assert.equal(lines.length, 2, JSON.stringify(summary(lines)))
})

check('两栏同 top、页边 gap 84：不合并', () => {
  const lines = mergeLineRects([
    rect(0, 100, 200, 20, 0),
    rect(284, 100, 200, 20, 1)
  ])
  assert.equal(lines.length, 2, JSON.stringify(summary(lines)))
})

// ---------------------------------------------------------------- 行内碎片
check('行内碎片 gap 0：合并成一行', () => {
  const lines = mergeLineRects([
    rect(0, 40, 100, 20, 0),
    rect(100, 40, 60, 20, 1)
  ])
  assert.equal(lines.length, 1, JSON.stringify(summary(lines)))
  assert.deepEqual(
    { left: lines[0].left, top: lines[0].top, width: lines[0].width, height: lines[0].height },
    { left: 0, top: 40, width: 160, height: 20 }
  )
})

check('行内碎片 gap 2：合并成一行', () => {
  const lines = mergeLineRects([
    rect(0, 40, 100, 20, 0),
    rect(102, 40, 60, 20, 1)
  ])
  assert.equal(lines.length, 1, JSON.stringify(summary(lines)))
  assert.equal(lines[0].width, 162)
})

check('gap 8 是允许的上限：合并', () => {
  const lines = mergeLineRects([
    rect(0, 40, 100, 20, 0),
    rect(108, 40, 60, 20, 1)
  ])
  assert.equal(lines.length, 1, JSON.stringify(summary(lines)))
})

check('gap 10 超过上限：不合并', () => {
  const lines = mergeLineRects([
    rect(0, 40, 100, 20, 0),
    rect(110, 40, 60, 20, 1)
  ])
  assert.equal(lines.length, 2, JSON.stringify(summary(lines)))
})

// ---------------------------------------------------------------- 高行 / 跨行
check('91px 高行不把下一行串起来（旧实现 40px top 差会合并）', () => {
  const lines = mergeLineRects([
    rect(0, 0, 100, 91, 0),
    rect(100, 40, 200, 20, 1)
  ])
  assert.equal(lines.length, 2, JSON.stringify(summary(lines)))
})

check('91px 高行与正下方一行（top 差 91）：不合并', () => {
  const lines = mergeLineRects([
    rect(0, 0, 200, 91, 0),
    rect(0, 91, 200, 20, 1)
  ])
  assert.equal(lines.length, 2, JSON.stringify(summary(lines)))
})

check('普通行上下堆叠（top 差 22）：不合并', () => {
  const lines = mergeLineRects([
    rect(0, 0, 200, 20, 0),
    rect(0, 22, 200, 20, 1)
  ])
  assert.equal(lines.length, 2, JSON.stringify(summary(lines)))
})

// ---------------------------------------------------------------- 负间距
check('负间距 -2（行内盒重叠 2px）：合并', () => {
  const lines = mergeLineRects([
    rect(0, 40, 100, 20, 0),
    rect(98, 40, 100, 20, 1)
  ])
  assert.equal(lines.length, 1, JSON.stringify(summary(lines)))
  assert.equal(lines[0].width, 198)
})

check('负间距 -10（跨行回扫）：不合并', () => {
  const lines = mergeLineRects([
    rect(0, 40, 100, 20, 0),
    rect(90, 40, 100, 20, 1)
  ])
  assert.equal(lines.length, 2, JSON.stringify(summary(lines)))
})

// ---------------------------------------------------------------- 契约细节
check('合并保留组内最早的 order（getClientRects 文本顺序）', () => {
  const lines = mergeLineRects([
    rect(0, 40, 100, 20, 5),
    rect(100, 40, 60, 20, 2)
  ])
  assert.equal(lines.length, 1)
  assert.equal(lines[0].order, 2)
})

check('未合并的行各自保留自己的 order', () => {
  const lines = mergeLineRects([
    rect(0, 0, 200, 20, 7),
    rect(0, 40, 200, 20, 3)
  ])
  assert.deepEqual(
    lines.map((line) => line.order),
    [7, 3]
  )
})

check('输出是普通对象，不是 DOMRect', () => {
  const [line] = mergeLineRects([rect(0, 0, 100, 20)])
  assert.equal(Object.getPrototypeOf(line), Object.prototype)
  assert.deepEqual(Object.keys(line).sort(), [
    'bottom',
    'height',
    'left',
    'order',
    'right',
    'top',
    'width'
  ])
})

check('零宽/零高碎片被过滤', () => {
  const lines = mergeLineRects([rect(10, 10, 0, 20), rect(0, 0, 100, 0.4), rect(0, 0, 100, 20)])
  assert.equal(lines.length, 1)
})

check('输入乱序也按视觉行输出（top 小的在前）', () => {
  const lines = mergeLineRects([rect(0, 60, 200, 20, 1), rect(0, 0, 200, 20, 0)])
  assert.deepEqual(
    lines.map((line) => line.top),
    [0, 60]
  )
})

// ---------------------------------------------------------------- 结果
const total = passed + failures.length
if (failures.length) {
  console.error(`\n失败 ${failures.length} / ${total} 项`)
  process.exit(1)
}
console.log(`\n行矩形冒烟：${passed} / ${total} 项全部通过`)
