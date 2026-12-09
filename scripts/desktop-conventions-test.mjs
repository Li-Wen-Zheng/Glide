#!/usr/bin/env node
/**
 * 桌面软件通用规则相关纯函数单测：
 * - 阅读位置跳转历史栈（readingHistory）
 * - 外部打开 / 文件关联 / Jump List 启动参数解析（cliFiles）
 * - SemVer 版本比较（semver）
 * - 跟随系统主题 / 恢复上次阅读 / 自动备份配置归一化（types）
 *
 * 运行：node --experimental-strip-types scripts/desktop-conventions-test.mjs
 */

import assert from 'node:assert/strict'
import {
  createReadingHistory,
  getReadingHistoryNavInfo,
  recordReadingJump,
  stepReadingHistory
} from '../src/core/readingHistory.ts'
import { isSupportedBookPath, parseLaunchArgs } from '../src/core/cliFiles.ts'
import { compareSemver, isNewerVersion, parseSemver } from '../src/core/semver.ts'
import {
  DEFAULT_AUTO_BACKUP,
  normalizeAppearance,
  normalizeAutoBackupConfig
} from '../src/core/types.ts'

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

console.log('desktop-conventions-test:')

check('阅读跳转历史：记录出发位与落点、去重、后退与前进、并在新跳转时截断前进分支', () => {
  let state = createReadingHistory()
  assert.deepEqual(getReadingHistoryNavInfo(state), {
    canBack: false,
    canForward: false,
    backLabel: undefined,
    forwardLabel: undefined
  })

  state = recordReadingJump(
    state,
    { cfi: 'epubcfi(/6/2!/4/2)', label: '第 1 章' },
    { cfi: 'epubcfi(/6/10!/4/2)', label: '第 5 章' }
  )
  assert.equal(state.entries.length, 2)
  assert.equal(state.index, 1)
  assert.equal(getReadingHistoryNavInfo(state).canBack, true)
  assert.equal(getReadingHistoryNavInfo(state).backLabel, '第 1 章')

  // 后退时若用户又往后翻了页，先把最新页压入再退回上一跳
  const back1 = stepReadingHistory(state, -1, 'epubcfi(/6/10!/4/8)')
  assert.equal(back1.entry?.cfi, 'epubcfi(/6/10!/4/2)')
  const back2 = stepReadingHistory(back1.state, -1)
  assert.equal(back2.entry?.cfi, 'epubcfi(/6/2!/4/2)')

  const fwd = stepReadingHistory(back2.state, 1)
  assert.equal(fwd.entry?.cfi, 'epubcfi(/6/10!/4/2)')
  assert.equal(getReadingHistoryNavInfo(fwd.state).canForward, true)

  // 从历史中间新跳一处：截断旧前进分支
  const branched = recordReadingJump(
    back2.state,
    { cfi: 'epubcfi(/6/2!/4/2)', label: '第 1 章' },
    { cfi: 'epubcfi(/6/20!/4/2)', label: '第 10 章' }
  )
  assert.equal(branched.entries.length, 2)
  assert.equal(branched.entries[1].cfi, 'epubcfi(/6/20!/4/2)')
  assert.equal(getReadingHistoryNavInfo(branched).canForward, false)
})

check('阅读跳转历史：超出上限自动裁剪最旧记录', () => {
  let state = createReadingHistory()
  for (let i = 0; i < 10; i += 1) {
    state = recordReadingJump(
      state,
      { cfi: `cfi-${i}` },
      { cfi: `cfi-${i + 1}` },
      4
    )
  }
  assert.equal(state.entries.length, 4)
  assert.equal(state.entries[state.entries.length - 1].cfi, 'cfi-10')
})

check('启动参数解析：识别电子书路径、大小写去重、过滤无关参数与 Jump List 意图', () => {
  assert.equal(isSupportedBookPath('C:\\Books\\Dune.EPUB'), true)
  assert.equal(isSupportedBookPath('--remote-debugging-port=9222'), false)
  assert.equal(isSupportedBookPath('C:\\Glide\\Glide.exe'), false)

  const parsed = parseLaunchArgs([
    'C:\\Program Files\\Glide\\Glide.exe',
    '--remote-debugging-port=9222',
    'D:\\Books\\Sample.epub',
    'd:\\books\\sample.epub',
    '"D:\\Books\\Notes.pdf"',
    '--open-book=book-123',
    'README.md'
  ])
  assert.deepEqual(parsed.bookFiles, ['D:\\Books\\Sample.epub', 'D:\\Books\\Notes.pdf'])
  assert.equal(parsed.openBookId, 'book-123')
  assert.equal(parsed.openReview, false)
  assert.equal(parsed.openLibrary, false)

  const reviewArgs = parseLaunchArgs(['Glide.exe', '--open-review'])
  assert.equal(reviewArgs.openReview, true)
  const libArgs = parseLaunchArgs(['Glide.exe', '--open-library'])
  assert.equal(libArgs.openLibrary, true)
})

check('SemVer 版本比较：支持 v 前缀、多段数字与预发布版判定', () => {
  assert.deepEqual(parseSemver('v0.5.4'), { major: 0, minor: 5, patch: 4, prerelease: [] })
  assert.equal(compareSemver('0.6.0', '0.5.4'), 1)
  assert.equal(compareSemver('v0.5.4', '0.5.4'), 0)
  assert.equal(compareSemver('0.5.4', '0.5.10'), -1)
  assert.equal(compareSemver('0.6.0', '0.6.0-beta.1'), 1)
  assert.equal(isNewerVersion('v0.6.0', '0.5.4'), true)
  assert.equal(isNewerVersion('0.5.4', '0.5.4'), false)
  assert.equal(isNewerVersion('invalid', '0.5.4'), false)
})

check('AppearanceSettings 与 AutoBackupConfig 归一化保持旧数据向后兼容', () => {
  const legacyApp = normalizeAppearance({ theme: 'dark', motion: 'ink' })
  assert.equal(legacyApp.followSystemTheme, false)
  assert.equal(legacyApp.reopenLastBook, true)

  const customApp = normalizeAppearance({
    theme: 'light',
    followSystemTheme: true,
    reopenLastBook: false
  })
  assert.equal(customApp.followSystemTheme, true)
  assert.equal(customApp.reopenLastBook, false)

  const defaultAuto = normalizeAutoBackupConfig(null)
  assert.deepEqual(defaultAuto, DEFAULT_AUTO_BACKUP)

  const clampedAuto = normalizeAutoBackupConfig({
    enabled: true,
    dir: '  D:\\Backups  ',
    intervalDays: 0,
    keepCount: 999,
    remindDays: -5,
    lastBackupAt: 1700000000000
  })
  assert.deepEqual(clampedAuto, {
    enabled: true,
    dir: 'D:\\Backups',
    intervalDays: 1,
    keepCount: 50,
    remindDays: 0,
    lastBackupAt: 1700000000000
  })
})

console.log(`\n${passed} passed, ${failures.length} failed`)
if (failures.length > 0) {
  process.exit(1)
}
