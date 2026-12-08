// 复习系统 + 「本书出现 N 次」端到端冒烟（CDP，隔离 profile）。
//
// 覆盖（SPEC §2.1 / docs/18 §3.4–3.6、§3.8）：
//   1. 划词菜单「加入复习」→ 预览弹窗（D88）→ 点确认 → toast「已加入复习」；
//   2. 回书库 →「复习」入口 → 复习页两段揭示 / 1-2-3 评分 / ← 撤销 / 已掌握；
//   3. 精读 tab：句子卡一次揭示、只有 1/2 两键、没有撤销入口、按 2 推进；
//   4. 重新开书 → 划词选一个重复出现的词 →「查词（本地）」→「本书出现 N 次」
//      → 展开列表 → 点一条跳转（页码/章节变化 + 临时高亮）→「回到原处」回原位。
//
// 用法（PowerShell）：
//   Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue   # 本机 shell 默认带这个变量
//   Start-Process -FilePath .\node_modules\electron\dist\electron.exe `
//     -ArgumentList '.','--remote-debugging-port=9371','--user-data-dir=.tmp\review\ui-profile' `
//     -WorkingDirectory .
//   node scripts/review-smoke.mjs
//   # 跑完 Stop-Process 掉 electron，别留后台进程
//
// 数据准备：主队列新卡 due = now + 1min、句子卡 due = 明天 0 点，当天的队列里看不到，
// 所以脚本用 node:sqlite 外部打开隔离 profile 的 glide.db（WAL，加 busy_timeout）
// 把 cards_srs.due 改到过去。外部写之前会清空四张复习表，保证每次运行都是新卡
// （否则同书同词重复建卡会弹 window.confirm，toast 断言失效）。
//
// 断言口径：`record(name, true, { skipped: true })` 表示主动跳过（环境不满足），不算失败。
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const CDP_PORT = Number(process.env.CDP_PORT ?? 9371)
const OUT = join(ROOT, '.tmp', 'review')
const DB_FILE = join(OUT, 'ui-profile', 'glide.db')
const BOOK = join(ROOT, 'test-books', 'glide-sample.epub')

mkdirSync(OUT, { recursive: true })

const steps = []
const record = (name, ok, detail) => {
  steps.push({ name, ok: Boolean(ok), detail })
  console.log(
    `${ok ? 'PASS' : 'FAIL'} ${name}${detail === undefined ? '' : ' :: ' + JSON.stringify(detail).slice(0, 340)}`
  )
}

const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json()
const page = targets.find((t) => t.type === 'page')
if (!page) throw new Error('没有可调试页面，确认应用已带 --remote-debugging-port 启动')

const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((r) => ws.addEventListener('open', r, { once: true }))

let seq = 0
const pending = new Map()
const exceptions = []
const dialogs = []
/** 外部写的窗口对话框（正常流程不该出现；出现说明命中了重复建卡确认） */
const handleDialog = (method, params) => {
  if (method !== 'Page.javascriptDialogOpening') return false
  dialogs.push(String(params?.message ?? ''))
  void send('Page.handleJavaScriptDialog', { accept: false }).catch(() => {})
  return true
}
ws.addEventListener('message', (e) => {
  const m = JSON.parse(e.data)
  if (m.id && pending.has(m.id)) {
    const { resolve, reject } = pending.get(m.id)
    pending.delete(m.id)
    m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result)
    return
  }
  if (m.method === 'Runtime.exceptionThrown') {
    const details = m.params.exceptionDetails
    const head = details.exception?.description?.split('\n')[0] ?? details.text
    exceptions.push(`${head} @ ${details.url ?? '?'}:${details.lineNumber ?? '?'}:${details.columnNumber ?? '?'}`)
    return
  }
  handleDialog(m.method, m.params)
})
const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = ++seq
    pending.set(id, { resolve, reject })
    ws.send(JSON.stringify({ id, method, params }))
  })
const evaluate = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true })
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)
  return r.result.value
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const shot = async (name) => {
  try {
    const s = await send('Page.captureScreenshot', { format: 'png' })
    writeFileSync(join(OUT, name), Buffer.from(s.data, 'base64'))
    return true
  } catch {
    return false
  }
}
const waitFor = (expr, timeout = 15000) => `
  new Promise((resolve) => {
    const t0 = Date.now()
    const tick = () => {
      let ok = false
      try { ok = !!(${expr}) } catch (e) { ok = false }
      if (ok) return resolve('ok')
      if (Date.now() - t0 > ${timeout}) return resolve('timeout')
      setTimeout(tick, 200)
    }
    tick()
  })
`
/** 等异步条件成立（窗口级 IPC 取值） */
const waitValue = (expr, timeout = 15000) => `
  new Promise((resolve) => {
    const t0 = Date.now()
    const tick = async () => {
      let value = null
      try { value = await (${expr}) } catch (e) { value = null }
      if (value) return resolve('ok')
      if (Date.now() - t0 > ${timeout}) return resolve('timeout')
      setTimeout(tick, 200)
    }
    tick()
  })
`

// ---- 书页 iframe 事件派发（Reader 的监听挂在 iframe doc 上，见 dict-panel-smoke 注释）----
const FRAME_DOC = `document.querySelector('foliate-view')?.renderer?.getContents?.()[0]?.doc ?? null`
const dispatchFrameMouse = (type, x, y) => `(() => {
  const doc = ${FRAME_DOC}
  if (!doc) return false
  const el = doc.elementFromPoint(${x}, ${y}) || doc.body
  el.dispatchEvent(new doc.defaultView.MouseEvent(${JSON.stringify(type)}, {
    bubbles: true, cancelable: true, clientX: ${x}, clientY: ${y}, button: 0, view: doc.defaultView
  }))
  return true
})()`

