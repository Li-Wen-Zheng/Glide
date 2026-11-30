// AYreader 端到端冒烟测试：通过 Chrome DevTools Protocol 驱动真实运行的应用，
// 走完「拖入 EPUB → 导入 → 元数据回填 → 打开阅读 → 翻页 → 目录 → 排版 → 进度落库 → 重开恢复」。
//
// 为什么要有这个脚本：这些行为只能在真实 Electron 里验证，类型检查和打包都测不出来。
// 每次改阅读器、导入流程或进度逻辑，跑一遍比手点可靠。
//
// 用法：
//   1) 先启动应用，并打开远程调试端口：
//        npm run dev -- -- --remote-debugging-port=9222
//        （打包版则：AYreader.exe --remote-debugging-port=9223）
//   2) 再跑：
//        npm run smoke                       # 默认连 9222
//        $env:CDP_PORT=9223; npm run smoke   # 连打包版
//
// 注意：脚本会真的往书库里导入一本样书，建议在测试用的数据目录上跑。

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const CDP_PORT = Number(process.env.CDP_PORT ?? 9222)
const BOOK = process.env.SMOKE_BOOK ?? join(ROOT, 'test-books', 'ayreader-sample.epub')
const BOOK_NAME = basename(BOOK)
/** 样书是我们自己造的，可以断言到具体标题；换成真书时只做通用断言 */
const usingSampleBook = BOOK_NAME === 'ayreader-sample.epub'
const OUT_DIR = join(ROOT, '.tmp')
mkdirSync(OUT_DIR, { recursive: true })

