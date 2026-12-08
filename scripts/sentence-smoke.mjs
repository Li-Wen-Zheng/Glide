#!/usr/bin/env node
/**
 * 选句边界冒烟测试（纯函数，不碰 DOM / Electron）。
 *
 * 直接 import core/text/sentence.ts：这份算法将来 iOS 要逐字复用，
 * 所以用户截图里的每个边界都钉成断言，改实现时不能悄悄回退。
 *
 * 运行：npm.cmd run smoke:sentence
 */

import assert from 'node:assert/strict'
import { findSentenceAt } from '../src/core/text/sentence.ts'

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

/** @param {string} text @param {number} offset */
function sliceAt(text, offset) {
  const span = findSentenceAt(text, offset)
  return { ...span, text: text.slice(span.start, span.end) }
}

/**
 * 用 needle 的首次出现位置当下标，断言切出来的句子。
 * @param {string} text @param {string} needle @param {string} expected
 */
function expectSentence(text, needle, expected) {
  const offset = text.indexOf(needle)
  assert.notEqual(offset, -1, `文本里找不到 ${JSON.stringify(needle)}`)
  assert.equal(sliceAt(text, offset).text, expected)
}

// ---------------------------------------------------------------- 英文对话引号
// 用户截图原句：She 这一句不能带上一句的收尾引号
const DIALOG = `"Are you sure?" "Yes, I'm sure. Thanks." She smiled and left.`

check('a. 在 She 上取句：不带前导收尾引号', () => {
  const span = sliceAt(DIALOG, DIALOG.indexOf('She'))
  assert.equal(span.text, 'She smiled and left.')
  assert.equal(span.start, DIALOG.indexOf('She'), '起点应当正好是 S')
  assert.ok(!span.text.startsWith('"'), '不能带上一句的收尾引号')
})

check('b. `?" "Yes` 的下一句开引号必须保留', () => {
  expectSentence(DIALOG, 'Yes', `"Yes, I'm sure.`)
})

check('c. 光标停在问号后的收尾引号上：归左句', () => {
  const quote = DIALOG.indexOf('"', DIALOG.indexOf('?'))
  const span = sliceAt(DIALOG, quote)
  assert.equal(span.text, '"Are you sure?"')
})

check('d. 光标停在 Thanks 句的收尾引号上：归左句', () => {
  const quote = DIALOG.indexOf('"', DIALOG.indexOf('Thanks'))
  const span = sliceAt(DIALOG, quote)
  assert.equal(span.text, 'Thanks."')
})

check('e. `"I\'m fine." She` 在 She 上取句不带引号', () => {
  const text = `He said, "I'm fine." She turned.`
  expectSentence(text, 'She', 'She turned.')
})

// ---------------------------------------------------------------- 缩写 / 兜底
const ABBREV = 'Mr. Smith went home. He slept.'

check('f. Mr. 缩写不在点号处断句', () => {
  const span = sliceAt(ABBREV, ABBREV.indexOf('Smith'))
  assert.equal(span.text, 'Mr. Smith went home.')
  assert.equal(span.start, 0, '不能从 Smith 开始，前面的 Mr. 属于同一句')
})

check('g. 整段没有标点：返回整段', () => {
  const text = 'just a plain paragraph without any punctuation'
  assert.equal(sliceAt(text, 10).text, text)
})

check('h. 段末（offset = 文本长度）取最后一句，含收尾引号', () => {
  const text = 'He said, "I am fine."'
  assert.equal(sliceAt(text, text.length).text, text)
})

check('i. 切出来不足 6 字：退回整段', () => {
  const text = 'Hi. Go.'
  const span = sliceAt(text, text.indexOf('Go'))
  assert.equal(span.text, text)
  assert.deepEqual({ start: span.start, end: span.end }, { start: 0, end: text.length })
})

// ---------------------------------------------------------------- 中文
check('j. 中文句号断句', () => {
  const text = '今天天气很好。我们去公园散步。'
  expectSentence(text, '我们', '我们去公园散步。')
})

check('k. 中文弯引号：下一句不带前导 `”`', () => {
  const text = '他说：“你好。”她站起来走了。'
  const span = sliceAt(text, text.indexOf('她'))
  assert.equal(span.text, '她站起来走了。')
  assert.ok(!span.text.startsWith('”'), '不能带上一句的收尾弯引号')
  assert.equal(span.start, text.indexOf('她'))
})

check('l. 中英混排：英文句点后的收尾引号归左句', () => {
  const text = '他说：“Hello.” She left.'
  expectSentence(text, 'She', 'She left.')
})

// ---------------------------------------------------------------- 结果
const total = passed + failures.length
if (failures.length) {
  console.error(`\n失败 ${failures.length} / ${total} 项`)
  process.exit(1)
}
console.log(`\n选句冒烟：${passed} / ${total} 项全部通过`)