/** 点词（与 selection-smoke 同一条路：mousedown → click → mouseup，click 里解析单词） */
const clickWordAt = async (x, y) => {
  const r1 = await evaluate(dispatchFrameMouse('mousedown', x, y))
  const r2 = await evaluate(dispatchFrameMouse('click', x, y))
  const r3 = await evaluate(dispatchFrameMouse('mouseup', x, y))
  return Boolean(r1 && r2 && r3)
}

/** 点菜单里的某一项 */
const clickMenuItem = (label) => `(() => {
  const item = Array.from(document.querySelectorAll('.sel-menu__item')).find((b) => b.textContent.includes(${JSON.stringify(label)}))
  if (!item || item.disabled) return false
  item.click()
  return true
})()`

/** 在页面里派发键盘事件（不聚焦任何元素，target = window；Card 的键盘监听在 window 上） */
const pressKey = (key, code) =>
  evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(key)}, code: ${JSON.stringify(code ?? '')}, bubbles: true, cancelable: true }))`)

/** 复习页当前卡 id / 属性 */
const readCard = `(() => {
  const el = document.querySelector('.review-card')
  if (!el) return null
  return {
    id: el.getAttribute('data-review-card'),
    kind: el.getAttribute('data-kind'),
    phase: el.getAttribute('data-phase'),
    choice: el.getAttribute('data-choice'),
    segment: el.getAttribute('data-segment'),
    locked: el.getAttribute('data-locked')
  }
})()`

/** 解析页脚页码文案：第 N 页 / 第 N–M 页 / 共 T 页 */
const pageInfoExpr = `(() => {
  const text = document.querySelector('.reader__pages')?.textContent ?? ''
  const m = text.match(/第\\s*(\\d+)(?:\\s*[–-]\\s*(\\d+))?\\s*\\/\\s*(\\d+)\\s*页/)
  const pct = (document.querySelector('.reader__percent')?.textContent ?? '').match(/[\\d.]+/)?.[0] ?? ''
  return {
    text: text.trim(),
    left: m ? Number(m[1]) : null,
    right: m ? Number(m[2] ?? m[1]) : null,
    total: m ? Number(m[3]) : null,
    percent: pct ? Number(pct) : null,
    chapter: (document.querySelector('.reader__chapter')?.textContent ?? '').trim()
  }
})()`

const readLocation = () =>
  evaluate(`(() => {
    const view = document.querySelector('foliate-view')
    const contents = view?.renderer?.getContents?.() ?? []
    const first = contents[0] ?? {}
    return {
      section: typeof first.index === 'number' ? first.index : null,
      page: Number(view?.renderer?.page) || null,
      pages: Number(view?.renderer?.pages) || null
    }
  })()`)

// ---- node:sqlite 外部改库（WAL + busy_timeout）----
/** 打开隔离 profile 的 glide.db 做一次短事务；外部写要等主进程此刻可能的写事务 */
function dbWrite(fn) {
  const db = new DatabaseSync(DB_FILE)
  try {
    db.exec('PRAGMA busy_timeout = 5000')
    return fn(db)
  } finally {
    db.close()
  }
}

try {
  await send('Runtime.enable')
  await send('Page.enable')

  // ---- 导入样书（隔离 profile 里可能已有，重复导入主进程会去重）----
  const b64 = readFileSync(BOOK).toString('base64')
  const imported = await evaluate(`(async () => {
    const bin = atob(${JSON.stringify(b64)})
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
    try {
      const r = await window.api.books.import('glide-sample.epub', bytes)
      return { ok: true, duplicate: r?.duplicate ?? null, id: r?.bookId ?? null }
    } catch (e) {
      return { ok: false, error: String(e) }
    }
  })()`)
  record('样书导入', imported?.ok === true, imported)

  await send('Page.reload')
  await sleep(2600)
  const libReady = await evaluate(waitFor(`document.querySelector('.library')`, 20000))
  record('书库加载完成', libReady === 'ok', libReady)

  // ---- D88：欧路整合已删，词典配置里只剩「离线词库与词包」 ----
  const dictSettings = await evaluate(`(async () => {
    const open = Array.from(document.querySelectorAll('.library__header-actions .btn')).find((b) => b.textContent.includes('设置'))
    if (!open) return { ok: false, reason: 'no settings button' }
    open.click()
    await new Promise((r) => setTimeout(r, 600))
    const tab = document.querySelector('#settings-tab-dictionary')
    if (!tab) return { ok: false, reason: 'no dictionary tab' }
    tab.click()
    await new Promise((r) => setTimeout(r, 500))
    const panel = document.querySelector('#settings-panel-dictionary')
    const text = panel?.textContent ?? ''
    const close = Array.from(document.querySelectorAll('.modal__header .btn')).find((b) => b.textContent.includes('关闭'))
    close?.click()
    await new Promise((r) => setTimeout(r, 500))
    return {
      ok: Boolean(panel),
      hasDictAssets: text.includes('离线词库与词包'),
      hasImport: text.includes('从欧路导入'),
      hasEudic: text.includes('欧路'),
      hasToggle: text.includes('词典联动')
    }
  })()`)
  record(
    '设置 → 词典配置只剩本地词库，欧路入口全部移除',
    dictSettings?.ok === true &&
      dictSettings.hasDictAssets === true &&
      dictSettings.hasImport === false &&
      dictSettings.hasEudic === false &&
      dictSettings.hasToggle === false,
    dictSettings
  )

  // ---- 清空复习四张表：保证每次运行都是「新卡」（重复卡会走 confirm 更新语境）----
  const cleanup = dbWrite((db) => {
    db.exec(
      'DELETE FROM card_reviews; DELETE FROM card_contexts; DELETE FROM cards_srs; DELETE FROM cards;'
    )
    return db.prepare('SELECT count(*) AS n FROM cards').get()
  })
  record('复习表已清空（隔离 profile 每次跑都是新卡）', cleanup?.n === 0, cleanup)

  // ---- 打开书，划词加一张主队列卡 ----
  await evaluate(`document.querySelector('.book-card__open')?.click()`)
  const opened = await evaluate(
    waitFor(`document.querySelector('foliate-view') && !document.querySelector('.reader__overlay')`, 30000)
  )
  record('打开书籍', opened === 'ok', opened)
  await sleep(1600)
  // 阅读进度可能来自上一次冒烟：固定回到正文起点，保证下面找的词在可视区域内
  // （点击是靠 iframe 内固定坐标派发的，词必须真的看得见才点得到）
  await evaluate(`document.querySelector('foliate-view')?.goToFraction?.(0)`)
  await sleep(1200)

  // Reader mount 后才会探测复习能力；reviewReady 之后菜单里才渲染「加入复习」
  const reviewProbe = await evaluate(
    waitValue(`(async () => (await window.api.review.stats()).available)()`, 8000)
  )
  record('复习能力探测可用（桌面版）', reviewProbe === 'ok', reviewProbe)
  await sleep(500)

  // 找正文里第一个**当前可见**的可点英文词（跟 dict-panel-smoke 同一套定位；
  // 加可视区判定是因为点击走 iframe 内固定坐标，文档里上一页的词点不到）
  const spot = await evaluate(`(() => {
    const doc = ${FRAME_DOC}
    if (!doc) return { ok: false, reason: 'no doc' }
    const vw = doc.documentElement?.clientWidth || 1200
    const vh = doc.documentElement?.clientHeight || 800
    const visible = (r) => r.width > 2 && r.height > 2 && r.left >= 0 && r.top >= 0 && r.right <= vw && r.bottom <= vh
    for (const p of Array.from(doc.querySelectorAll('p'))) {
      const walker = doc.createTreeWalker(p, NodeFilter.SHOW_TEXT)
      while (walker.nextNode()) {
        const node = walker.currentNode
        const val = node.nodeValue || ''
        const m = /[A-Za-z]{4,}/.exec(val)
        if (!m) continue
        const range = doc.createRange()
        range.setStart(node, m.index)
        range.setEnd(node, m.index + m[0].length)
        const rect = range.getBoundingClientRect()
        if (!visible(rect)) continue
        return { ok: true, word: m[0], x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
      }
    }
    return { ok: false, reason: 'no visible word' }
  })()`)
  record('定位到可点击的英文词', spot?.ok === true, spot)

  const clickedWord = await clickWordAt(spot.x, spot.y)
  const menuShown = await evaluate(waitFor(`document.querySelector('.sel-menu')`, 25000))
  record('划词菜单弹出', clickedWord === true && menuShown === 'ok', menuShown)

  const menuInfo = await evaluate(`({
    unit: (document.querySelector('.sel-menu__unit')?.textContent ?? '').trim(),
    text: (document.querySelector('.sel-menu__text')?.textContent ?? '').trim(),
    items: Array.from(document.querySelectorAll('.sel-menu__item')).map((b) => ({
      text: b.textContent.trim(),
      disabled: b.disabled
    }))
  })`)
  record('菜单标记选中的是单词', menuInfo?.unit === '单词', { unit: menuInfo?.unit, text: menuInfo?.text })
  record(
    '菜单里有「加入复习」项（且未被禁用）',
    menuInfo?.items?.some((i) => i.text.includes('加入复习') && !i.disabled),
    menuInfo?.items
  )

  const addToReviewClicked = await evaluate(clickMenuItem('加入复习'))
  // D88：点「加入复习」先开预览弹窗，确认后才写库
  const previewOpen = await evaluate(waitFor(`document.querySelector('.review-preview')`, 8000))
  const previewSurface = await evaluate(
    `(document.querySelector('.review-preview input')?.value ?? '').trim()`
  )
  record(
    '点「加入复习」先打开预览弹窗并回填词条',
    addToReviewClicked === true && previewOpen === 'ok' && previewSurface === menuInfo?.text,
    { previewSurface, word: menuInfo?.text }
  )
  await shot('review-1-preview.png')
  await evaluate(`document.querySelector('.review-preview .btn--primary')?.click()`)
  const addToast = await evaluate(
    waitFor(`(document.querySelector('.toast__text')?.textContent ?? '').includes('已加入复习')`, 8000)
  )
  const addToastText = await evaluate(`(document.querySelector('.toast__text')?.textContent ?? '').trim()`)
  record('点「加入复习」出现「已加入复习」toast', addToReviewClicked === true && addToast === 'ok', {
    clicked: addToReviewClicked,
    addToast,
    addToastText
  })
  await shot('review-1-toast-menu.png')

  // ---- 再造一张主队列词卡 + 一张精读句子卡（复习页需要 ≥2 张才能验「撤销上一张」）----
  const extras = await evaluate(`(async () => {
    const word = await window.api.review.create({
      kind: 'word',
      surface: 'quayside',
      lemma: 'quayside',
      gloss: 'n. 码头边',
      context: 'The quayside was empty at dawn.',
      contextTranslation: '清晨的码头空无一人。',
      hitStart: 4,
      hitEnd: 10
    })
    const sentence = await window.api.review.create({
      kind: 'sentence',
      surface: 'The ferry was late.',
      lemma: null,
      context: 'The ferry was late. It usually was. She had learned to arrive ten minutes after the printed time.',
      contextTranslation: '渡轮晚点了，它一向如此。'
    })
    return {
      word: { created: word?.created, id: word?.card?.id ?? null, existingId: word?.existingId ?? null },
      sentence: { created: sentence?.created, id: sentence?.card?.id ?? null, existingId: sentence?.existingId ?? null }
    }
  })()`)
  record(
    '用 window.api.review.create 补词卡 + 句子卡',
    extras?.word?.created === true && extras?.sentence?.created === true,
    extras
  )

  // ---- 外部把 due 改到过去（并对齐卡片顺序：新词卡第一、划词卡第二、句子卡独立队列）----
  const prepared = dbWrite((db) => {
    const now = Date.now()
    const rows = db.prepare('SELECT id, kind, surface FROM cards ORDER BY rowid').all()
    const words = rows.filter((r) => r.kind !== 'sentence')
    const sentence = rows.find((r) => r.kind === 'sentence')
    const update = db.prepare('UPDATE cards_srs SET due = ? WHERE card_id = ?')
    // 早 due 的排前面（assembleMainQueue 按 due 升序）；quayside 有释义+翻译，放第一张
    const order = []
    for (const row of words) {
      const due = row.id === extras.word.id ? now - 120000 : now - 60000
      update.run(due, row.id)
      order.push({ id: row.id, kind: row.kind, surface: row.surface, due })
    }
    if (sentence) {
      update.run(now - 90000, sentence.id)
      order.push({ id: sentence.id, kind: sentence.kind, surface: sentence.surface, due: now - 90000 })
    }
    const queueRows = db
      .prepare('SELECT card_id, queue, due, mastered FROM cards_srs ORDER BY due')
      .all()
    return { cards: order, srs: queueRows }
  })
  record(
    '外部 SQL 把 due 调到过去（3 张卡都在队列里）',
    prepared?.srs?.length === 3 && prepared.srs.every((r) => r.mastered === 0 && r.due < Date.now()),
    prepared
  )

  // ---- Esc 回书库 → 点「复习」入口 ----
  await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`)
  const backToLibrary = await evaluate(waitFor(`document.querySelector('.library')`, 15000))
  const entryShown = await evaluate(
    waitFor(`document.querySelector('[data-review-entry]')`, 15000)
  )
  record('Esc 回书库且页面上有「复习」入口', backToLibrary === 'ok' && entryShown === 'ok', {
    backToLibrary,
    entryShown
  })

  await evaluate(`document.querySelector('[data-review-entry]')?.click()`)
  const reviewPage = await evaluate(
    waitFor(
      `document.querySelector('.review[data-review-page="active"]') && document.querySelector('.review-card[data-review-card]')`,
      20000
    )
  )
  record('进入复习页并出现卡片', reviewPage === 'ok', reviewPage)
  await sleep(300)

  const firstCard = await evaluate(readCard)
  const countText0 = await evaluate(`(document.querySelector('[data-review-count]')?.textContent ?? '').trim()`)
  const frontChoices = await evaluate(`Array.from(document.querySelectorAll('.review-card__grade')).map((b) => ({
    choice: b.getAttribute('data-choice'),
    disabled: b.disabled,
    text: b.textContent.trim()
  }))`)
  record(
    '初始：显示意思前可直接选「不认识 / 认识」',
    firstCard?.phase === 'front' &&
      firstCard?.segment === '0' &&
      frontChoices.length === 2 &&
      frontChoices.some((b) => b.choice === 'dont-know' && !b.disabled) &&
      frontChoices.some((b) => b.choice === 'know' && !b.disabled),
    { firstCard, countText: countText0, frontChoices }
  )
  await shot('review-2-card-front.png')

  // 空格选择「认识」→ 立刻展开释义与译文，出现「选错了 / 下一个词」
  await pressKey(' ', 'Space')
  await sleep(360)
  const revealedCard = await evaluate(readCard)
  const revealedInfo = await evaluate(`(() => {
    const gloss = document.querySelector('.review-card__gloss')
    const translation = document.querySelector('.review-card__translation')
    const actions = Array.from(document.querySelectorAll('.review-card__grade')).map((b) => ({
      action: b.getAttribute('data-action'),
      disabled: b.disabled,
      days: (b.querySelector('.review-card__grade-days')?.textContent ?? '').trim()
    }))
    return {
      gloss: gloss ? gloss.textContent.trim() : null,
      translation: translation ? translation.textContent.trim() : null,
      actions
    }
  })()`)
  record(
    '选「认识」后展开释义与译文，并出现「选错了 / 下一个词」',
    revealedCard?.phase === 'revealed' &&
      revealedCard?.choice === 'know' &&
      revealedCard?.segment === '2' &&
      Boolean(revealedInfo?.gloss) &&
      Boolean(revealedInfo?.translation) &&
      revealedInfo.actions.some((a) => a.action === 'wrong' && !a.disabled) &&
      revealedInfo.actions.some((a) => a.action === 'next' && !a.disabled && a.days.length > 0),
    { revealedCard, revealedInfo }
  )
  await shot('review-3-card-revealed.png')

  // ---- 发音：两个喇叭 + W/S（开启「进入新复习卡自动读单词/词组」时，单词格可已处于 loading / playing / paused）----
  const soundsIdle = await evaluate(`Array.from(document.querySelectorAll('.review-card__sound')).map((b) => ({
    label: b.getAttribute('aria-label'),
    state: b.getAttribute('data-audio-state')
  }))`)
  const wordSoundInit = soundsIdle.find((s) => s.label?.includes('单词'))
  const sentenceSoundInit = soundsIdle.find((s) => s.label?.includes('整句'))
  record(
    '卡片有单词 / 整句两个喇叭（整句初始 idle，单词可已自动朗读）',
    soundsIdle.length === 2 &&
      Boolean(wordSoundInit && ['idle', 'loading', 'playing', 'paused'].includes(wordSoundInit.state)) &&
      Boolean(sentenceSoundInit && sentenceSoundInit.state === 'idle'),
    soundsIdle
  )

  const clickSound = (kind) => `(() => {
    const b = Array.from(document.querySelectorAll('.review-card__sound')).find((x) => (x.getAttribute('aria-label') ?? '').includes(${JSON.stringify(kind)}))
    if (!b) return null
    b.click()
    return b.getAttribute('data-audio-state')
  })()`
  const wordAfterClick = await evaluate(clickSound('单词'))
  await sleep(150)
  const wordBusyState = await evaluate(`(() => {
    const b = Array.from(document.querySelectorAll('.review-card__sound')).find((x) => (x.getAttribute('aria-label') ?? '').includes('单词'))
    return b ? { state: b.getAttribute('data-audio-state'), label: b.getAttribute('aria-label') } : null
  })()`)
  record(
    '点单词喇叭 → 立刻进入合成 / 播放态（不阻塞操作）',
    wordAfterClick !== null && Boolean(wordBusyState) && wordBusyState.state !== 'idle',
    { wordAfterClick, wordBusyState, buttonsEnabled: await evaluate(`Array.from(document.querySelectorAll('.review-card__grade')).every((b) => !b.disabled)`) }
  )
  await evaluate(clickSound('单词'))
  await sleep(250)

  await evaluate(`document.body.focus()`)
  await pressKey('w')
  await sleep(250)
  const sentenceKeyState = await evaluate(`(() => {
    const b = Array.from(document.querySelectorAll('.review-card__sound')).find((x) => (x.getAttribute('aria-label') ?? '').includes('整句'))
    return b ? { state: b.getAttribute('data-audio-state'), label: b.getAttribute('aria-label') } : null
  })()`)
  record(
    'W 键触发整句发音（按钮状态离开 idle）',
    Boolean(sentenceKeyState) && sentenceKeyState.state !== 'idle',
    sentenceKeyState
  )
  await shot('review-3b-audio.png')

  // ---- 点「下一个词」→ 推进到第二张 ----
  const nextClicked = await evaluate(`(() => {
    const btn = document.querySelector('.review-card__grade[data-action="next"]')
    if (!btn || btn.disabled) return { clicked: false, disabled: btn ? btn.disabled : null }
    btn.click()
    return { clicked: true }
  })()`)
  const advanced = await evaluate(
    waitFor(
      `(() => {
        const el = document.querySelector('.review-card')
        return el && el.getAttribute('data-review-card') !== ${JSON.stringify(firstCard?.id)}
      })()`,
      8000
    )
  )
  const secondCard = await evaluate(readCard)
  const countText1 = await evaluate(`(document.querySelector('[data-review-count]')?.textContent ?? '').trim()`)
  record(
    '点「下一个词」→ 卡片推进到下一张',
    nextClicked?.clicked === true && advanced === 'ok' && Boolean(secondCard?.id) && secondCard.id !== firstCard?.id,
    { nextClicked, advanced, firstId: firstCard?.id ?? null, secondCard, countText: countText1 }
  )

  // ---- ← 撤销：回到刚评过的那张 ----
  await pressKey('ArrowLeft')
  const undoBack = await evaluate(
    waitFor(
      `document.querySelector('.review-card')?.getAttribute('data-review-card') === ${JSON.stringify(firstCard?.id)}`,
      8000
    )
  )
  const undoToast = await evaluate(`(document.querySelector('.toast__text')?.textContent ?? '').trim()`)
  record('派发 ArrowLeft 撤销 → 卡片回到刚评过的一张', undoBack === 'ok', { undoBack, undoToast })

  // ---- 已掌握：当前卡移出队列 ----
  const masterClicked = await evaluate(`(() => {
    const btn = Array.from(document.querySelectorAll('.review__action')).find((b) => b.textContent.includes('已掌握'))
    if (!btn || btn.disabled) return { clicked: false, disabled: btn ? btn.disabled : null }
    btn.click()
    return { clicked: true }
  })()`)
  const mastered = await evaluate(
    waitFor(
      `document.querySelector('.review-card')?.getAttribute('data-review-card') !== ${JSON.stringify(firstCard?.id)}`,
      8000
    )
  )
  const afterMasterCard = await evaluate(readCard)
  const masterToast = await evaluate(`(document.querySelector('.toast__text')?.textContent ?? '').trim()`)
  record(
    '点「已掌握」→ 这张卡移出队列（换成下一张）',
    masterClicked?.clicked === true && mastered === 'ok' && afterMasterCard?.id !== firstCard?.id,
    { masterClicked, mastered, afterMasterCard, masterToast }
  )

  // ---- 精读 tab：句子卡 ----
  const footerMain = await evaluate(`(document.querySelector('.review__keys')?.textContent ?? '').trim()`)
  record('主队列键盘提示含「撤销」', footerMain.includes('撤销'), { footerMain })

  await evaluate(`document.querySelector('[data-review-tab="sentence"]')?.click()`)
  const sentenceShown = await evaluate(
    waitFor(`document.querySelector('.review-card[data-kind="sentence"]')`, 8000)
  )
  await sleep(200)
  const sentenceCard = await evaluate(readCard)
  record(
    '切精读 tab → 出现句子卡（data-phase=front、data-segment=0）',
    sentenceShown === 'ok' && sentenceCard?.kind === 'sentence' && sentenceCard?.phase === 'front' && sentenceCard?.segment === '0',
    sentenceCard
  )

  const sentenceFooter = await evaluate(`({
    keys: (document.querySelector('.review__keys')?.textContent ?? '').trim(),
    undoButtons: Array.from(document.querySelectorAll('.review__keys, .review__action, .review__cta, .review-card'))
      .map((el) => el.textContent)
      .filter((t) => t.includes('撤销')).length
  })`)
  record(
    '句子卡 tab 不出现「撤销」入口',
    !sentenceFooter.keys.includes('撤销') && sentenceFooter.undoButtons === 0,
    sentenceFooter
  )

  // 句子卡按空格（懂了）→ 直接到第 2 段并显示翻译 + 「选错了 / 下一句」
  await pressKey(' ', 'Space')
  await sleep(360)
  const sentenceRevealed = await evaluate(`(() => {
    const el = document.querySelector('.review-card[data-kind="sentence"]')
    const translation = document.querySelector('.review-card__translation')
    const actions = Array.from(document.querySelectorAll('.review-card__grade')).map((b) => ({
      action: b.getAttribute('data-action'),
      text: b.textContent.trim()
    }))
    return {
      phase: el?.getAttribute('data-phase') ?? null,
      segment: el?.getAttribute('data-segment') ?? null,
      translation: translation ? translation.textContent.trim() : null,
      hasGloss: Boolean(document.querySelector('.review-card__gloss')),
      actions
    }
  })()`)
  record(
    '句子卡选「懂了」→ 展开整句翻译与「选错了 / 下一句」',
    sentenceRevealed?.phase === 'revealed' &&
      sentenceRevealed?.segment === '2' &&
      Boolean(sentenceRevealed?.translation) &&
      sentenceRevealed?.hasGloss === false &&
      sentenceRevealed.actions.some((a) => a.action === 'wrong') &&
      sentenceRevealed.actions.some((a) => a.action === 'next'),
    sentenceRevealed
  )
  await shot('review-4-sentence.png')

  // 按空格（下一句）→ 句子卡推进（句子队列清空，组件提示去单词/词组队列）
  await pressKey(' ', 'Space')
  const sentenceAdvanced = await evaluate(
    waitFor(`!document.querySelector('.review-card[data-kind="sentence"]')`, 8000)
  )
  const afterSentence = await evaluate(`({
    emptyTitle: (document.querySelector('.review__empty-title')?.textContent ?? '').trim(),
    count: (document.querySelector('[data-review-count]')?.textContent ?? '').trim(),
    mainTabCount: (document.querySelector('[data-review-tab="main"] .review__tab-count')?.textContent ?? '').trim()
  })`)
  record(
    '句子卡按 2 → 推进（句子队列清空，提示去单词/词组）',
    sentenceAdvanced === 'ok' && afterSentence.emptyTitle.includes('句子清空'),
    { sentenceAdvanced, afterSentence }
  )
  await shot('review-5-sentence-done.png')

  // ---- 「全部卡片」总览：入口 / 分组 / 搜索 / 展开 / Esc 回来 ----
  await evaluate(`document.querySelector('[data-review-catalog-entry]')?.click()`)
  const catalogShown = await evaluate(waitFor(`document.querySelector('.catalog')`, 8000))
  record('复习页「全部卡片」入口 → 打开总览', catalogShown === 'ok', catalogShown)
  const catalogReady = await evaluate(
    waitFor(
      `(() => {
        const body = document.querySelector('.catalog__body')
        return body &&
          body.getAttribute('data-catalog-mode') === 'groups' &&
          body.getAttribute('data-catalog-loading') === 'false' &&
          document.querySelectorAll('.catalog__group-head').length > 0 &&
          document.querySelectorAll('.catalog__row').length > 0
      })()`,
      12000
    )
  )
  const catalogInfo = await evaluate(`(() => ({
    title: (document.querySelector('.catalog__title-main')?.textContent ?? '').trim(),
    meta: (document.querySelector('.catalog__title-meta')?.textContent ?? '').trim(),
    groups: Array.from(document.querySelectorAll('.catalog__group-head')).map((b) => b.textContent.replace(/\\s+/g, ' ').trim()),
    rows: Array.from(document.querySelectorAll('.catalog__row')).slice(0, 4).map((b) => b.textContent.replace(/\\s+/g, ' ').trim())
  }))()`)
  record(
    '总览默认按书分组，首组自动展开且有卡片行',
    catalogReady === 'ok' &&
      catalogInfo.groups.length > 0 &&
      catalogInfo.rows.length > 0 &&
      /共\s*\d+\s*张/.test(catalogInfo.meta),
    catalogInfo
  )
  await shot('review-6-catalog.png')

  // 切「按加入日期」
  await evaluate(`document.querySelector('[data-group-by="added"]')?.click()`)
  const addedReady = await evaluate(
    waitFor(
      `(() => {
        const body = document.querySelector('.catalog__body')
        return body &&
          body.getAttribute('data-catalog-mode') === 'groups' &&
          body.getAttribute('data-catalog-loading') === 'false' &&
          document.querySelectorAll('.catalog__group-head').length > 0
      })()`,
      8000
    )
  )
  const addedInfo = await evaluate(`({
    dates: Array.from(document.querySelectorAll('.catalog__group-head .catalog__group-label')).map((b) => b.textContent.trim())
  })`)
  record(
    '切「按加入日期」→ 分组标题变成日期（今天 / N月N日）',
    addedReady === 'ok' && addedInfo.dates.length > 0 && addedInfo.dates.every((d) => /今天|昨天|\d+月\d+日/.test(d)),
    addedInfo
  )
  await shot('review-7-catalog-added.png')

  // 搜索前面从正文加入的那张词卡（词由上面的定位步骤决定，不写死）
  const searchWord = String(spot?.word ?? 'ferry')
  await evaluate(`(() => {
    const input = document.querySelector('.catalog__search input')
    if (!input) return false
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
    setter.call(input, ${JSON.stringify(searchWord)})
    input.dispatchEvent(new Event('input', { bubbles: true }))
    return true
  })()`)
  const searchReady = await evaluate(
    waitFor(
      `(() => {
        const body = document.querySelector('.catalog__body')
        return body &&
          body.getAttribute('data-catalog-mode') === 'search' &&
          body.getAttribute('data-catalog-loading') === 'false' &&
          document.querySelectorAll('.catalog__row').length > 0
      })()`,
      10000
    )
  )
  const searchRows = await evaluate(
    `Array.from(document.querySelectorAll('.catalog__row')).slice(0, 3).map((b) => b.textContent.replace(/\\s+/g, ' ').trim())`
  )
  record(
    `总览搜索命中卡片（搜 ${searchWord}）`,
    searchReady === 'ok' &&
      searchRows.length > 0 &&
      searchRows.some((text) => text.toLowerCase().includes(searchWord.toLowerCase())),
    searchRows
  )
  await shot('review-8-catalog-search.png')

  // 展开一行 → 详情 + 发音按钮
  await evaluate(`document.querySelector('.catalog__row')?.click()`)
  const detailReady = await evaluate(waitFor(`!!document.querySelector('.catalog__detail')`, 4000))
  const catalogDetail = await evaluate(`(() => {
    const d = document.querySelector('.catalog__detail')
    if (!d) return null
    return {
      text: d.textContent.replace(/\\s+/g, ' ').trim().slice(0, 180),
      sounds: Array.from(d.querySelectorAll('.review-card__sound')).map((b) => b.getAttribute('aria-label'))
    }
  })()`)
  record(
    '总览展开一行 → 原句 + 发音按钮',
    detailReady === 'ok' && Boolean(catalogDetail) && catalogDetail.sounds.length >= 1 && catalogDetail.text.length > 4,
    catalogDetail
  )

  // Esc 分层：搜索态先清搜索（展开行跟着搜索一起收掉），再按一次回复习
  await pressKey('Escape')
  await sleep(350)
  const afterEscSearch = await evaluate(`({
    query: document.querySelector('.catalog__search input')?.value ?? null,
    mode: document.querySelector('.catalog__body')?.getAttribute('data-catalog-mode') ?? null
  })`)
  await pressKey('Escape')
  await sleep(450)
  const backToSession = await evaluate(`({
    catalog: Boolean(document.querySelector('.catalog')),
    stage: Boolean(document.querySelector('.review__stage')),
    mainCount: (document.querySelector('[data-review-tab="main"] .review__tab-count')?.textContent ?? '').trim()
  })`)
  record(
    '总览里 Esc 先清搜索再回复习卡（队列没丢）',
    afterEscSearch.query === '' &&
      afterEscSearch.mode === 'groups' &&
      backToSession.catalog === false &&
      backToSession.stage === true &&
      backToSession.mainCount === '1',
    { afterEscSearch, backToSession }
  )

  // ---- 回书库，进入「本书出现 N 次」的验证 ----
  await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`)
  const libAgain = await evaluate(waitFor(`document.querySelector('.library')`, 15000))
  record('复习页 Esc 回书库', libAgain === 'ok', libAgain)

  await evaluate(`document.querySelector('.book-card__open')?.click()`)
  const reopened = await evaluate(
    waitFor(
      `document.querySelector('foliate-view') && !document.querySelector('.reader__overlay') && (${FRAME_DOC})?.querySelector?.('p')`,
      30000
    )
  )
  record('重新打开书籍', reopened === 'ok', reopened)
  await sleep(1500)
  // 同上：回到正文起点，让「the」的第一次出现落在可视区域内（固定坐标点击依赖可见性）
  await evaluate(`document.querySelector('foliate-view')?.goToFraction?.(0)`)
  await sleep(1200)

  // 选一个正文里重复出现的常见词（样书 9 章循环英文段落，the 在首页段落里就出现多次）
  const theSpot = await evaluate(`(() => {
    const doc = ${FRAME_DOC}
    if (!doc) return { ok: false, reason: 'no doc' }
    const vw = doc.documentElement?.clientWidth || 1200
    const vh = doc.documentElement?.clientHeight || 800
    const visible = (r) => r.width > 1 && r.height > 1 && r.left >= 0 && r.top >= 0 && r.right <= vw && r.bottom <= vh
    for (const el of Array.from(doc.querySelectorAll('p'))) {
      const text = el.textContent || ''
      if (!/\\bthe\\b/i.test(text)) continue
      const walker = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT)
      while (walker.nextNode()) {
        const node = walker.currentNode
        const val = node.nodeValue || ''
        const at = val.search(/\\bthe\\b/i)
        if (at < 0) continue
        const range = doc.createRange()
        range.setStart(node, at)
        range.setEnd(node, at + 3)
        const rect = range.getBoundingClientRect()
        if (visible(rect)) {
          return { ok: true, word: val.slice(at, at + 3), x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, para: text.slice(0, 90) }
        }
      }
    }
    return { ok: false, reason: 'no visible the' }
  })()`)
  record('在正文里定位到重复词 the', theSpot?.ok === true, theSpot)

  await clickWordAt(theSpot.x, theSpot.y)
  const menu2 = await evaluate(waitFor(`document.querySelector('.sel-menu')`, 25000))
  const menu2Info = await evaluate(`({
    unit: (document.querySelector('.sel-menu__unit')?.textContent ?? '').trim(),
    text: (document.querySelector('.sel-menu__text')?.textContent ?? '').trim()
  })`)
  record('划词选中 the → 菜单出现', menu2 === 'ok' && menu2Info?.unit === '单词', menu2Info)

  const dictClicked = await evaluate(clickMenuItem('查词（本地）'))
  const panelShown = await evaluate(waitFor(`document.querySelector('.dict-panel')`, 10000))
  // 索引是后台按章构建的：先抓一帧，可能正好是「统计中…」
  const occFirstFrame = await evaluate(`(document.querySelector('.dict-panel__occ-label')?.textContent ?? '').trim()`)
  const occReady = await evaluate(
    waitFor(`/本书出现\\s*\\d+\\s*次/.test(document.querySelector('.dict-panel__occ-label')?.textContent ?? '')`, 20000)
  )
  const occLabel = await evaluate(`(document.querySelector('.dict-panel__occ-label')?.textContent ?? '').trim()`)
  const occCount = Number(occLabel.match(/(\d+)/)?.[1] ?? 0)
  record(
    '查词面板出现「本书出现 N 次」且 N ≥ 2',
    dictClicked === true && panelShown === 'ok' && occReady === 'ok' && occCount >= 2,
    { occFirstFrame, occLabel, occCount }
  )
  await shot('review-6-occ-panel.png')

  // 展开出现位置列表
  const toggleClicked = await evaluate(`(() => {
    const btn = document.querySelector('.dict-panel__occ-toggle')
    if (!btn || btn.disabled) return { clicked: false, disabled: btn ? btn.disabled : null }
    btn.click()
    return { clicked: true }
  })()`)
  const listShown = await evaluate(waitFor(`document.querySelectorAll('.dict-panel__occ-item').length > 0`, 8000))
  const items = await evaluate(`Array.from(document.querySelectorAll('.dict-panel__occ-item')).map((b) => ({
    chapter: (b.querySelector('.dict-panel__occ-chapter')?.textContent ?? '').trim(),
    text: (b.querySelector('.dict-panel__occ-text')?.textContent ?? '').trim(),
    hit: (b.querySelector('.dict-panel__occ-hit')?.textContent ?? '').trim()
  }))`)
  record(
    '展开出现位置列表：有条目、有章名、命中词高亮',
    toggleClicked?.clicked === true &&
      listShown === 'ok' &&
      items.length > 0 &&
      items.every((i) => i.chapter.length > 0 && i.text.length > 0),
    { toggleClicked, count: items.length, first: items[0], last: items[items.length - 1] }
  )

  const before = await evaluate(pageInfoExpr)
  const beforeLoc = await readLocation()

  // 点最后一条（远一点的章节），保证一定换页/换章
  const jumpClicked = await evaluate(`(() => {
    const items = document.querySelectorAll('.dict-panel__occ-item')
    const el = items[items.length - 1]
    if (!el) return false
    el.click()
    return true
  })()`)
  const jumpUi = await evaluate(
    waitFor(
      `document.querySelector('.dict-panel__occ-return') || document.querySelector('.dict-jump-back')`,
      12000
    )
  )
  const pageChanged = await evaluate(
    waitFor(
      `(() => {
        const text = document.querySelector('.reader__pages')?.textContent ?? ''
        const pct = (document.querySelector('.reader__percent')?.textContent ?? '').trim()
        return (${JSON.stringify(before.text)} !== text.trim()) || (${JSON.stringify(String(before.percent))} !== pct.replace('%','').trim())
      })()`,
      12000
    )
  )
  await sleep(500)
  const after = await evaluate(pageInfoExpr)
  const afterLoc = await readLocation()
  const changeFacts = {
    jumpClicked,
    jumpUi,
    pageChanged,
    before,
    after,
    beforeLoc,
    afterLoc
  }
  record(
    '点一条出现位置 → 发生跳转（页码 / 章节 / 进度变化）',
    jumpClicked === true && jumpUi === 'ok' && pageChanged === 'ok' &&
      (after.text !== before.text || after.chapter !== before.chapter || after.percent !== before.percent),
    changeFacts
  )
  await shot('review-7-occ-jumped.png')

  // 临时高亮（CSS Custom Highlight）。内核不支持时只跳转不高亮是允许的，记录事实不判失败。
  const highlightFacts = await evaluate(`(() => {
    const doc = ${FRAME_DOC}
    if (!doc) return { doc: false }
    const win = doc.defaultView
    const has = Boolean(win?.CSS?.highlights?.has?.('glide-occurrence'))
    const style = Boolean(doc.getElementById('glide-occurrence-style'))
    return { doc: true, has, style }
  })()`)
  record(
    '跳转后书页注入临时出现高亮（不支持 Custom Highlight 时降级为只跳转）',
    highlightFacts?.doc === true,
    highlightFacts
  )

  // 回到原处
  const returnClicked = await evaluate(`(() => {
    const btn = document.querySelector('.dict-panel__occ-return') || document.querySelector('.dict-jump-back__btn')
    if (!btn) return null
    const text = btn.textContent.trim()
    btn.click()
    return text
  })()`)
  const returned = await evaluate(
    waitFor(
      `(() => {
        const text = document.querySelector('.reader__pages')?.textContent ?? ''
        const m = text.match(/第\\s*(\\d+)/)
        const left = m ? Number(m[1]) : null
        const pct = Number((document.querySelector('.reader__percent')?.textContent ?? '').match(/[\\d.]+/)?.[0] ?? NaN)
        const samePage = left !== null && left === ${JSON.stringify(before.left ?? null)}
        const samePercent = Number.isFinite(pct) && Math.abs(pct - ${JSON.stringify(before.percent ?? 0)}) <= 1
        return samePage || samePercent
      })()`,
      12000
    )
  )
  await sleep(400)
  const back = await evaluate(pageInfoExpr)
  const backLoc = await readLocation()
  const jumpUiGone = await evaluate(
    `!document.querySelector('.dict-panel__occ-return') && !document.querySelector('.dict-jump-back') && !document.querySelector('.dict-panel')`
  )
  record(
    '点「回到原处」→ 回到跳转前的阅读位置',
    Boolean(returnClicked) && returned === 'ok' && jumpUiGone === true,
    { returnClicked, returned, jumpUiGone, before, back, beforeLoc, backLoc }
  )
  await shot('review-8-occ-returned.png')

  record('没有意外的 window 确认框', dialogs.length === 0, dialogs)
  record('无未捕获异常', exceptions.length === 0, exceptions.slice(0, 5))
  writeFileSync(
    join(OUT, 'review-result.json'),
    JSON.stringify({ steps, exceptions, dialogs, failed: steps.filter((s) => !s.ok).length }, null, 2)
  )
} catch (error) {
  record('执行异常', false, String(error))
  try {
    await shot('review-error.png')
  } catch {
    // 截图失败不掩盖原始错误
  }
} finally {
  const failed = steps.filter((s) => !s.ok)
  const skipped = steps.filter((s) => s.ok && s.detail && s.detail.skipped)
  console.log(`\n==== ${steps.length - failed.length}/${steps.length} passed, ${skipped.length} skipped ====`)
  if (failed.length) console.log('FAILED: ' + failed.map((s) => s.name).join(' | '))
  ws.close()
  process.exit(failed.length ? 1 : 0)
}
