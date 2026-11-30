// AYreader 端到端冒烟测试：通过 Chrome DevTools Protocol 驱动真实运行的应用，
// 走完「拖入 EPUB → 导入 → 元数据回填 → 打开阅读 → 翻页 → 目录 → 排版 → 进度落库 → 重开恢复」。
//
// 为什么要有这个脚本：这些行为只能在真实 Electron 里验证，类型检查和打包都测不出来。
// 每次改阅读器、导入流程或进度逻辑，跑一遍比手点可靠。
//
// M13 追加（见 docs/11 D53–D57、docs/12 十三）：
//   - 开头把外观重置成「纸页 + 白纸」再 reload，结尾/异常时把用户原值写回（真实 userData，别留脏数据）；
//   - 三档全局主题：从书库设置 light → sepia → dark，断言根节点 data-theme / 书库 body 底色 /
//     设置弹窗底色 / boot key / 选中态；夜间一直带到「打开阅读器 → 返回书库 → 重载」；
//   - 阅读器排版面板切主题时，getAppearance().theme 与 getReaderStyle(bookId).theme 必须双向镜像；
//   - 字标入场：animationstart 记录器（Page.addScriptToEvaluateOnNewDocument 注入，赶在页面脚本前）
//     断言 AY/reader/短线三条都播过一次、最终态可见；返回书库不重播；reduced-motion 不播但最终态可见。
//
// 用法：
//   1) 先启动应用，并打开远程调试端口：
//        npm run dev -- -- --remote-debugging-port=9222
//        （打包版则：AYreader.exe --remote-debugging-port=9223）
//   2) 再跑：
//        npm run smoke                       # 默认连 9222
//        $env:CDP_PORT=9223; npm run smoke   # 连打包版
//
// 注意：脚本会真的往书库里导入一本样书，并临时改外观/排版设置（跑完会尽量还原），
// 建议在测试用的数据目录上跑。
//
// 环境前提：字标入场 / reduced-motion 断言通过 CDP `Emulation.setEmulatedMedia` 固定媒体特性
// （前段 no-preference、9c 切 reduce），所以系统本身开没开「减少动效」都不影响这套断言。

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

/**
 * 字标动效记录器：必须在新文档的页面脚本之前注入
 * （Page.addScriptToEvaluateOnNewDocument），否则首屏动画早就播完了。
 * 只记书库页头那三条关键帧；开屏里也有 .wordmark，但那几条动画名不同，不会混进来。
 */
const WORDMARK_RECORDER = `(() => {
  try {
    window.__wordmarkStarts = []
    document.addEventListener('animationstart', (event) => {
      const name = event.animationName || ''
      if (name === 'wordmark-segment-in' || name === 'wordmark-rule-in') {
        window.__wordmarkStarts.push({ name, at: Math.round(performance.now()) })
      }
    }, true)
  } catch (error) {
    /* 注入失败时 count 为 0，断言会显式失败而不是静默通过 */
  }
})()`

/**
 * 读字标状态：
 *   - count/starts：从页面创建到现在 wordmark-* 的 animationstart 次数（验证「播过」/「不重播」）；
 *   - items：三条元素最终 computed 状态 + 正在跑的动画数；
 *   - finalOk：正常入场后的最终态（opacity 1 / transform none / 动画名仍是绑定）；
 *   - gatedOk：被排除播放入场动画时（开屏/穿幕/返回书库）的静态最终态（animation-name none）。
 */
const WORDMARK_STATE = `(() => {
  const sels = ['.wordmark__ay', '.wordmark__rest', '.wordmark__rule']
  const items = sels.map((sel) => {
    const el = document.querySelector('.library__title ' + sel)
    if (!el) return null
    const cs = getComputedStyle(el)
    return {
      sel,
      opacity: cs.opacity,
      transform: cs.transform,
      animationName: cs.animationName,
      running: el.getAnimations().filter((anim) => anim.playState === 'running').length
    }
  })
  const starts = Array.isArray(window.__wordmarkStarts) ? window.__wordmarkStarts.slice() : []
  return {
    count: starts.length,
    starts,
    items,
    // CSS 动画结束后 animation-name 是否还留在 computed style 上依 Chromium
    // 版本/填充模式而定，不能当契约；"有没有播过"看 animationstart 记录，
    // 最终态只看 opacity / transform / 正在跑的动画数。
    finalOk: items.every(
      (item) => item && item.opacity === '1' && item.transform === 'none' && item.running === 0
    ),
    gatedOk: items.every(
      (item) =>
        item &&
        item.opacity === '1' &&
        item.transform === 'none' &&
        item.animationName === 'none' &&
        item.running === 0
    ),
    libraryReturning: document.querySelector('.library')?.classList.contains('library--returning') ?? null,
    appSplash: /app--splash/.test(document.querySelector('.app')?.className ?? '')
  }
})()`

