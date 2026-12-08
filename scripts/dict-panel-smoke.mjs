// 查词弹窗 UI 冒烟：导入样书 → 拖选一个词 → 菜单出现「查词（本地）」→ 点开弹窗 →
// 弹窗从划词锚点展开、义项按词性分组 → Esc 关闭。
//
// 用法：
//   npm.cmd run build
//   .\node_modules\electron\dist\electron.exe . --remote-debugging-port=9361 --user-data-dir=.tmp\dict\ui-profile
//   $env:CDP_PORT='9361'; node scripts/dict-panel-smoke.mjs
//
// PowerShell 里若设过 ELECTRON_RUN_AS_NODE=1，先 Remove-Item Env:ELECTRON_RUN_AS_NODE：
// 否则 electron.exe 会当纯 Node 跑，主进程报 app.getVersion undefined。
// 用隔离 profile，不会动真实书库。
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const CDP_PORT = Number(process.env.CDP_PORT ?? 9361)
const OUT = join(ROOT, '.tmp', 'dict')
const BOOK = join(ROOT, 'test-books', 'glide-sample.epub')

mkdirSync(OUT, { recursive: true })

const steps = []
const record = (name, ok, detail) => {
  steps.push({ name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail === undefined ? '' : ' :: ' + JSON.stringify(detail).slice(0, 280)}`)
}

const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json()
const page = targets.find((t) => t.type === 'page')
if (!page) throw new Error('没有可调试页面，确认应用已带 --remote-debugging-port 启动')

const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((r) => ws.addEventListener('open', r, { once: true }))

let seq = 0
const pending = new Map()
const exceptions = []
ws.addEventListener('message', (e) => {
  const m = JSON.parse(e.data)
  if (m.id && pending.has(m.id)) {
    const { resolve, reject } = pending.get(m.id)
    pending.delete(m.id)
    m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result)
    return
  }
  if (m.method === 'Runtime.exceptionThrown') {
    exceptions.push(m.params.exceptionDetails.exception?.description?.split('\n')[0] ?? m.params.exceptionDetails.text)
  }
})
const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = ++seq
    pending.set(id, { resolve, reject })
    ws.send(JSON.stringify({ id, method, params }))
  })
const evaluate = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)
  return r.result.value
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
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
/** 在主窗口按坐标派发鼠标事件（foliate 的 iframe 与视口同源坐标） */
const dispatchAt = (type, x, y) => `(() => {
  const el = document.elementFromPoint(${x}, ${y}) ?? document.body
  el.dispatchEvent(new MouseEvent(${JSON.stringify(type)}, {
    bubbles: true, cancelable: true, clientX: ${x}, clientY: ${y}, button: 0, view: window
  }))
  return true
})()`

try {
  await send('Runtime.enable')
  await send('Page.enable')

  // ---- 导入样书（隔离 profile 里可能已经有，重复导入会被主进程去重）----
  const b64 = readFileSync(BOOK).toString('base64')
  const imported = await evaluate(`(async () => {
    const bin = atob(${JSON.stringify(b64)})
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
    try { const book = await window.api.books.import('glide-sample.epub', bytes); return { ok: true, id: book?.id } }
    catch (e) { return { ok: false, error: String(e) } }
  })()`)
  record('样书导入', imported?.ok === true, imported)

  await send('Page.reload')
  await sleep(2500)
  await evaluate(waitFor(`document.querySelector('.library')`, 20000))
  const cards = await evaluate(`document.querySelectorAll('.book-card').length`)
  record('书库里有书', cards > 0, { cards })

  await evaluate(`document.querySelector('.book-card__open').click()`)
  const opened = await evaluate(waitFor(`document.querySelector('foliate-view') && !document.querySelector('.reader__overlay')`, 30000))
  record('打开书籍', opened === 'ok', opened)
  await sleep(1500)

  // ---- 在正文里选一个英文词 ----
  const spot = await evaluate(`(() => {
    const doc = document.querySelector('foliate-view').renderer.getContents()[0]?.doc
    if (!doc) return { ok: false }
    const p = Array.from(doc.querySelectorAll('p')).find(el => /[A-Za-z]{4,}/.test(el.textContent || ''))
    if (!p) return { ok: false }
    const walker = doc.createTreeWalker(p, NodeFilter.SHOW_TEXT)
    let node = null
    while (walker.nextNode()) {
      if (/[A-Za-z]{4,}/.test(walker.currentNode.nodeValue || '')) { node = walker.currentNode; break }
    }
    if (!node) return { ok: false }
    const m = (node.nodeValue || '').match(/[A-Za-z]{4,}/)
    const range = doc.createRange()
    range.setStart(node, m.index)
    range.setEnd(node, m.index + m[0].length)
    const sel = doc.getSelection()
    sel.removeAllRanges()
    sel.addRange(range)
    const rect = range.getBoundingClientRect()
    return { ok: true, word: m[0], x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
  })()`)
  record('构造出词选区', spot?.ok === true, spot)

  // 事件必须派发到**书页 iframe 的 document** 上：阅读器的 mousedown/mouseup 监听挂在
  // iframe doc 里（见 Reader.tsx 的 doc.addEventListener），在顶层窗口派发到不了。
  await evaluate(`(() => {
    const doc = document.querySelector('foliate-view').renderer.getContents()[0]?.doc
    if (!doc) return false
    const fire = (type, x, y) => {
      const el = doc.elementFromPoint(x, y) || doc.body
      el.dispatchEvent(new doc.defaultView.MouseEvent(type, {
        bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, view: doc.defaultView
      }))
      return true
    }
    fire('mousedown', ${spot.x} - 14, ${spot.y})
    fire('mousemove', ${spot.x}, ${spot.y})
    fire('mouseup', ${spot.x}, ${spot.y})
    return true
  })()`)
  const menuShown = await evaluate(waitFor(`document.querySelector('.sel-menu')`, 25000))
  record('划词菜单弹出', menuShown === 'ok', menuShown)

  const items = await evaluate(`Array.from(document.querySelectorAll('.sel-menu__item')).map(b => b.textContent.trim())`)
  record(
    '菜单只有本地查词入口（D88 起欧路通道已删）',
    items.some((t) => t.includes('查词（本地）')) && !items.some((t) => t.includes('欧路')),
    items
  )

  // 菜单的位置就是这次划词的锚点：弹窗应当从同一个点展开（D71）
  const menuGeo = await evaluate(`(() => {
    const r = document.querySelector('.sel-menu').getBoundingClientRect()
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }
  })()`)

  // ---- 点「查词（本地）」----
  await evaluate(`(() => {
    const btn = Array.from(document.querySelectorAll('.sel-menu__item')).find(b => b.textContent.includes('查词（本地）'))
    btn?.click()
  })()`)
  const panel = await evaluate(waitFor(`document.querySelector('.dict-panel')`, 8000))
  record('本地查词面板打开', panel === 'ok', panel)

  // 词库查询是异步的：等义项落进 DOM 再读词头，否则读到「查询中…」那一帧
  const entryReady = await evaluate(waitFor(`document.querySelector('.dict-panel__sense')`, 12000))
  record('本地查词面板出义项', entryReady === 'ok', entryReady)

  const head = await evaluate(`document.querySelector('.dict-panel__headword')?.textContent ?? ''`)
  const senses = await evaluate(`Array.from(document.querySelectorAll('.dict-panel__sense')).map(li => li.textContent.trim())`)
  record('面板显示词头', head.length > 0, { head, word: spot?.word })
  record('面板至少一条中文义项', senses.length > 0 && /[\u4e00-\u9fff]/.test(senses.join('')), senses.slice(0, 4))

  // 词条带发音按钮（D83）：默认 idle；外观里开着「查完词自动读」时可能已经 playing
  const sound = await evaluate(`(() => {
    const b = document.querySelector('.dict-panel__sound')
    if (!b) return null
    return { state: b.getAttribute('data-audio-state'), label: b.getAttribute('aria-label') }
  })()`)
  record(
    '词条带发音按钮',
    (sound?.state === 'idle' || sound?.state === 'playing') && /发音/.test(sound?.label ?? ''),
    sound
  )

  // 发音来源：词包命中就该标 pack，否则 tts（M4）。用同一个词查一次词包判断预期
  const packHit = await evaluate(`(async () => {
    try { return (await window.api.dict.audio(${JSON.stringify(spot?.word ?? '')})).ok } catch { return false }
  })()`)
  const audioSource = await evaluate(
    `document.querySelector('.dict-panel__sound-wrap')?.getAttribute('data-audio-source') ?? ''`
  )
  record('发音来源与词包命中一致', audioSource === (packHit ? 'pack' : 'tts'), {
    audioSource,
    packHit
  })

  // 真点一次：要联网合成，默认不跑（CI 可能没有外网）；DICT_AUDIO=1 时验证整条链路
  if (process.env.DICT_AUDIO === '1') {
    await evaluate(`document.querySelector('.dict-panel__sound')?.click()`)
    await sleep(400)
    const mid = await evaluate(`document.querySelector('.dict-panel__sound')?.getAttribute('data-audio-state') ?? ''`)
    const settled = await evaluate(
      waitFor(
        `(() => {
          const b = document.querySelector('.dict-panel__sound')
          return b && b.getAttribute('data-audio-state') !== 'loading'
        })()`,
        25000
      )
    )
    const after = await evaluate(`(() => {
      const b = document.querySelector('.dict-panel__sound')
      return {
        state: b?.getAttribute('data-audio-state') ?? '',
        error: document.querySelector('.dict-panel__audio-error')?.textContent ?? ''
      }
    })()`)
    record(
      '点发音按钮能合成/播放',
      settled === 'ok' && (after.state === 'playing' || after.state === 'idle'),
      { mid, after }
    )
  }

  // 义项按词性分组：一个词性只有一个组头，组内义项连着排（D71）
  const groups = await evaluate(`Array.from(document.querySelectorAll('.dict-panel__group')).map(g => ({
    pos: (g.querySelector('.dict-panel__pos')?.textContent ?? '').trim(),
    senses: Array.from(g.querySelectorAll('.dict-panel__sense')).map(li => li.textContent.trim())
  }))`)
  const labels = groups.map((g) => g.pos)
  record(
    '义项按词性分组（同词性只有一个组头）',
    groups.length > 0 && labels.every((l) => l.length > 0) && new Set(labels).size === labels.length,
    groups
  )
  record('每组都有义项', groups.every((g) => g.senses.length > 0), groups.map((g) => g.senses.length))

  // 弹窗贴着划词位置（不再钉在舞台右上角）：左缘落在锚点附近、竖向贴着词
  const geo = await evaluate(`(() => {
    const r = document.querySelector('.dict-panel').getBoundingClientRect()
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, w: r.width, h: r.height, vw: innerWidth, vh: innerHeight }
  })()`)
  record(
    '查词弹窗贴着划词位置弹出',
    geo.left <= menuGeo.left + 12 && geo.left > menuGeo.left - 220 && geo.top < menuGeo.bottom + 40,
    { geo, menuGeo }
  )
  record('弹窗不出窗口', geo.left >= 0 && geo.right <= geo.vw + 0.5 && geo.bottom <= geo.vh + 0.5, geo)

  // 底部操作条：原「用欧路查」的位置现在是「加入复习」，点开同一个预览弹窗（D88）
  const reviewBtn = await evaluate(
    `Array.from(document.querySelectorAll('.dict-panel__action')).some(b => b.textContent.includes('加入复习'))`
  )
  record('面板底部有「加入复习」入口', reviewBtn === true, reviewBtn)
  await evaluate(
    `Array.from(document.querySelectorAll('.dict-panel__action')).find(b => b.textContent.includes('加入复习'))?.click()`
  )
  const reviewPreview = await evaluate(waitFor(`document.querySelector('.review-preview')`, 8000))
  record('面板「加入复习」打开预览弹窗', reviewPreview === 'ok', reviewPreview)
  // Esc 只收预览弹窗（捕获阶段 stopPropagation），面板这时还开着
  await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`)
  await evaluate(waitFor(`!document.querySelector('.review-preview')`, 6000))
  await sleep(250)

  // 留一张证据图（等完 320ms 的入场动画，否则截到半透明中间帧）
  await sleep(600)
  try {
    const shot = await send('Page.captureScreenshot', { format: 'png' })
    writeFileSync(join(OUT, 'panel.png'), Buffer.from(shot.data, 'base64'))
  } catch { /* 截图失败不影响断言 */ }

  // ---- Esc 关闭 ----
  await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`)
  await sleep(400)
  const closed = await evaluate(`Boolean(document.querySelector('.dict-panel'))`)
  record('Esc 关闭面板', closed === false, { stillOpen: closed })

  record('无未捕获异常', exceptions.length === 0, exceptions.slice(0, 3))
  writeFileSync(join(OUT, 'ui-result.json'), JSON.stringify({ steps, exceptions, failed: steps.filter((s) => !s.ok).length }, null, 2))
} catch (error) {
  record('执行异常', false, String(error))
} finally {
  const failed = steps.filter((s) => !s.ok)
  console.log(`\n==== ${steps.length - failed.length}/${steps.length} passed ====`)
  ws.close()
  process.exit(failed.length ? 1 : 0)
}
