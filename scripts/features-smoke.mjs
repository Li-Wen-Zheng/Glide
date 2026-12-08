#!/usr/bin/env node
/**
 * 三大新功能真实 Electron CDP 端到端冒烟验证：
 *   1. 仿真翻页（点击 + 跟手拖拽 + 弯曲变形 + 阴影 + 取消回弹 + 减弱动效降级）
 *   2. 阅读时长统计（实时计数 + 跨零点整段算开始那天 + 书籍详情累计/按天列表/日历热力图）
 *   3. 书库右键菜单导出 Markdown（单本 + 多本文件夹批量 + 笔记/阅读时长/每日明细可勾选）
 *
 * 第 3 项要给导出接口传确定路径（原生保存对话框没法被 CDP 驱动），而主进程默认忽略
 * 渲染层给的路径（见 src/main/paths.ts 的 allowsExplicitPaths）。所以被测的 Electron
 * 必须带 GLIDE_ALLOW_EXPLICIT_PATHS=1 启动，否则会卡在系统对话框上。
 */

import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { unzipSync, zipSync, strFromU8, strToU8 } from 'fflate'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const CDP_PORT = Number(process.env.CDP_PORT ?? 9225)
const BOOK_PATH = join(ROOT, 'test-books', 'glide-sample.epub')
const OUT_DIR = join(ROOT, '.tmp', 'features')
rmSync(OUT_DIR, { recursive: true, force: true })
mkdirSync(OUT_DIR, { recursive: true })