/**
 * 读全局主题状态：根节点 data-theme / boot key / token 纸色（--app-bg、--paper）/
 * body 与 html 实际底色 / 设置弹窗底色 / 阅读器镜像 / 三档按钮的选中态与色点。
 * 期望值写死在调用处：light #f7f1e6、sepia #f3e7d1、dark #14161b（见 styles/global.css）。
 */
const THEME_STATE = `(() => {
  const root = document.documentElement
  const cs = getComputedStyle(root)
  const modal = document.querySelector('.modal--settings')
  const reader = document.querySelector('.reader')
  const readOption = (key) => {
    const el = document.querySelector('.settings-theme-option[data-theme-option="' + key + '"]')
    if (!el) return null
    return {
      active: el.classList.contains('is-active'),
      pressed: el.getAttribute('aria-pressed'),
      swatch: Boolean(el.querySelector('.settings-theme-option__swatch[data-theme-swatch="' + key + '"]')),
      color: getComputedStyle(el).color
    }
  }
  return {
    root: root.dataset.theme ?? null,
    colorScheme: root.style.colorScheme || null,
    boot: (() => { try { return localStorage.getItem('ayreader.boot-theme') } catch (error) { return null } })(),
    appBg: cs.getPropertyValue('--app-bg').trim(),
    paper: cs.getPropertyValue('--paper').trim(),
    bodyBg: getComputedStyle(document.body).backgroundColor,
    htmlBg: getComputedStyle(root).backgroundColor,
    modalBg: modal ? getComputedStyle(modal).backgroundColor : null,
    modalText: modal ? getComputedStyle(modal).color : null,
    readerTheme: reader ? reader.dataset.theme ?? null : null,
    library: Boolean(document.querySelector('.library')),
    options: {
      light: readOption('light'),
      sepia: readOption('sepia'),
      dark: readOption('dark')
    }
  }
})()`

/** 从书库右上角「设置」打开设置弹窗（分类默认在「界面」） */
const OPEN_LIBRARY_SETTINGS = `(() => {
  const btn = Array.from(document.querySelectorAll('.library__header-actions .btn')).find((b) => b.textContent.includes('设置'))
  btn?.click()
  return Boolean(btn)
})()`

/** 关闭任意设置弹窗（.modal--settings 的 header 里那个「关闭」） */
const CLOSE_SETTINGS = `Array.from(document.querySelectorAll('.modal__header .btn')).find((b) => b.textContent.includes('关闭'))?.click()`

/** 用户原外观 + 首屏 boot key：真实 userData 上跑，结束必须还原 */
let originalAppearance = null
let originalBootTheme = null

/**
 * 把用户原外观写回数据库 + 首屏 boot key。
 * 正常路径在尾部调用一次并在 reload 后断言；finally 里再兜底一次（异常退出也不留脏数据）。
 */
async function restoreUserAppearance() {
  try {
    if (!originalAppearance) {
      return { ok: true, skipped: true, reason: '开头没有读到原外观' }
    }
    const saved = await evaluate(
      `window.api.settings.saveAppearance(${JSON.stringify(originalAppearance)})`
    )
    await evaluate(
      `localStorage.setItem('ayreader.boot-theme', ${JSON.stringify(originalAppearance.theme)})`
    )
    return {
      ok: saved?.theme === originalAppearance.theme && saved?.motion === originalAppearance.motion,
      saved,
      original: originalAppearance,
      originalBootTheme
    }
  } catch (error) {
    return { ok: false, error: String(error) }
  }
}

