#!/usr/bin/env node
/**
 * 主窗口尺寸、位置与最大化状态还原纯函数单测。
 *
 * 运行：node --experimental-strip-types scripts/window-state-test.mjs
 */

import assert from 'node:assert/strict'
import {
  MAIN_WINDOW_DEFAULT_HEIGHT,
  MAIN_WINDOW_DEFAULT_WIDTH,
  MAIN_WINDOW_MIN_HEIGHT,
  MAIN_WINDOW_MIN_WIDTH,
  isUsableWindowRect,
  parseMainWindowState,
  resolveMainWindowBounds,
  sanitizeMainWindowState
} from '../src/core/windowState.ts'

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

const PRIMARY_1080 = { x: 0, y: 0, width: 1920, height: 1040 }
const SECONDARY_RIGHT = { x: 1920, y: 0, width: 2560, height: 1400 }
const SECONDARY_LEFT = { x: -1920, y: 0, width: 1920, height: 1040 }
const SMALL_LAPTOP = { x: 0, y: 0, width: 1366, height: 728 }

console.log('window-state-test:')

check('首次启动（无记录）使用默认尺寸且不指定坐标；小屏自动收窄到工作区内', () => {
  const normal = resolveMainWindowBounds(null, [PRIMARY_1080], PRIMARY_1080)
  assert.deepEqual(normal, {
    width: MAIN_WINDOW_DEFAULT_WIDTH,
    height: MAIN_WINDOW_DEFAULT_HEIGHT,
    isMaximized: false
  })
  assert.equal('x' in normal, false)

  const compact = resolveMainWindowBounds(null, [SMALL_LAPTOP], SMALL_LAPTOP)
  assert.deepEqual(compact, {
    width: MAIN_WINDOW_DEFAULT_WIDTH,
    height: 728,
    isMaximized: false
  })
})

check('正常关闭后原样还原尺寸、位置与非最大化状态', () => {
  const saved = sanitizeMainWindowState({
    x: 240,
    y: 110,
    width: 1440,
    height: 860,
    isMaximized: false
  })
  assert.ok(saved)
  const resolved = resolveMainWindowBounds(saved, [PRIMARY_1080], PRIMARY_1080)
  assert.deepEqual(resolved, {
    x: 240,
    y: 110,
    width: 1440,
    height: 860,
    isMaximized: false
  })
})

check('最大化关闭时保留底层正常尺寸与 isMaximized 标记', () => {
  const saved = parseMainWindowState(
    JSON.stringify({ x: 180, y: 90, width: 1180, height: 760, isMaximized: true })
  )
  const resolved = resolveMainWindowBounds(saved, [PRIMARY_1080], PRIMARY_1080)
  assert.deepEqual(resolved, {
    x: 180,
    y: 90,
    width: 1180,
    height: 760,
    isMaximized: true
  })
})

check('Windows 左半屏 Aero Snap 含 7px 透明 DWM 边框时原样还原不偏移', () => {
  const snapped = sanitizeMainWindowState({
    x: -7,
    y: 0,
    width: 974,
    height: 1047,
    isMaximized: false
  })
  const resolved = resolveMainWindowBounds(snapped, [PRIMARY_1080], PRIMARY_1080)
  assert.deepEqual(resolved, {
    x: -7,
    y: 0,
    width: 974,
    height: 1047,
    isMaximized: false
  })
})

check('多屏环境下支持右侧副屏与左侧负坐标副屏原位还原', () => {
  const onRight = sanitizeMainWindowState({
    x: 2100,
    y: 120,
    width: 1600,
    height: 980,
    isMaximized: false
  })
  const resolvedRight = resolveMainWindowBounds(
    onRight,
    [PRIMARY_1080, SECONDARY_RIGHT],
    PRIMARY_1080
  )
  assert.deepEqual(resolvedRight, {
    x: 2100,
    y: 120,
    width: 1600,
    height: 980,
    isMaximized: false
  })

  const onLeft = sanitizeMainWindowState({
    x: -1600,
    y: 80,
    width: 1280,
    height: 820,
    isMaximized: false
  })
  const resolvedLeft = resolveMainWindowBounds(
    onLeft,
    [SECONDARY_LEFT, PRIMARY_1080],
    PRIMARY_1080
  )
  assert.deepEqual(resolvedLeft, {
    x: -1600,
    y: 80,
    width: 1280,
    height: 820,
    isMaximized: false
  })
})

check('拔掉外接副屏后自动回落到主屏居中且不超过主屏工作区', () => {
  const onUnplugged = sanitizeMainWindowState({
    x: 2200,
    y: 120,
    width: 1600,
    height: 960,
    isMaximized: false
  })
  const resolved = resolveMainWindowBounds(onUnplugged, [SMALL_LAPTOP], SMALL_LAPTOP)
  assert.deepEqual(resolved, {
    x: 0,
    y: 0,
    width: 1366,
    height: 728,
    isMaximized: false
  })

  const smallerOnUnplugged = sanitizeMainWindowState({
    x: 2300,
    y: 100,
    width: 1000,
    height: 700,
    isMaximized: false
  })
  const centered = resolveMainWindowBounds(smallerOnUnplugged, [PRIMARY_1080], PRIMARY_1080)
  assert.deepEqual(centered, {
    x: 460,
    y: 170,
    width: 1000,
    height: 700,
    isMaximized: false
  })
})

check('标题栏拖出屏幕上方或窗口超出当前分辨率时收回到工作区内', () => {
  const drifted = sanitizeMainWindowState({
    x: 1100,
    y: -120,
    width: 1500,
    height: 900,
    isMaximized: false
  })
  const resolved = resolveMainWindowBounds(drifted, [SMALL_LAPTOP], SMALL_LAPTOP)
  assert.equal(resolved.width, 1366)
  assert.equal(resolved.height, 728)
  assert.equal(resolved.x, 0)
  assert.equal(resolved.y, 0)
})

check('坏 JSON、极小宽高、最小化 -32000 哨兵坐标与半残坐标安全清洗', () => {
  assert.equal(parseMainWindowState('{bad json'), null)
  assert.equal(sanitizeMainWindowState({ width: 0, height: 800 }), null)
  assert.equal(sanitizeMainWindowState({ width: Number.NaN, height: 800 }), null)

  const clampedMin = sanitizeMainWindowState({
    width: 200,
    height: 150,
    x: -32000,
    y: -32000,
    isMaximized: false
  })
  assert.deepEqual(clampedMin, {
    width: MAIN_WINDOW_MIN_WIDTH,
    height: MAIN_WINDOW_MIN_HEIGHT,
    x: null,
    y: null,
    isMaximized: false
  })

  const halfCoord = sanitizeMainWindowState({ width: 1100, height: 750, x: 100 })
  assert.deepEqual(halfCoord, {
    width: 1100,
    height: 750,
    x: null,
    y: null,
    isMaximized: false
  })
})

check('isUsableWindowRect 拦截最小化哨兵与过小窗口，放行合法负坐标副屏窗口', () => {
  assert.equal(isUsableWindowRect({ x: -32000, y: -32000, width: 1200, height: 800 }), false)
  assert.equal(isUsableWindowRect({ x: 100, y: 100, width: 400, height: 300 }), false)
  assert.equal(isUsableWindowRect({ x: -1600, y: 50, width: 1200, height: 800 }), true)
})

console.log(`\n${passed} passed, ${failures.length} failed`)
if (failures.length > 0) {
  process.exit(1)
}