const steps = []
const record = (name, ok, detail) => {
  steps.push({ name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail === undefined ? '' : ' :: ' + JSON.stringify(detail)}`)
}

const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json()
const page = targets.find((t) => t.type === 'page')
if (!page) throw new Error('没有找到可调试的页面，确认应用已带 --remote-debugging-port 启动')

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
  writeFileSync(join(OUT_DIR, name), Buffer.from(shot.data, 'base64'))
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const waitFor = (expression, timeout = 20000) => `
  new Promise((resolve) => {
    const t0 = Date.now()
    const tick = () => {
      let ok = false
      try { ok = !!(${expression}) } catch (e) { ok = false }
      if (ok) return resolve('ok')
      if (Date.now() - t0 > ${timeout}) return resolve('timeout')
      setTimeout(tick, 200)
    }
    tick()
  })
`

/** 等一个**异步**条件成立（比如要 await IPC 才能读到的设置值） */
const waitValue = (expression, timeout = 15000) => `
  new Promise((resolve) => {
    const t0 = Date.now()
    const tick = async () => {
      let value = null
      try { value = await (${expression}) } catch (e) { value = null }
      if (value) return resolve('ok')
      if (Date.now() - t0 > ${timeout}) return resolve('timeout')
      setTimeout(tick, 200)
    }
    tick()
  })
`

try {
  await send('Page.enable')
  await send('Runtime.enable')

  // 0. 先回到干净的书库页（上一轮可能停在阅读器里）
  await send('Page.reload')
  await sleep(3000)
  const atLibrary = await evaluate(waitFor(`document.querySelector('.library')`, 15000))
  record('书库页渲染', atLibrary === 'ok', atLibrary)
  await screenshot('smoke-1-library-empty.png')

  // 0b. 排版重置成默认值：新书会继承"最近一次使用"的全局排版，
  //     上一次跑留下的字号/字体/翻页动画会让下面的默认值断言（Literata、默认直接翻页）随机失败。
  await evaluate(`window.api.settings.saveReaderStyle({
    fontSize: 18, lineHeight: 1.7, paragraphSpacing: 0.6, fontFamily: 'serif',
    latinFont: 'literata', theme: 'light', justify: true, flow: 'paginated', pageTurn: 'instant'
  })`)
  await sleep(200)

  // 1. 模拟拖入文件（走真实的 drop 处理链路，而不是直接调 IPC）
  //    先清掉同名样书：否则第二次运行会命中上次的进度，"首次打开从开头"必然失败
  if (usingSampleBook) {
    const removed = await evaluate(`(async () => {
      const books = await window.api.books.list()
      const stale = books.filter(b => b.title === 'The Quiet Harbor')
      for (const b of stale) await window.api.books.remove(b.id)
      return stale.length
    })()`)
    if (removed > 0) {
      await send('Page.reload')
      await sleep(2500)
      await evaluate(waitFor(`document.querySelector('.library')`, 15000))
    }
    record('清理上次的样书记录', true, { removed })
  }

  const b64 = readFileSync(BOOK).toString('base64')
  const dropped = await evaluate(`(() => {
    const b64 = ${JSON.stringify(b64)}
    const bin = atob(b64)
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
    const file = new File([bytes], ${JSON.stringify(BOOK_NAME)}, { type: 'application/epub+zip' })
    const dt = new DataTransfer()
    dt.items.add(file)
    const target = document.querySelector('.library')
    target.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }))
    target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }))
    return 'dispatched'
  })()`)
  record('拖入文件', dropped === 'dispatched', dropped)

  // 2. 等卡片出现（导入 + foliate 解析元数据 + 回填都在这段里完成）
  const card = await evaluate(waitFor(`document.querySelector('.book-card')`, 25000))
  record('导入后出现书卡', card === 'ok', card)

  // 书卡出现 ≠ 元数据就绪：标题/作者是随后由 foliate 解析回填的，必须等它落库
  const settled = await evaluate(`
    new Promise((resolve) => {
      const t0 = Date.now()
      const tick = async () => {
        const books = await window.api.books.list()
        const newest = [...books].sort((a, b) => b.addedAt - a.addedAt)[0]
        if (newest && (newest.author || newest.hasCover)) return resolve('ok')
        if (Date.now() - t0 > 25000) return resolve('timeout')
        setTimeout(tick, 300)
      }
      tick()
    })
  `)
  record('元数据解析完成（等标题/封面落库）', settled === 'ok', settled)

  const libState = await evaluate(`(async () => {
    const books = await window.api.books.list()
    // 按"最近导入"取，而不是取第一张卡：书库里可能还有别的书
    const sorted = [...books].sort((a, b) => b.addedAt - a.addedAt)
    const first = sorted[0] ?? null
    const cards = Array.from(document.querySelectorAll('.book-card'))
    const card = cards.find(c => c.querySelector('.book-card__title')?.textContent === first?.title) ?? cards[0]
    return {
      count: books.length,
      title: first?.title ?? null,
      author: first?.author ?? null,
      hasCover: first?.hasCover ?? false,
      id: first?.id ?? null,
      cardTitle: card?.querySelector('.book-card__title')?.textContent ?? null,
      coverImg: !!card?.querySelector('img.book-cover')
    }
  })()`)
  if (usingSampleBook) {
    record(
      '元数据回填（标题/作者来自 EPUB 而非文件名）',
      libState.title === 'The Quiet Harbor' && libState.author === 'Lin Yu',
      libState
    )
  } else {
    // 真书的标题/作者不可预知，只验证"确实解析出来了，不是文件名占位"
    record(
      '元数据已解析（非文件名占位）',
      !!libState.title && !libState.title.toLowerCase().endsWith('.epub') && !!libState.author,
      libState
    )
  }
  record(
    '封面已解析并渲染',
    libState.hasCover === true && libState.coverImg === true,
    { hasCover: libState.hasCover, coverImg: libState.coverImg }
  )
  await screenshot('smoke-2-library-with-book.png')

  // 3. 打开阅读器
  //    按标题定位卡片：书库里可能有多本书，第一张不一定是刚导入的
  const bookTitle = libState.title
  const clickBook = `(() => {
    const cards = Array.from(document.querySelectorAll('.book-card'))
    const target = cards.find(c => c.querySelector('.book-card__title')?.textContent === ${JSON.stringify(bookTitle)})
      ?? cards[0]
    target?.querySelector('.book-card__open').click()
    return !!target
  })()`
  await evaluate(clickBook)
  // 打开前先看有没有历史进度，决定这条断言该检查"从头开始"还是"回到原位"
  const priorProgress = await evaluate(
    `(async () => window.api.progress.get(${JSON.stringify(libState.id)}))()`
  )
  const opened = await evaluate(
    waitFor(`document.querySelector('foliate-view') && !document.querySelector('.reader__overlay')`, 25000)
  )
  record('打开阅读器', opened === 'ok', opened)

  const readState = await evaluate(`(() => {
    const host = document.querySelector('.reader__host')
    const view = host?.querySelector('foliate-view')
    return {
      title: document.querySelector('.reader__title')?.textContent ?? null,
      percent: document.querySelector('.reader__percent')?.textContent ?? null,
      viewHeight: view?.getBoundingClientRect().height ?? 0,
      viewWidth: view?.getBoundingClientRect().width ?? 0
    }
  })()`)
  record('阅读器渲染出可见页面区域', readState.viewHeight > 200 && readState.viewWidth > 300, readState)
  if (priorProgress && typeof priorProgress.fraction === 'number' && priorProgress.fraction > 0) {
    const shown = Number.parseInt(readState.percent ?? '-1', 10)
    record('已有进度时打开回到原位置', Math.abs(shown - Math.round(priorProgress.fraction * 100)) <= 2, {
      stored: priorProgress.fraction,
      shown: readState.percent
    })
  } else {
    // 新书第一次打开必须从头开始；显示 40%+ 说明进度计算或恢复逻辑有问题
    record('新书首次打开从开头开始', Number.parseInt(readState.percent ?? '999', 10) <= 6, {
      percent: readState.percent
    })
  }
  await screenshot('smoke-3-reader-page1.png')

  // 3b. 全书页码：后台逐章量完才准，这里等它算出来
  const pagesWait = await evaluate(
    waitFor(`/\\d+\\s*\\/\\s*\\d+\\s*页/.test(document.querySelector('.reader__pages')?.textContent ?? '')`, 45000)
  )
  const pagesText = await evaluate(`document.querySelector('.reader__pages')?.textContent ?? ''`)
  const pagesMatch = pagesText.match(/(\d+)\s*\/\s*(\d+)/)
  record(
    '右下角显示全书页码',
    pagesWait === 'ok' && !!pagesMatch && Number(pagesMatch[2]) >= Number(pagesMatch[1]),
    { pagesText }
  )
  const totalBefore = pagesMatch ? Number(pagesMatch[2]) : 0

  // 4. 翻页（走键盘事件，验证真实交互路径）
  const before = await evaluate(`document.querySelector('.reader__percent').textContent`)
  let sawTurnLayer = false
  for (let i = 0; i < 4; i++) {
    await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }))`)
    // 真实截图层要等 captureStage，fallback 是同步挂上的：两种都算通过
    for (let wait = 0; wait < 10; wait += 1) {
      if (
        await evaluate(
          // 三种翻页都会留下痕迹：截图纸页/纸幕是覆盖层的子节点，
          // 没有截图时是整块书页在动（host 上挂 --turning）
          `Boolean(
            document.querySelector('.reader__turn-layer > *') ||
            document.querySelector('.reader__host--turning')
          )`
        )
      ) {
        sawTurnLayer = true
        break
      }
      await sleep(30)
    }
    await sleep(420)
  }
  await sleep(900)
  const after = await evaluate(`document.querySelector('.reader__percent').textContent`)
  record('翻页改变进度', before !== after, { before, after })
  // 默认是"直接翻页"：不挂任何覆盖层、不截图，翻完就走
  record('默认直接翻页不挂动画层', sawTurnLayer === false, { sawTurnLayer })
  await screenshot('smoke-4-reader-paged.png')

  // 5. 目录面板
  await evaluate(
    `Array.from(document.querySelectorAll('.reader__actions .btn')).find(b => b.textContent.includes('目录')).click()`
  )
  const tocOpen = await evaluate(waitFor(`document.querySelector('.panel--left .toc__item')`, 6000))
  const tocItems = await evaluate(
    `Array.from(document.querySelectorAll('.panel--left .toc__item')).map(e => e.textContent)`
  )
  record('目录面板列出章节', tocOpen === 'ok' && tocItems.length >= 3, tocItems)
  await screenshot('smoke-5-toc.png')

  // 5b. 点章节跳转后目录要保持打开：可以接着点下一章。
  //     点当前章节那一项最稳：不会把阅读位置跳到别处，后面的页码/进度断言不受影响
  const tocJumped = await evaluate(`(() => {
    const items = Array.from(document.querySelectorAll('.panel--left button.toc__item'))
    const current = items.find((e) => e.classList.contains('is-current'))
    const target = current ?? items[0]
    if (!target) return false
    target.click()
    return true
  })()`)
  await sleep(900)
  const tocStillOpen = await evaluate(`Boolean(document.querySelector('.panel--left .toc__item'))`)
  record('点章节后目录保持打开', tocJumped === true && tocStillOpen === true, {
    tocJumped,
    tocStillOpen
  })

  // 5c. 点舞台空白：目录收起（窗口级"点浮层外"）。
  //     书页 iframe 会吞掉真实点击，这里把 mousedown 直接派给舞台，等价于点在了书页外的空白处
  const stageBlankClicked = await evaluate(`(() => {
    const stage = document.querySelector('.reader__stage')
    if (!stage) return false
    stage.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }))
    return true
  })()`)
  await sleep(400)
  const tocClosedByBlank = await evaluate(`!document.querySelector('.panel--left')`)
  record('点舞台空白后目录关闭', stageBlankClicked === true && tocClosedByBlank === true, {
    stageBlankClicked,
    tocClosedByBlank
  })
  await screenshot('smoke-5b-toc-closed.png')

  // 6. 排版面板：改字号与主题，验证实时生效并持久化
  await evaluate(
    `Array.from(document.querySelectorAll('.reader__actions .btn')).find(b => b.textContent.includes('排版')).click()`
  )
  const settingsOpen = await evaluate(waitFor(`document.querySelector('.panel--right .setting')`, 6000))
  record('排版面板打开', settingsOpen === 'ok', settingsOpen)
  await evaluate(
    `Array.from(document.querySelectorAll('.panel--right .btn')).find(b => b.textContent.trim() === 'A+').click()`
  )
  await evaluate(
    `Array.from(document.querySelectorAll('.panel--right .btn')).find(b => b.textContent.trim() === '夜间').click()`
  )
  // 排版是"每本书一套"、写库还有 250ms 节流：等它真的落库，别用固定 sleep
  const bookStyleExpr = `window.api.settings.getReaderStyle(${JSON.stringify(libState.id)})`
  const themeSaved = await evaluate(waitValue(`(${bookStyleExpr}).then(s => s.theme === 'dark')`, 15000))
  await sleep(300)
  const themeApplied = await evaluate(`document.querySelector('.reader').dataset.theme`)
  const savedStyle = await evaluate(bookStyleExpr)
  const globalStyle = await evaluate(`window.api.settings.getReaderStyle()`)
  record('主题切换并持久化（这本书）', themeSaved === 'ok' && themeApplied === 'dark' && savedStyle.theme === 'dark', {
    themeApplied,
    theme: savedStyle.theme,
    fontSize: savedStyle.fontSize
  })
  record(
    '排版按书写入，同时成为新书默认',
    globalStyle.theme === savedStyle.theme && globalStyle.fontSize === savedStyle.fontSize,
    { global: globalStyle, book: savedStyle }
  )
  await screenshot('smoke-6-reader-dark.png')
  await evaluate(
    `Array.from(document.querySelectorAll('.panel--right .btn')).find(b => b.textContent.trim() === '白纸').click()`
  )
  await sleep(400)

  // 6b. 字体 / 段距：改完要写进这本书，页码也要跟着重算
  await evaluate(
    `Array.from(document.querySelectorAll('.panel--right .btn')).find(b => b.textContent.trim() === '楷体').click()`
  )
  await sleep(500)
  const bumpSpacing = await evaluate(`(() => {
    const row = Array.from(document.querySelectorAll('.panel--right .setting'))
      .find(el => el.querySelector('.setting__label')?.textContent === '段距')
    const buttons = row ? Array.from(row.querySelectorAll('.btn')) : []
    buttons[buttons.length - 1]?.click()
    buttons[buttons.length - 1]?.click()
    return buttons.length
  })()`)
  const fontSaved = await evaluate(
    waitValue(
      `(${bookStyleExpr}).then(s => s.fontFamily === 'kai' && s.paragraphSpacing > ${savedStyle.paragraphSpacing})`,
      15000
    )
  )
  const styleAfterFont = await evaluate(bookStyleExpr)
  record(
    '字体与段距写入这本书',
    fontSaved === 'ok' && bumpSpacing === 2 && styleAfterFont.fontFamily === 'kai',
    { fontFamily: styleAfterFont.fontFamily, spacing: styleAfterFont.paragraphSpacing, bumpSpacing }
  )

  // 6b2. 翻页动画：切到「平滑」后翻页必须有覆盖层（截图纸页或纸幕），不能毫无反馈
  await evaluate(
    `Array.from(document.querySelectorAll('.panel--right .btn')).find(b => b.textContent.trim() === '平滑')?.click()`
  )
  await evaluate(waitValue(`(${bookStyleExpr}).then(s => s.pageTurn === 'slide')`, 15000))
  await evaluate(`document.querySelector('.panel--right .panel__header .btn')?.click()`)
  await sleep(400)
  let sawAnimatedTurn = false
  for (let round = 0; round < 5 && !sawAnimatedTurn; round += 1) {
    await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }))`)
    for (let wait = 0; wait < 14; wait += 1) {
      if (
        await evaluate(
          `Boolean(document.querySelector('.reader__turn-layer > *') || document.querySelector('.reader__host--turning'))`
        )
      ) {
        sawAnimatedTurn = true
        break
      }
      await sleep(30)
    }
    await sleep(500)
  }
  record('平滑翻页会播放纸页/纸幕', sawAnimatedTurn === true, { sawAnimatedTurn })

  // 面板刚被关掉了，后面的滚动/页码断言还要用，重新打开
  await evaluate(
    `Array.from(document.querySelectorAll('.reader__actions .btn')).find(b => b.textContent.includes('排版')).click()`
  )
  await evaluate(waitFor(`document.querySelector('.panel--right .setting')`, 6000))

  // 回到"直接"，避免影响后面的滚动/页码断言
  await evaluate(
    `(${bookStyleExpr}).then((s) => window.api.settings.saveReaderStyle({ ...s, pageTurn: 'instant' }, ${JSON.stringify(libState.id)}))`
  )
  await sleep(300)
  // 6c. 英文字体字段（M7）：默认 Literata，旧数据缺字段时由 sanitizeStyle 回落
  const latinFont = await evaluate(`(${bookStyleExpr}).then(s => s.latinFont)`)
  record('英文字体字段存在（默认 Literata）', latinFont === 'literata', { latinFont })

  // 页数必须随排版重算：等一个新的总页数出现（首测/重测都可能要几秒）
  const pagesGrew = await evaluate(
    waitFor(
      `(() => {
        const m = (document.querySelector('.reader__pages')?.textContent ?? '').match(/\\/\\s*(\\d+)/)
        return m && (${totalBefore} === 0 || Number(m[1]) !== ${totalBefore})
      })()`,
      45000
    )
  )
  const pagesAfterFont = await evaluate(`document.querySelector('.reader__pages')?.textContent ?? ''`)
  const totalAfter = Number(pagesAfterFont.match(/\/\s*(\d+)/)?.[1] ?? 0)
  record('改字体/段距后总页数重新计算', pagesGrew === 'ok' && totalAfter > 0 && totalAfter >= totalBefore, {
    before: totalBefore,
    after: totalAfter,
    text: pagesAfterFont
  })
  await screenshot('smoke-6b-typography.png')

  // 7. 翻页 / 滚动模式切换（M1 验收里「能滚动」那条）
  await evaluate(
    `Array.from(document.querySelectorAll('.panel--right .btn')).find(b => b.textContent.trim() === '滚动').click()`
  )
  await sleep(1000)
  const flowAttr = await evaluate(`document.querySelector('foliate-view').renderer.getAttribute('flow')`)
  const pagesInScroll = await evaluate(`Boolean(document.querySelector('.reader__pages'))`)
  const percentInScroll = await evaluate(`document.querySelector('.reader__percent')?.textContent ?? ''`)
  record('切换到滚动模式生效', flowAttr === 'scrolled', { flowAttr })
  record('滚动模式隐藏页码但保留百分比', pagesInScroll === false && percentInScroll.endsWith('%'), {
    pagesInScroll,
    percentInScroll
  })
  await screenshot('smoke-7b-scrolled.png')
  await evaluate(
    `Array.from(document.querySelectorAll('.panel--right .btn')).find(b => b.textContent.trim() === '翻页').click()`
  )
  await sleep(700)
  record(
    '切回翻页模式页码回来',
    (await evaluate(waitFor(`document.querySelector('.reader__pages')`, 8000))) === 'ok'
  )

  // 6e. 左右翻页键（M11）：书页两侧各一条，点了能翻；排版面板里能关掉
  //     面板这时开着，先收起来——右边那条按钮会被面板盖住（z-index 5 < 6）
  await evaluate(`document.querySelector('.panel--right .panel__header .btn')?.click()`)
  await sleep(500)
  const navLabels = await evaluate(
    `Array.from(document.querySelectorAll('.reader__page-btn')).map((b) => b.getAttribute('aria-label'))`
  )
  record(
    '书页两侧有上一页/下一页按钮',
    navLabels.length === 2 && navLabels.includes('上一页') && navLabels.includes('下一页'),
    navLabels
  )
  const pageNumExpr = `Number((document.querySelector('.reader__pages')?.textContent ?? '').match(/第\\s*(\\d+)/)?.[1] ?? 0)`
  const pageBeforeBtn = await evaluate(pageNumExpr)
  await evaluate(`document.querySelector('.reader__page-btn--next').click()`)
  await sleep(900)
  const pageAfterBtn = await evaluate(pageNumExpr)
  record('点右侧按钮翻到下一页', pageAfterBtn > pageBeforeBtn, {
    before: pageBeforeBtn,
    after: pageAfterBtn
  })
  const toggleNavRow = `(() => {
    const row = Array.from(document.querySelectorAll('.panel--right .setting')).find(
      (r) => r.querySelector('.setting__label')?.textContent.trim() === '左右翻页键'
    )
    if (!row) return 'no-row'
    row.querySelector('button')?.click()
    return 'ok'
  })()`
  await evaluate(
    `Array.from(document.querySelectorAll('.reader__actions .btn')).find(b => b.textContent.includes('排版')).click()`
  )
  await sleep(500)
  record('排版面板里有左右翻页键开关', (await evaluate(toggleNavRow)) === 'ok')
  await sleep(500)
  const navAfterOff = await evaluate(`document.querySelectorAll('.reader__page-btn').length`)
  record('关掉开关后翻页键消失', navAfterOff === 0, { count: navAfterOff })
  await evaluate(toggleNavRow)
  await sleep(500)
  const navAfterOn = await evaluate(`document.querySelectorAll('.reader__page-btn').length`)
  record('再打开开关后翻页键回来', navAfterOn === 2, { count: navAfterOn })
  const styleAfterToggle = await evaluate(bookStyleExpr)
  record('开关状态按书保存', styleAfterToggle.pageButtons === true, {
    pageButtons: styleAfterToggle.pageButtons,
    aiFontSize: styleAfterToggle.aiFontSize
  })
  await evaluate(`document.querySelector('.panel--right .panel__header .btn')?.click()`)
  await sleep(400)

  // 7. 进度落库
  const saved = await evaluate(`(async () => {
    const books = await window.api.books.list()
    const p = await window.api.progress.get(books[0].id)
    return { fraction: p?.fraction ?? null, cfi: p?.cfi ?? null, bookPercent: books[0].percent }
  })()`)
  record('阅读进度写入数据库', typeof saved.cfi === 'string' && saved.fraction > 0, saved)

  // 8. 重开应用页面，验证进度恢复
  //    改字号/主题会触发重排并改变当前页位置，所以基准值必须在重载前一刻取
  await sleep(1200)
  const beforeReload = await evaluate(`document.querySelector('.reader__percent').textContent`)
  await send('Page.reload')
  await sleep(2500)
  const reloaded = await evaluate(waitFor(`document.querySelector('.book-card')`, 15000))
  record('重载后书库仍在（数据在库里而非内存）', reloaded === 'ok', reloaded)
  await evaluate(clickBook)
  const reopened = await evaluate(
    waitFor(`document.querySelector('foliate-view') && !document.querySelector('.reader__overlay')`, 25000)
  )
  await sleep(1200)
  const restoredPercent = await evaluate(`document.querySelector('.reader__percent').textContent`)
  record('重开后回到原位置', reopened === 'ok' && restoredPercent === beforeReload, {
    reopened,
    restoredPercent,
    expected: beforeReload
  })
  await screenshot('smoke-7-reader-restored.png')

  // 8b. 重开后排版与页码都该恢复（每本书自己那一套）
  const restoredStyle = await evaluate(
    `window.api.settings.getReaderStyle(${JSON.stringify(libState.id)})`
  )
  record(
    '重开后字体/段距按这本书恢复',
    restoredStyle.fontFamily === styleAfterFont.fontFamily &&
      restoredStyle.paragraphSpacing === styleAfterFont.paragraphSpacing,
    {
      fontFamily: restoredStyle.fontFamily,
      spacing: restoredStyle.paragraphSpacing,
      expected: { fontFamily: styleAfterFont.fontFamily, spacing: styleAfterFont.paragraphSpacing }
    }
  )
  const pagesBack = await evaluate(
    waitFor(`/\\d+\\s*\\/\\s*\\d+\\s*页/.test(document.querySelector('.reader__pages')?.textContent ?? '')`, 45000)
  )
  record('重开后页码仍然在', pagesBack === 'ok', {
    text: await evaluate(`document.querySelector('.reader__pages')?.textContent ?? ''`)
  })

  ws.close()
} catch (error) {
  record('执行异常', false, String(error))
  try {
    await screenshot('smoke-error.png')
  } catch {
    // 截图失败不该掩盖原始错误
  }
  ws.close()
}

const failed = steps.filter((s) => !s.ok)
writeFileSync(
  join(OUT_DIR, 'smoke-result.json'),
  JSON.stringify({ steps, failed: failed.length, at: new Date().toISOString() }, null, 2)
)
console.log(`\n==== ${steps.length - failed.length}/${steps.length} passed ====`)
process.exit(failed.length ? 1 : 0)