try {
  await send('Page.enable')
  await send('Runtime.enable')

  // 0. 记下用户原外观 → 重置成「纸页 + 白纸」→ reload。
  //    外观 / 主题存在真实 userData 里，会同时影响书库、设置弹窗、阅读器和标题栏；
  //    跑完（含异常）在 finally 里还原。boot key 也一起写，避免 reload 首帧闪错主题。
  try {
    originalAppearance = await evaluate(`window.api.settings.getAppearance()`)
    originalBootTheme = await evaluate(
      `(() => { try { return localStorage.getItem('ayreader.boot-theme') } catch (error) { return null } })()`
    )
    record('读取用户原外观设置（跑完还原）', true, {
      appearance: originalAppearance,
      bootTheme: originalBootTheme
    })
  } catch (error) {
    record('读取用户原外观设置（失败则跳过还原）', false, String(error))
  }
  await evaluate(`window.api.settings.saveAppearance({ motion: 'paper', theme: 'light' })`)
  await evaluate(`localStorage.setItem('ayreader.boot-theme', 'light')`)
  record('开头把外观重置为「纸页 + 白纸」并 reload', true, { original: originalAppearance })

  // 字标 animationstart 记录器：必须在页面脚本之前注入，否则首屏动画已经播完
  try {
    await send('Page.addScriptToEvaluateOnNewDocument', { source: WORDMARK_RECORDER })
  } catch (error) {
    record('注入字标动画记录器', false, String(error))
  }
  // 本套件前段按"正常动效"断言字标入场：把媒体模拟固定成 no-preference，
  // 这样即使系统开了减少动效也不影响（9c 会显式切到 reduce 验降级）。
  await send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }]
  })

  // 0. 先回到干净的书库页（上一轮可能停在阅读器里）
  await send('Page.reload')
  await sleep(3000)
  const atLibrary = await evaluate(waitFor(`document.querySelector('.library')`, 15000))
  record('书库页渲染（外观重置后）', atLibrary === 'ok', atLibrary)
  // 等开屏/穿幕结束：字标只在书库页头、且不在开屏两态时播入场
  await evaluate(waitFor(`!document.querySelector('.app--splashing, .app--splash-revealing')`, 20000))
  const themeAtStart = await evaluate(THEME_STATE)
  record(
    '重置后根节点主题为白纸（书库 body 跟着浅色，boot key 一致）',
    themeAtStart.root === 'light' &&
      themeAtStart.boot === 'light' &&
      themeAtStart.bodyBg === 'rgb(247, 241, 230)' &&
      themeAtStart.appBg === '#f7f1e6',
    {
      root: themeAtStart.root,
      boot: themeAtStart.boot,
      bodyBg: themeAtStart.bodyBg,
      appBg: themeAtStart.appBg,
      colorScheme: themeAtStart.colorScheme
    }
  )
  await screenshot('smoke-1-library-empty.png')

  // 0a. 字标入场：三条 CSS 动画各播一次、最终态可见（返回不重播/reduced-motion 在结尾验）
  await sleep(700)
  const wordmarkInitial = await evaluate(WORDMARK_STATE)
  record(
    '字标入场：AY / reader / 琥珀短线三条动画各播过一次',
    (wordmarkInitial.count ?? 0) >= 3 &&
      (wordmarkInitial.starts ?? []).filter((item) => item.name === 'wordmark-segment-in').length >= 2 &&
      (wordmarkInitial.starts ?? []).some((item) => item.name === 'wordmark-rule-in'),
    { count: wordmarkInitial.count, starts: wordmarkInitial.starts, items: wordmarkInitial.items }
  )
  record('字标最终态可见（opacity 1 / transform none / 动画已结束）', Boolean(wordmarkInitial.finalOk), {
    items: wordmarkInitial.items
  })
  await screenshot('smoke-wordmark-final.png')

  // 0b. 排版重置成默认值：新书会继承"最近一次使用"的全局排版，
  //     上一次跑留下的字号/字体/翻页动画会让下面的默认值断言（Literata、默认直接翻页）随机失败。
  await evaluate(`window.api.settings.saveReaderStyle({
    fontSize: 18, lineHeight: 1.7, paragraphSpacing: 0.6, fontFamily: 'serif',
    latinFont: 'literata', theme: 'light', justify: true, flow: 'paginated', pageTurn: 'instant'
  })`)
  await sleep(200)

  // 0c. 从书库设置切全局主题：三档 / 根节点 / 书库 / 设置弹窗 / boot key
  await evaluate(OPEN_LIBRARY_SETTINGS)
  const themeDialog = await evaluate(waitFor(`document.querySelector('#settings-sec-theme')`, 8000))
  const themeDom = await evaluate(`({
    appearanceTab: Boolean(document.querySelector('#settings-tab-appearance')),
    appearancePanel: Boolean(document.querySelector('#settings-panel-appearance')),
    options: Array.from(document.querySelectorAll('.settings-theme-option')).map((el) => el.getAttribute('data-theme-option')),
    swatches: Array.from(document.querySelectorAll('.settings-theme-option__swatch')).map((el) => el.getAttribute('data-theme-swatch'))
  })`)
  record(
    '从书库打开设置：界面分类有 #settings-sec-theme 与三档主题按钮（含色点）',
    themeDialog === 'ok' &&
      themeDom.appearanceTab === true &&
      themeDom.appearancePanel === true &&
      themeDom.options.join(',') === 'light,sepia,dark' &&
      themeDom.swatches.join(',') === 'light,sepia,dark',
    themeDom
  )

  const switchTheme = async (theme) => {
    await evaluate(
      `document.querySelector('.settings-theme-option[data-theme-option="${theme}"]')?.click()`
    )
    const saved = await evaluate(
      waitValue(`window.api.settings.getAppearance().then((a) => a.theme === ${JSON.stringify(theme)})`, 8000)
    )
    await sleep(300)
    return saved
  }

  // 米黄档：根节点 / 书库 / 设置弹窗 / 选中态一起换
  const sepiaSaved = await switchTheme('sepia')
  const sepiaState = await evaluate(THEME_STATE)
  record(
    '设置里切「米黄」：根节点 + 书库 + 设置弹窗一起换、boot key 一致',
    sepiaSaved === 'ok' &&
      sepiaState.root === 'sepia' &&
      sepiaState.appBg === '#f3e7d1' &&
      sepiaState.bodyBg === 'rgb(243, 231, 209)' &&
      sepiaState.htmlBg === 'rgb(243, 231, 209)' &&
      sepiaState.boot === 'sepia' &&
      sepiaState.options.sepia?.active === true &&
      sepiaState.options.sepia?.pressed === 'true' &&
      sepiaState.options.sepia?.swatch === true &&
      sepiaState.modalBg === 'rgb(248, 238, 219)',
    {
      saved: sepiaSaved,
      root: sepiaState.root,
      appBg: sepiaState.appBg,
      bodyBg: sepiaState.bodyBg,
      htmlBg: sepiaState.htmlBg,
      boot: sepiaState.boot,
      modalBg: sepiaState.modalBg,
      option: sepiaState.options.sepia
    }
  )
  await screenshot('smoke-theme-settings-sepia.png')

  // 夜间档：这是「从书库切夜间」的起点，之后一直带到阅读器 / 返回 / 重载
  const darkSaved = await switchTheme('dark')
  const darkState = await evaluate(THEME_STATE)
  record(
    '设置里切「夜间」：根节点 + 书库 + 设置弹窗都变深色、夜间档选中',
    darkSaved === 'ok' &&
      darkState.root === 'dark' &&
      darkState.appBg === '#14161b' &&
      darkState.bodyBg === 'rgb(20, 22, 27)' &&
      darkState.htmlBg === 'rgb(20, 22, 27)' &&
      darkState.boot === 'dark' &&
      darkState.options.dark?.active === true &&
      darkState.options.dark?.pressed === 'true' &&
      darkState.options.dark?.swatch === true &&
      darkState.modalBg === 'rgb(27, 30, 36)',
    {
      saved: darkSaved,
      root: darkState.root,
      appBg: darkState.appBg,
      bodyBg: darkState.bodyBg,
      htmlBg: darkState.htmlBg,
      boot: darkState.boot,
      modalBg: darkState.modalBg,
      modalText: darkState.modalText,
      option: darkState.options.dark
    }
  )
  await screenshot('smoke-theme-settings-dark.png')

  // 关闭设置：书库保持夜间（根节点主题不随弹窗卸载回退）。
  // 关闭有 210ms 退场动画；不要只 sleep 固定时间，等弹窗真的从 DOM 移除再断言。
  await evaluate(CLOSE_SETTINGS)
  await evaluate(waitFor(`!document.querySelector('.modal--settings')`, 4000))
  await sleep(150)
  const darkLibrary = await evaluate(THEME_STATE)
  record(
    '关闭设置后书库仍是夜间（根节点主题不随弹窗卸载回退）',
    darkLibrary.root === 'dark' &&
      darkLibrary.library === true &&
      darkLibrary.modalBg === null &&
      darkLibrary.bodyBg === 'rgb(20, 22, 27)',
    {
      root: darkLibrary.root,
      library: darkLibrary.library,
      bodyBg: darkLibrary.bodyBg,
      modalBg: darkLibrary.modalBg
    }
  )
  await screenshot('smoke-theme-library-dark.png')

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

  // 3a. 书库设置切的夜间要传给阅读器：.reader[data-theme] 是 appearance 的镜像，
  //     书页 iframe 里的 CSS 也按 style.theme 走（这里只断言可读的 DOM 镜像层）。
  const readerThemeInherited = await evaluate(THEME_STATE)
  record(
    '从书库设置切夜间后打开阅读器：.reader[data-theme] 也是夜间',
    readerThemeInherited.root === 'dark' &&
      readerThemeInherited.readerTheme === 'dark' &&
      readerThemeInherited.bodyBg === 'rgb(20, 22, 27)',
    {
      root: readerThemeInherited.root,
      readerTheme: readerThemeInherited.readerTheme,
      bodyBg: readerThemeInherited.bodyBg
    }
  )
  await screenshot('smoke-theme-reader-inherit-dark.png')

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

  // 6. 排版面板：改字号与主题。主题是全局的（AppearanceSettings.theme 唯一真源），
  //    ReaderStyle.theme 只是"这本书的快照镜像"——两边都要断言，不能只看书页变没变。
  await evaluate(
    `Array.from(document.querySelectorAll('.reader__actions .btn')).find(b => b.textContent.includes('排版')).click()`
  )
  const settingsOpen = await evaluate(waitFor(`document.querySelector('.panel--right .setting')`, 6000))
  record('排版面板打开', settingsOpen === 'ok', settingsOpen)
  await evaluate(
    `Array.from(document.querySelectorAll('.panel--right .btn')).find(b => b.textContent.trim() === 'A+').click()`
  )
  const bookStyleExpr = `window.api.settings.getReaderStyle(${JSON.stringify(libState.id)})`
  // 从书库设置切来的夜间要一路带到阅读器：排版面板打开时确认镜像没丢
  const darkBeforeSwitch = await evaluate(THEME_STATE)
  record(
    '排版面板打开时阅读器仍是夜间（全局主题镜像未丢）',
    darkBeforeSwitch.root === 'dark' && darkBeforeSwitch.readerTheme === 'dark',
    { root: darkBeforeSwitch.root, readerTheme: darkBeforeSwitch.readerTheme }
  )

  // 6a1. 夜间 → 白纸：全局 appearance + 这本书的 readerStyle 镜像 + 阅读器 data-theme 三处一起变
  await evaluate(
    `Array.from(document.querySelectorAll('.panel--right .btn')).find(b => b.textContent.trim() === '白纸').click()`
  )
  const lightMirror = await evaluate(
    waitValue(
      `(async () => {
        const appearance = await window.api.settings.getAppearance()
        const style = await window.api.settings.getReaderStyle(${JSON.stringify(libState.id)})
        return appearance.theme === 'light' && style.theme === 'light'
      })()`,
      15000
    )
  )
  await sleep(300)
  const lightAfterSwitch = await evaluate(THEME_STATE)
  record(
    '阅读器排版面板切白纸：全局 appearance + 这本书 readerStyle 镜像 + .reader[data-theme] 一起变 light',
    lightMirror === 'ok' &&
      lightAfterSwitch.root === 'light' &&
      lightAfterSwitch.readerTheme === 'light' &&
      lightAfterSwitch.boot === 'light',
    {
      lightMirror,
      root: lightAfterSwitch.root,
      readerTheme: lightAfterSwitch.readerTheme,
      boot: lightAfterSwitch.boot
    }
  )

  // 6a2. 白纸 → 夜间：原「主题切换并持久化（这本书）」升级成全局 + 镜像
  await evaluate(
    `Array.from(document.querySelectorAll('.panel--right .btn')).find(b => b.textContent.trim() === '夜间').click()`
  )
  const themeMirror = await evaluate(
    waitValue(
      `(async () => {
        const appearance = await window.api.settings.getAppearance()
        const style = await window.api.settings.getReaderStyle(${JSON.stringify(libState.id)})
        return appearance.theme === 'dark' && style.theme === 'dark'
      })()`,
      15000
    )
  )
  await sleep(300)
  const themeApplied = await evaluate(`document.querySelector('.reader').dataset.theme`)
  const themeStateAfterSwitch = await evaluate(THEME_STATE)
  const savedStyle = await evaluate(bookStyleExpr)
  const globalStyle = await evaluate(`window.api.settings.getReaderStyle()`)
  record(
    '主题切换并持久化（全局 appearance + 这本书 readerStyle 镜像）',
    themeMirror === 'ok' &&
      themeApplied === 'dark' &&
      themeStateAfterSwitch.root === 'dark' &&
      themeStateAfterSwitch.readerTheme === 'dark' &&
      themeStateAfterSwitch.boot === 'dark' &&
      savedStyle.theme === 'dark' &&
      globalStyle.theme === 'dark',
    {
      themeMirror,
      themeApplied,
      root: themeStateAfterSwitch.root,
      boot: themeStateAfterSwitch.boot,
      bookTheme: savedStyle.theme,
      globalStyleTheme: globalStyle.theme,
      fontSize: savedStyle.fontSize
    }
  )
  record(
    '排版按书写入，同时成为新书默认',
    globalStyle.theme === savedStyle.theme && globalStyle.fontSize === savedStyle.fontSize,
    { global: globalStyle, book: savedStyle }
  )
  await screenshot('smoke-theme-reader-dark.png')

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
  const themeAfterReload = await evaluate(THEME_STATE)
  record(
    '重启后全局主题保持夜间（书库 body 深色 + boot key dark）',
    themeAfterReload.root === 'dark' &&
      themeAfterReload.bodyBg === 'rgb(20, 22, 27)' &&
      themeAfterReload.boot === 'dark',
    { root: themeAfterReload.root, bodyBg: themeAfterReload.bodyBg, boot: themeAfterReload.boot }
  )
  await screenshot('smoke-theme-reload-library-dark.png')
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
  const readerThemeAfterReload = await evaluate(THEME_STATE)
  record(
    '重启后阅读器仍是夜间（.reader[data-theme] 镜像）',
    readerThemeAfterReload.readerTheme === 'dark' && readerThemeAfterReload.root === 'dark',
    { root: readerThemeAfterReload.root, readerTheme: readerThemeAfterReload.readerTheme }
  )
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

  // ---- 9. 返回书库 / 字标不重播 / 重载保持 / reduced-motion / 还原用户外观 ----
  const wordmarkBeforeBack = await evaluate(WORDMARK_STATE)
  await evaluate(`document.querySelector('.reader__back')?.click()`)
  const backLibrary = await evaluate(waitFor(`document.querySelector('.library')`, 15000))
  await sleep(1500)
  const wordmarkAfterBack = await evaluate(WORDMARK_STATE)
  const returnTheme = await evaluate(THEME_STATE)
  record(
    '返回书库：夜间主题保持（根节点 / body / boot key 都不回退）',
    backLibrary === 'ok' &&
      returnTheme.root === 'dark' &&
      returnTheme.bodyBg === 'rgb(20, 22, 27)' &&
      returnTheme.boot === 'dark' &&
      returnTheme.modalBg === null,
    { backLibrary, root: returnTheme.root, bodyBg: returnTheme.bodyBg, boot: returnTheme.boot }
  )
  record(
    '返回书库：字标不重播（library--returning + animation-name none + animationstart 计数未增）',
    backLibrary === 'ok' &&
      wordmarkAfterBack.libraryReturning === true &&
      wordmarkAfterBack.gatedOk === true &&
      wordmarkAfterBack.count === wordmarkBeforeBack.count,
    {
      before: wordmarkBeforeBack.count,
      after: wordmarkAfterBack.count,
      libraryReturning: wordmarkAfterBack.libraryReturning,
      items: wordmarkAfterBack.items
    }
  )
  await screenshot('smoke-wordmark-return.png')
  await screenshot('smoke-theme-return-library-dark.png')

  // 9b. 再重载一次：主题持久化（书库首屏就是夜间）+ 字标正常播一次
  await send('Page.reload')
  await sleep(2500)
  const reloadedLibrary = await evaluate(waitFor(`document.querySelector('.library')`, 15000))
  await evaluate(waitFor(`!document.querySelector('.app--splashing, .app--splash-revealing')`, 20000))
  await sleep(700)
  const themeReload = await evaluate(THEME_STATE)
  const wordmarkReload = await evaluate(WORDMARK_STATE)
  record(
    '重启（reload）后夜间主题仍在书库生效',
    reloadedLibrary === 'ok' &&
      themeReload.root === 'dark' &&
      themeReload.bodyBg === 'rgb(20, 22, 27)' &&
      themeReload.boot === 'dark',
    { reloadedLibrary, root: themeReload.root, bodyBg: themeReload.bodyBg, boot: themeReload.boot }
  )
  record(
    '重启后字标正常入场一次、最终态可见',
    (wordmarkReload.count ?? 0) >= 3 && Boolean(wordmarkReload.finalOk),
    { count: wordmarkReload.count, starts: wordmarkReload.starts, items: wordmarkReload.items }
  )
  await screenshot('smoke-wordmark-reload.png')

  // 9c. reduced-motion：字标不播动画、直接最终态可见（主题仍保持夜间）
  await send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: 'reduce' }]
  })
  await send('Page.reload')
  await sleep(2500)
  const reducedLibrary = await evaluate(waitFor(`document.querySelector('.library')`, 15000))
  await evaluate(waitFor(`!document.querySelector('.app--splashing, .app--splash-revealing')`, 20000))
  await sleep(700)
  const reducedWordmark = await evaluate(WORDMARK_STATE)
  const reducedTheme = await evaluate(THEME_STATE)
  record(
    'reduced-motion：字标不播动画、最终态直接可见（主题仍保持夜间）',
    reducedLibrary === 'ok' &&
      reducedWordmark.count === 0 &&
      reducedWordmark.items.every(
        (item) => item && item.animationName === 'none' && item.opacity === '1' && item.transform === 'none'
      ) &&
      reducedTheme.root === 'dark',
    {
      count: reducedWordmark.count,
      items: reducedWordmark.items,
      root: reducedTheme.root
    }
  )
  await screenshot('smoke-wordmark-reduced.png')
  // 还原成 no-preference：后面 9d 的重载要在正常动效下跑，finally 再彻底清掉模拟
  await send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }]
  })

  // 9d. 还原用户原外观 + boot key，再 reload 让界面回到用户原值
  const restoredAppearance = await restoreUserAppearance()
  record('还原用户原外观设置（主题 / 开合样式）', restoredAppearance.ok === true, restoredAppearance)
  await send('Page.reload')
  await sleep(2500)
  await evaluate(waitFor(`document.querySelector('.library')`, 15000))
  const finalTheme = await evaluate(THEME_STATE)
  const expectedTheme = originalAppearance?.theme ?? 'light'
  record(
    '还原后根节点主题回到用户原值（boot key 一致）',
    finalTheme.root === expectedTheme && finalTheme.boot === expectedTheme,
    { expected: expectedTheme, actual: finalTheme.root, boot: finalTheme.boot }
  )
  await screenshot('smoke-theme-restored.png')
} catch (error) {
  record('执行异常', false, String(error))
  try {
    await screenshot('smoke-error.png')
  } catch {
    // 截图失败不该掩盖原始错误
  }
} finally {
  // 真实 userData 上跑：外观（主题 / 开合样式）与 CDP 媒体模拟一定要还原，异常退出也要还原
  try {
    await send('Emulation.setEmulatedMedia', { features: [] })
  } catch {
    /* 页面已关时忽略 */
  }
  try {
    const restored = await restoreUserAppearance()
    if (restored.skipped) {
      console.warn(`跳过外观还原：${restored.reason}`)
    } else if (restored.ok) {
      console.log(`已还原用户外观：${JSON.stringify(restored.original)}`)
    } else {
      record('还原用户外观设置（finally 兜底）', false, restored)
    }
  } catch (error) {
    record('还原用户外观设置（finally 兜底）', false, String(error))
  }
  // 让界面也回到用户设置（正常路径尾部已经 reload 过一次；这里兜底，失败忽略）
  try {
    await send('Page.reload')
    await sleep(1500)
  } catch {
    /* 页面已关 / 调试连接断开时忽略 */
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