const steps = []
const record = (name, ok, detail) => {
  steps.push({ name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail === undefined ? '' : ' :: ' + JSON.stringify(detail)}`)
}

const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json()
const page = targets.find((t) => t.type === 'page')
if (!page) throw new Error(`No CDP page target found on port ${CDP_PORT}`)

const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((resolve, reject) => {
  ws.addEventListener('open', resolve, { once: true })
  ws.addEventListener('error', reject, { once: true })
})

let seq = 0
const pending = new Map()
ws.addEventListener('message', (event) => {
  const msg = JSON.parse(event.data)
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id)
    pending.delete(msg.id)
    msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result)
  }
})

const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = ++seq
    pending.set(id, { resolve, reject })
    ws.send(JSON.stringify({ id, method, params }))
  })

async function evaluate(expression) {
  const res = await send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
    userGesture: true
  })
  if (res.exceptionDetails) {
    throw new Error(res.exceptionDetails.exception?.description ?? res.exceptionDetails.text)
  }
  return res.result.value
}

async function screenshot(name) {
  const shot = await send('Page.captureScreenshot', { format: 'png' })
  const out = join(OUT_DIR, `${name}.png`)
  writeFileSync(out, Buffer.from(shot.data, 'base64'))
  return out
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function waitFor(fnExpr, timeoutMs = 10000, intervalMs = 60) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const val = await evaluate(fnExpr)
    if (val) return val
    await sleep(intervalMs)
  }
  throw new Error(`waitFor timeout: ${fnExpr}`)
}

async function mouseMove(x, y, buttons = 0) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, buttons })
}
async function mouseDown(x, y, button = 'left') {
  await send('Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x,
    y,
    button,
    buttons: button === 'right' ? 2 : 1,
    clickCount: 1
  })
}
async function mouseUp(x, y, button = 'left') {
  await send('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x,
    y,
    button,
    buttons: 0,
    clickCount: 1
  })
}
async function mouseClick(x, y, button = 'left') {
  await mouseMove(x, y)
  await mouseDown(x, y, button)
  await sleep(40)
  await mouseUp(x, y, button)
}

async function pressKey(key, code = key) {
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key, code })
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code })
}

try {
  await send('Page.enable')
  await send('Emulation.setEmulatedMedia', {
    media: '',
    features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }]
  })

  await waitFor(`(() => Boolean(document.querySelector('.library') && window.api?.books?.import))()`, 15000)

  // 1. 导入两本书：样书 1 + 修改 OPF 标题生成的样书 2
  const book1Bytes = new Uint8Array(readFileSync(BOOK_PATH))
  const unzipped = unzipSync(book1Bytes)
  const modded = {}
  for (const [k, v] of Object.entries(unzipped)) {
    if (k.endsWith('.opf')) {
      let opf = strFromU8(v)
      opf = opf.replace(/<dc:title>[^<]*<\/dc:title>/, '<dc:title>The Second Voyage</dc:title>')
      opf = opf.replace(/<\/metadata>/, '<dc:identifier>urn:glide:second-voyage</dc:identifier></metadata>')
      modded[k] = strToU8(opf)
    } else {
      modded[k] = v
    }
  }
  const book2Bytes = zipSync(modded)

  const imported = await evaluate(`(async () => {
    const b1 = new Uint8Array(${JSON.stringify(Array.from(book1Bytes))})
    const b2 = new Uint8Array(${JSON.stringify(Array.from(book2Bytes))})
    const r1 = await window.api.books.import('glide-sample.epub', b1)
    const r2 = await window.api.books.import('second-voyage.epub', b2)
    await window.api.books.saveMeta(r1.bookId, { title: 'The Quiet Harbor', author: 'Lin Yu' }, null)
    await window.api.books.saveMeta(r2.bookId, { title: 'The Second Voyage', author: 'Lin Yu' }, null)
    return { id1: r1.bookId, id2: r2.bookId }
  })()`)
  await evaluate(`location.reload()`)
  await waitFor(`(() => document.querySelectorAll('.book-card').length >= 2)()`, 15000)
  record('书库导入两本测试书', true, imported)

  // 2. 打开书 1：验证默认仿真翻页、点击触发、外侧空白点击、跟手拖拽（取消 & 提交 & 回翻）、reduced-motion
  await evaluate(`document.querySelector('[data-book-id="' + ${JSON.stringify(imported.id1)} + '"] .book-card__open').click()`)
  await waitFor(`(() => Boolean(document.querySelector('.reader') && document.querySelector('.reader__folio b') && !document.querySelector('.book-stage')))()`, 15000)
  // 等全书页数统计与首次截图预热完成，避免页码重映射干扰
  await waitFor(`(() => { const p = document.querySelector('.reader__pages')?.textContent ?? ''; return p.includes('/') && !p.includes('计算页数'); })()`, 10000)
  await sleep(750)

  const initStyle = await evaluate(`window.api.settings.getReaderStyle(${JSON.stringify(imported.id1)})`)
  record('默认翻页模式为仿真 curl', initStyle.pageTurn === 'curl', initStyle.pageTurn)

  const pageText = () =>
    evaluate(`(() => ({
      left: document.querySelector('.reader__folio--left b')?.textContent?.trim() ?? '',
      right: document.querySelector('.reader__folio--right b')?.textContent?.trim() ?? '',
      frac: document.querySelector('.reader__pct')?.textContent?.trim() ?? ''
    }))()`)

  const stageRect = await evaluate(`(() => {
    const r = document.querySelector('.reader__host').getBoundingClientRect()
    return { left: r.left, top: r.top, width: r.width, height: r.height, right: r.right, bottom: r.bottom }
  })()`)

  // 先翻两下进入正文密集页（第 5-6 页）
  for (let i = 0; i < 2; i++) {
    await evaluate(`document.querySelector('.reader__page-btn--next').click()`)
    await sleep(620)
  }
  await sleep(650)

  const pBeforeClick = await pageText()
  // 点右侧翻页键触发
  await evaluate(`document.querySelector('.reader__page-btn--next').click()`)
  let clickSawCanvas = false
  let clickShotTaken = false
  for (let i = 0; i < 16; i++) {
    await sleep(32)
    const hasCurl = await evaluate(`Boolean(document.querySelector('.turn__curl-canvas'))`)
    if (hasCurl) {
      clickSawCanvas = true
      if (i >= 5 && !clickShotTaken) {
        clickShotTaken = true
        await screenshot('1a-curl-click-mid')
      }
    }
  }
  await waitFor(`(() => !document.querySelector('.turn__curl-canvas'))()`, 4000)
  const pAfterClick = await pageText()
  record('点击翻页按钮触发仿真卷曲且翻到下一页', clickSawCanvas && pAfterClick.left !== pBeforeClick.left, {
    clickSawCanvas,
    from: pBeforeClick,
    to: pAfterClick
  })

  // 左翼空白点击返回上一页（避开中间 86px 按钮，点下方空白外缘 y = 76%）
  await sleep(600)
  await mouseClick(stageRect.left + 22, stageRect.top + stageRect.height * 0.76)
  let prevClickSaw = false
  for (let i = 0; i < 14; i++) {
    await sleep(30)
    if (await evaluate(`Boolean(document.querySelector('.turn__curl-canvas'))`)) prevClickSaw = true
  }
  await waitFor(`(() => !document.querySelector('.turn__curl-canvas'))()`, 4000)
  const pAfterPrevClick = await pageText()
  record('左侧外缘空白点击触发仿真回翻上一页', prevClickSaw && pAfterPrevClick.left === pBeforeClick.left, {
    prevClickSaw,
    restored: pAfterPrevClick
  })

  // 快速连续翻页 + 翻页键全程不闪检验：
  // 在翻页中与 420ms 预取截图期间持续采样翻页键计算样式，断言绝不隐藏或掉透明度；
  // 连点 3 次（120ms 间隔，故意打断未结束的卷曲动画）必须精准连翻 3 屏不丢页。
  await sleep(300)
  const rapidBefore = await pageText()
  await evaluate(`(() => {
    window.__btnFlicker = false
    const timer = window.setInterval(() => {
      for (const btn of document.querySelectorAll('.reader__page-btn')) {
        const cs = getComputedStyle(btn)
        if (cs.visibility !== 'visible' || parseFloat(cs.opacity) < 0.45) {
          window.__btnFlicker = true
        }
      }
    }, 25)
    window.__stopBtnWatch = () => window.clearInterval(timer)
  })()`)
  for (let i = 0; i < 3; i++) {
    await evaluate(`document.querySelector('.reader__page-btn--next').click()`)
    if (i < 2) await sleep(120)
  }
  await waitFor(`(() => !document.querySelector('.turn__curl-canvas'))()`, 4000)
  await sleep(600) // 覆盖 420ms 后 scheduleSnapshot 预取截图窗口
  const btnFlickered = await evaluate(`(() => { window.__stopBtnWatch?.(); return Boolean(window.__btnFlicker) })()`)
  const rapidAfter = await pageText()
  record(
    '快速连续点击 3 次连翻 3 屏不丢页且翻页键全程不闪烁',
    !btnFlickered && Number(rapidAfter.left) === Number(rapidBefore.left) + 6,
    {
      btnFlickered,
      from: rapidBefore,
      to: rapidAfter
    }
  )
  // 连点 3 次回翻回原页（校验反向快速连翻同样不丢页）
  for (let i = 0; i < 3; i++) {
    await evaluate(`document.querySelector('.reader__page-btn--prev').click()`)
    if (i < 2) await sleep(120)
  }
  await waitFor(`(() => !document.querySelector('.turn__curl-canvas'))()`, 4000)

  // 拖拽跟手测试 A：从右缘拖到约 24% 停住并截图，校验：
  // 1) 无 host--turning（不重构 iframe 合成层免闪烁），有 stage--turning（语义态）且翻页键依然稳态可见
  // 2) 高频 mousemove 合帧防抖（15 次连续移动总阻塞 < 30ms）
  await sleep(650)
  const dragCancelBefore = await pageText()
  const startX = stageRect.right - 20
  const dragY = stageRect.top + stageRect.height * 0.62
  await mouseMove(startX, dragY)
  await mouseDown(startX, dragY, 'left')
  for (const dx of [-30, -90, -160, -250]) {
    await mouseMove(startX + dx, dragY - 8, 1)
    await sleep(45)
  }
  await sleep(120)
  const dragHoldCanvas = await evaluate(`(() => {
    const c = document.querySelector('.turn__curl-canvas')
    if (!c) return null
    const hostTurning = Boolean(document.querySelector('.reader__host')?.classList.contains('reader__host--turning'))
    const stageTurning = Boolean(document.querySelector('.reader__stage')?.classList.contains('reader__stage--turning'))
    const parentLiterata = Boolean(document.fonts && document.fonts.check('16px Literata'))
    const t0 = performance.now()
    for (let i = 0; i < 15; i++) {
      window.dispatchEvent(new MouseEvent('mousemove', { clientX: ${Math.round(startX - 250)} + (i % 4), clientY: ${Math.round(dragY - 8)} + (i % 3), bubbles: true }))
    }
    const burstMs = Math.round((performance.now() - t0) * 100) / 100
    return { w: c.width, h: c.height, hostTurning, stageTurning, parentLiterata, burstMs }
  })()`)
  await screenshot('1b-curl-drag-hold')
  // 拖回右缘并松手取消
  await mouseMove(stageRect.right - 8, dragY, 1)
  await sleep(45)
  await mouseUp(stageRect.right - 8, dragY, 'left')
  await waitFor(`(() => !document.querySelector('.turn__curl-canvas') && !document.querySelector('.reader__stage--turning') && !document.querySelector('.reader__host--turning'))()`, 4000)
  await sleep(220)
  const dragCancelAfter = await pageText()
  record(
    '拖拽跟手停顿保留柔和曲率、免闪烁层切换与防抖响应且取消保持原页',
    Boolean(dragHoldCanvas) &&
      dragHoldCanvas.hostTurning === false &&
      dragHoldCanvas.stageTurning === true &&
      dragHoldCanvas.parentLiterata === true &&
      dragHoldCanvas.burstMs < 30 &&
      dragCancelAfter.left === dragCancelBefore.left,
    {
      dragHoldCanvas,
      page: dragCancelAfter
    }
  )

  // 拖拽跟手测试 B：从右下角拖过阈值（dx 约 68% 舞台宽），截图并松手提交下一页
  await sleep(650)
  const cornerStartX = stageRect.right - 18
  const cornerStartY = stageRect.bottom - 95
  await mouseMove(cornerStartX, cornerStartY)
  await mouseDown(cornerStartX, cornerStartY, 'left')
  for (const frac of [0.08, 0.22, 0.42, 0.56, 0.68]) {
    await mouseMove(cornerStartX - stageRect.width * frac, cornerStartY - 35 * frac, 1)
    await sleep(45)
  }
  await sleep(80)
  const commitCanvasPresent = await evaluate(`Boolean(document.querySelector('.turn__curl-canvas'))`)
  await screenshot('1c-curl-drag-corner-commit')
  await mouseUp(cornerStartX - stageRect.width * 0.68, cornerStartY - 24, 'left')
  await waitFor(`(() => !document.querySelector('.turn__curl-canvas'))()`, 4000)
  await sleep(180)
  const afterCommit = await pageText()
  record('拖拽跟手越过阈值松手顺利翻到下一页', commitCanvasPresent && afterCommit.left !== dragCancelBefore.left, {
    from: dragCancelBefore,
    to: afterCommit
  })

  // 拖拽跟手测试 C：从左下空白边缘向右拖回上一页
  await sleep(650)
  const leftStartX = stageRect.left + 18
  const leftY = stageRect.top + stageRect.height * 0.76
  await mouseMove(leftStartX, leftY)
  await mouseDown(leftStartX, leftY, 'left')
  for (const frac of [0.08, 0.2, 0.36]) {
    await mouseMove(leftStartX + stageRect.width * frac, leftY, 1)
    await sleep(45)
  }
  const revCanvasPresent = await evaluate(`Boolean(document.querySelector('.turn__curl-canvas'))`)
  await mouseUp(leftStartX + stageRect.width * 0.36, leftY, 'left')
  await waitFor(`(() => !document.querySelector('.turn__curl-canvas'))()`, 4000)
  await sleep(180)
  const afterRev = await pageText()
  record('左侧右拖跟手翻回上一页', revCanvasPresent && afterRev.left === dragCancelBefore.left, {
    revCanvasPresent,
    restored: afterRev
  })

  // 减弱动效：不挂载卷曲画布仍正常翻页
  await send('Emulation.setEmulatedMedia', {
    media: '',
    features: [{ name: 'prefers-reduced-motion', value: 'reduce' }]
  })
  await sleep(250)
  const beforeReduced = await pageText()
  await evaluate(`document.querySelector('.reader__page-btn--next').click()`)
  await sleep(180)
  const reducedCanvas = await evaluate(`Boolean(document.querySelector('.turn__curl-canvas'))`)
  const afterReduced = await pageText()
  record('prefers-reduced-motion 下关闭卷曲动画并立即翻页', !reducedCanvas && afterReduced.left !== beforeReduced.left, {
    reducedCanvas,
    from: beforeReduced,
    to: afterReduced
  })
  await send('Emulation.setEmulatedMedia', {
    media: '',
    features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }]
  })

  // 为书 1 添加一条带笔记的高亮，同时保证阅读器已活跃超过 2 秒以便计时器落盘
  await sleep(1500)
  await evaluate(`(async () => {
    await window.api.highlights.create({
      bookId: ${JSON.stringify(imported.id1)},
      chapterIndex: 1,
      chapterLabel: 'Chapter 1',
      cfiStart: 'epubcfi(/6/4!/4/2:0)',
      cfiEnd: 'epubcfi(/6/4!/4/2:18)',
      quote: 'A morning mist lingered along the pier as the harbor bell rang.',
      prefix: '',
      suffix: '',
      kind: 'note',
      color: 'green',
      style: 'underline',
      note: '测试导出的第一条读书笔记。'
    })
  })()`)

  // 3. 返回书库（触发 readingTime.flush），等合书过场卸掉再继续，并补充一条跨零点会话验证归属规则
  await evaluate(`document.querySelector('.reader__back')?.click()`)
  await waitFor(`(() => Boolean(document.querySelector('.library') && !document.querySelector('.book-stage')))()`, 12000)
  await sleep(250)

  const liveStats = await evaluate(`window.api.readingTime.getBookStats(${JSON.stringify(imported.id1)})`)
  record('阅读器实时阅读时长自动落库', liveStats.totalSeconds >= 2, liveStats)

  const crossInfo = await evaluate(`(async () => {
    const now = new Date()
    const yStart = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 23, 40, 0)
    const yEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 30, 0)
    const pad = (n) => String(n).padStart(2, '0')
    const yKey = yStart.getFullYear() + '-' + pad(yStart.getMonth() + 1) + '-' + pad(yStart.getDate())
    await window.api.readingTime.record({
      sessionId: 'smoke-cross-midnight-1',
      bookId: ${JSON.stringify(imported.id1)},
      startedAt: yStart.getTime(),
      endedAt: yEnd.getTime(),
      durationSeconds: 3000
    })
    const stats = await window.api.readingTime.getBookStats(${JSON.stringify(imported.id1)})
    return { yKey, stats }
  })()`)
  const yDayRow = crossInfo.stats.daily.find((d) => d.day === crossInfo.yKey)
  record('跨零点连续阅读整段 3000 秒只算入开始那天', yDayRow?.durationSeconds === 3000 && yDayRow?.crossMidnightCount === 1, crossInfo)

  // 4. 在书库中右键第一本书 → 验证右键菜单 + 书籍详情热力图 + 按天列表
  const cardBox = await evaluate(`(() => {
    const r = document.querySelector('[data-book-id="' + ${JSON.stringify(imported.id1)} + '"]').getBoundingClientRect()
    return { x: r.left + r.width * 0.5, y: r.top + r.height * 0.45 }
  })()`)
  await mouseClick(cardBox.x, cardBox.y, 'right')
  await waitFor(`(() => Boolean(document.querySelector('.book-ctx-menu')))()`, 4000)
  await sleep(240)
  await screenshot('2a-library-context-menu')
  const menuText = await evaluate(`document.querySelector('.book-ctx-menu')?.textContent ?? ''`)
  record(
    '书库右键书卡弹出含详情/单本导出/批量导出的菜单',
    menuText.includes('书籍详情') && menuText.includes('导出 Markdown') && menuText.includes('批量导出'),
    menuText
  )

  // 点「书籍详情与时长」
  await evaluate(`Array.from(document.querySelectorAll('.book-ctx-menu__item')).find(b => b.textContent.includes('书籍详情'))?.click()`)
  await waitFor(`(() => Boolean(document.querySelector('.modal--book-detail .heatmap__cell')))()`, 5000)
  await sleep(240)
  const detailDom = await evaluate(`(() => {
    const yKey = ${JSON.stringify(crossInfo.yKey)}
    const cell = document.querySelector('.heatmap__cell[data-day="' + yKey + '"]')
    const row = document.querySelector('.daily-row[data-day="' + yKey + '"]')
    return {
      kpis: Array.from(document.querySelectorAll('.book-detail__kpi-value')).map(e => e.textContent),
      weeks: document.querySelectorAll('.heatmap__week').length,
      cellLevel: cell?.getAttribute('data-level'),
      rowText: row?.textContent,
      hasCrossBadge: Boolean(row?.querySelector('.daily-row__tag--cross'))
    }
  })()`)
  // 点昨天热力图格子，断言下方列表对应行被高亮选中
  await evaluate(`document.querySelector('.heatmap__cell[data-day="' + ${JSON.stringify(crossInfo.yKey)} + '"]')?.click()`)
  await sleep(150)
  const rowSelected = await evaluate(
    `document.querySelector('.daily-row[data-day="' + ${JSON.stringify(crossInfo.yKey)} + '"]')?.classList.contains('is-selected')`
  )
  await screenshot('2b-book-detail-heatmap')
  record(
    '书籍详情显示累计+按天列表+全年热力图且可点击联动高亮',
    detailDom.weeks >= 52 && detailDom.cellLevel === '3' && detailDom.hasCrossBadge && Boolean(rowSelected),
    { detailDom, rowSelected }
  )
  await pressKey('Escape', 'Escape')
  await waitFor(`(() => !document.querySelector('.modal--book-detail'))()`, 3000)

  // 5. 再右键书 1 → 导出弹窗 UI（单本 / 多本切换 + 3 项复选框）+ 真实落盘验证
  await mouseClick(cardBox.x, cardBox.y, 'right')
  await waitFor(`(() => Boolean(document.querySelector('.book-ctx-menu')))()`, 3000)
  await evaluate(`Array.from(document.querySelectorAll('.book-ctx-menu__item')).find(b => b.textContent.includes('导出 Markdown'))?.click()`)
  await waitFor(`(() => Boolean(document.querySelector('.modal--book-export')))()`, 4000)
  await sleep(240)
  await screenshot('3a-export-modal-single')

  // 取消勾选全部 3 个复选框 → 提交按钮必须禁用
  await evaluate(`document.querySelectorAll('.book-export__check input[type="checkbox"]').forEach(cb => cb.click())`)
  const allUncheckedDisabled = await evaluate(`Boolean(document.querySelector('.modal--book-export .btn--primary')?.disabled)`)
  // 切到多本批量 tab 并截图
  await evaluate(`Array.from(document.querySelectorAll('.book-export__tab')).find(b => b.textContent.includes('多本'))?.click()`)
  const batchCheckCount = await evaluate(`document.querySelectorAll('.book-export__book-row').length`)
  await screenshot('3b-export-modal-batch')
  record('导出弹窗支持三项复选框全选校验及单本/多本切换', allUncheckedDisabled && batchCheckCount >= 2, {
    allUncheckedDisabled,
    batchCheckCount
  })
  await pressKey('Escape', 'Escape')
  await waitFor(`(() => !document.querySelector('.modal--book-export'))()`, 3000)

  // 真实通过主进程导出：选择性勾选（不含笔记）、全勾选、多本文件夹批量导出
  const singleNoNotesPath = join(OUT_DIR, 'single-no-notes.md')
  const singleAllPath = join(OUT_DIR, 'single-all.md')
  const batchDir = join(OUT_DIR, 'batch-folder')

  const exportResults = await evaluate(`(async () => {
    const rPartial = await window.api.books.exportMarkdown(
      ${JSON.stringify(imported.id1)},
      { includeNotes: false, includeDuration: true, includeDaily: true },
      ${JSON.stringify(singleNoNotesPath)}
    )
    const rAll = await window.api.books.exportMarkdown(
      ${JSON.stringify(imported.id1)},
      { includeNotes: true, includeDuration: true, includeDaily: true },
      ${JSON.stringify(singleAllPath)}
    )
    const rBatch = await window.api.books.exportBatchMarkdown(
      [${JSON.stringify(imported.id1)}, ${JSON.stringify(imported.id2)}],
      { includeNotes: true, includeDuration: true, includeDaily: false },
      ${JSON.stringify(batchDir)}
    )
    return { rPartial, rAll, rBatch }
  })()`)

  const partialMd = readFileSync(singleNoNotesPath, 'utf8')
  const allMd = readFileSync(singleAllPath, 'utf8')
  const batchFiles = existsSync(batchDir) ? readdirSync(batchDir).sort() : []
  const batchMd1 = batchFiles.length ? readFileSync(join(batchDir, batchFiles[0]), 'utf8') : ''

  record(
    '单本 Markdown 选择性导出（不勾选笔记 / 全勾选）内容准确落盘',
    partialMd.includes('## 阅读时长') &&
      partialMd.includes('## 每日明细') &&
      partialMd.includes('含跨零点整段计入') &&
      !partialMd.includes('## 笔记与高亮') &&
      allMd.includes('## 笔记与高亮') &&
      allMd.includes('测试导出的第一条读书笔记。'),
    { bytesPartial: partialMd.length, bytesAll: allMd.length }
  )

  record(
    '多本批量导出每本书生成独立 .md 文件放进同一文件夹并遵守勾选项',
    !exportResults.rBatch.canceled &&
      batchFiles.length === 2 &&
      batchFiles.every((f) => f.endsWith('.md')) &&
      batchMd1.includes('## 阅读时长') &&
      batchMd1.includes('## 笔记与高亮') &&
      !batchMd1.includes('## 每日明细'),
    { batchFiles, rBatch: exportResults.rBatch }
  )

  const failed = steps.filter((s) => !s.ok)
  console.log(`\nSummary: ${steps.length - failed.length}/${steps.length} PASS`)
  if (failed.length) process.exitCode = 1
} finally {
  ws.close()
}
