#!/usr/bin/env node
/**
 * 伴读独立窗口（查词 / AI 翻译 / 普通机翻共用外窗）几何与磁吸纯函数单测。
 *
 * 运行：node --experimental-strip-types scripts/companion-window-test.mjs
 */

import assert from 'node:assert/strict'
import {
  COMPANION_MAX_WIDTH,
  COMPANION_MIN_HEIGHT,
  COMPANION_MIN_WIDTH,
  COMPANION_SNAP_DISTANCE,
  COMPANION_UNSNAP_DISTANCE,
  clampRectToWorkArea,
  computeDockedBounds,
  computeInitialPopupBounds,
  computeResizedBounds,
  detectEdgeSnap,
  isPointInsideReattachZone
} from '../src/core/companion.ts'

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

const WORK = { x: 0, y: 0, width: 1920, height: 1040 }
const MAIN = { x: 400, y: 120, width: 1000, height: 760 }

console.log('companion-window-test:')

check('吸附到主窗口右侧外边缘：紧贴右缘且高度对齐主窗口', () => {
  const b = computeDockedBounds(MAIN, 'right', 420, WORK)
  assert.deepEqual(b, { x: 1400, y: 120, width: 420, height: 760 })
})

check('吸附到主窗口左侧外边缘：紧贴左缘且高度对齐主窗口', () => {
  const b = computeDockedBounds(MAIN, 'left', 380, WORK)
  assert.deepEqual(b, { x: 20, y: 120, width: 380, height: 760 })
})

check('主窗口贴满屏幕右缘时吸附右侧：退回紧贴工作区右缘不飞出屏外', () => {
  const fullMain = { x: 0, y: 0, width: 1920, height: 1040 }
  const b = computeDockedBounds(fullMain, 'right', 400, WORK)
  assert.deepEqual(b, { x: 1520, y: 0, width: 400, height: 1040 })
})

check('初次弹出优先贴右侧，右侧放不下则贴左侧，两侧放不下落入工作区内', () => {
  const rightInit = computeInitialPopupBounds(MAIN, 400, 560, WORK)
  assert.equal(rightInit.dockSide, 'right')
  assert.equal(rightInit.bounds.x, 1400)

  const rightTightMain = { x: 700, y: 120, width: 1180, height: 760 }
  const leftInit = computeInitialPopupBounds(rightTightMain, 400, 560, WORK)
  assert.equal(leftInit.dockSide, 'left')
  assert.equal(leftInit.bounds.x, 300)

  const fullMain = { x: 0, y: 0, width: 1920, height: 1040 }
  const fallback = computeInitialPopupBounds(fullMain, 400, 560, WORK)
  assert.equal(fallback.dockSide, null)
  assert.ok(fallback.bounds.x >= 0 && fallback.bounds.x + fallback.bounds.width <= WORK.width)
})

check('拖动靠近主窗口左右边缘触发磁吸，迟滞距离内不抖动，拉远解吸', () => {
  // 未吸附 → 靠近右缘触发吸附
  const nearRight = { x: 1400 + COMPANION_SNAP_DISTANCE - 4, y: 180, width: 380, height: 520 }
  assert.equal(detectEdgeSnap(nearRight, MAIN, null, false), 'right')

  // 未吸附 → 靠近左缘触发吸附
  const nearLeft = { x: 400 - 380 - (COMPANION_SNAP_DISTANCE - 4), y: 180, width: 380, height: 520 }
  assert.equal(detectEdgeSnap(nearLeft, MAIN, null, false), 'left')

  // 已吸附右侧 → 处于 SNAP 与 UNSNAP 之间的迟滞带仍保持吸附
  const hysteresis = { x: 1400 + COMPANION_SNAP_DISTANCE + 6, y: 180, width: 380, height: 520 }
  assert.equal(detectEdgeSnap(hysteresis, MAIN, 'right', false), 'right')

  // 拉超 UNSNAP 阈值 → 解除吸附
  const pulledAway = { x: 1400 + COMPANION_UNSNAP_DISTANCE + 10, y: 180, width: 380, height: 520 }
  assert.equal(detectEdgeSnap(pulledAway, MAIN, 'right', false), null)

  // 垂直方向无足够重叠 → 不吸附
  const farBelow = { x: 1405, y: 920, width: 380, height: 280 }
  assert.equal(detectEdgeSnap(farBelow, MAIN, null, false), null)
})

check('固定到屏幕（pinnedToScreen=true）时不主动触发边缘磁吸', () => {
  const nearRight = { x: 1402, y: 180, width: 380, height: 520 }
  assert.equal(detectEdgeSnap(nearRight, MAIN, null, true), null)
})

check('拖回主窗口内部热区判定避开边缘磁吸带', () => {
  // 正中心 → 命中收回热区
  assert.equal(isPointInsideReattachZone({ x: 900, y: 450 }, MAIN), true)
  // 紧贴主窗口右缘（属于边缘磁吸带）→ 不触发收回
  assert.equal(isPointInsideReattachZone({ x: 1390, y: 450 }, MAIN), false)
  // 主窗口外 → 不触发收回
  assert.equal(isPointInsideReattachZone({ x: 1450, y: 450 }, MAIN), false)
})

check('自由态与边缘吸附态八向调宽与上下限约束', () => {
  const start = { x: 1400, y: 120, width: 400, height: 760 }

  // 右侧吸附态向右拖宽：左边仍紧贴主窗右缘 1400
  const widened = computeResizedBounds(start, 'e', 80, 0, WORK, 'right', MAIN)
  assert.equal(widened.x, 1400)
  assert.equal(widened.width, 480)
  assert.equal(widened.height, 760)

  // 缩窄不超过最小宽度
  const narrowed = computeResizedBounds(start, 'e', -300, 0, WORK, 'right', MAIN)
  assert.equal(narrowed.x, 1400)
  assert.equal(narrowed.width, COMPANION_MIN_WIDTH)

  // 自由态向左拉宽超过最大宽度时受 COMPANION_MAX_WIDTH 约束
  const freeStart = { x: 900, y: 200, width: 420, height: 500 }
  const maxWidened = computeResizedBounds(freeStart, 'w', -600, 0, WORK, null, MAIN)
  assert.equal(maxWidened.width, COMPANION_MAX_WIDTH)
  assert.equal(maxWidened.x + maxWidened.width, freeStart.x + freeStart.width)

  // 工作区裁剪保证窗口尺寸与位置合法
  const clamped = clampRectToWorkArea({ x: -200, y: -50, width: 120, height: 100 }, WORK)
  assert.deepEqual(clamped, { x: 0, y: 0, width: COMPANION_MIN_WIDTH, height: COMPANION_MIN_HEIGHT })
})

console.log(`\ncompanion-window-test: ${passed} passed, ${failures.length} failed`)
if (failures.length > 0) process.exit(1)
