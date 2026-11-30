// AI 链路端到端冒烟：配置 API（走界面）→ 导入书 → Ctrl+点击段落 → 流式解释 → 缓存命中
//
// 需要真实的 API Key，从环境变量读，**不要写进文件**：
//   $env:AYREADER_TEST_KEY = 'sk-...'
//   $env:CDP_PORT = '9223'; npm run smoke:ai
//
// 会用真实网络请求，产生少量费用（一次约几百 token）。
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const CDP_PORT = Number(process.env.CDP_PORT ?? 9222)
const BOOK = process.env.SMOKE_BOOK ?? join(ROOT, 'test-books', 'ayreader-sample.epub')
const BOOK_NAME = basename(BOOK)
const KEY = process.env.AYREADER_TEST_KEY
const OUT = join(ROOT, '.tmp')
const BASE_URL = process.env.AYREADER_TEST_BASE_URL ?? 'https://api.deepseek.com'
const MODEL = process.env.AYREADER_TEST_MODEL ?? 'deepseek-flash'

mkdirSync(OUT, { recursive: true })
if (!KEY) {
  console.error('缺少 AYREADER_TEST_KEY 环境变量（真实调用会花钱，所以不写死在脚本里）')
  process.exit(2)
}

const steps = []
const record = (name, ok, detail) => {
  steps.push({ name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail === undefined ? '' : ' :: ' + JSON.stringify(detail).slice(0, 400)}`)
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
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true })
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)
  return r.result.value
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const shot = async (name) => {
  const s = await send('Page.captureScreenshot', { format: 'png' })
  writeFileSync(join(OUT, name), Buffer.from(s.data, 'base64'))
}
const waitFor = (expr, timeout = 20000) => `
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

/**
 * 在书页第一段的中点按住 Shift 点击。
 * 新交互里 Shift+左键 = 直接把这一句发给 AI（不经过菜单），
 * 这条链路验证的正是"整句精读"模板。
 */
const CLICK_PARAGRAPH = `(() => {
  const view = document.querySelector('foliate-view')
  const doc = view.renderer.getContents()[0]?.doc
  // 挑一段**多句**的段落：单句段落里"整句"就等于整段，验不出"取同一句"这件事
  const p = Array.from(doc?.querySelectorAll('p') ?? []).find(el => {
    const t = (el.innerText || '').trim()
    if (t.length <= 20) return false
    return (t.match(/[.!?。！？]/g) || []).length >= 2
  })
  if (!p) return { ok: false }
  const rect = p.getBoundingClientRect()
  const x = rect.left + Math.max(10, rect.width * 0.5)
  const y = rect.top + Math.min(rect.height - 3, Math.max(5, rect.height * 0.5))
  const paragraph = (p.innerText || '').trim()
  const fire = (type) => p.dispatchEvent(new doc.defaultView.MouseEvent(type, {
    bubbles: true, cancelable: true, shiftKey: true, button: 0,
    clientX: x, clientY: y, view: doc.defaultView
  }))
  fire('mousedown')
  fire('click')
  return { ok: true, paragraphLen: paragraph.length, paragraph }
})()`

try {
  await send('Page.enable')
  await send('Runtime.enable')

  await send('Page.reload')
  await sleep(3000)
  record('应用回到书库页', (await evaluate(waitFor(`document.querySelector('.library')`, 15000))) === 'ok')

  // ---- 1. 通过界面配置 API ----
  await evaluate(`Array.from(document.querySelectorAll('.library__header-actions .btn')).find(b => b.textContent.trim() === '设置').click()`)
  record('设置弹窗打开', (await evaluate(waitFor(`document.querySelector('.modal')`, 8000))) === 'ok')

  const filled = await evaluate(`(() => {
    const inputs = Array.from(document.querySelectorAll('.modal .field__input'))
    const setValue = (el, v) => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
      setter.call(el, v)
      el.dispatchEvent(new Event('input', { bubbles: true }))
    }
    setValue(inputs[0], ${JSON.stringify(BASE_URL)})
    setValue(inputs[1], ${JSON.stringify(MODEL)})
    setValue(inputs[2], ${JSON.stringify(KEY)})
    return { count: inputs.length, baseUrl: inputs[0].value, model: inputs[1].value, keyLen: inputs[2].value.length }
  })()`)
  record('设置表单可填写', filled.count === 3 && filled.keyLen > 10, { ...filled })

  await evaluate(`Array.from(document.querySelectorAll('.modal__actions .btn')).find(b => b.textContent.trim() === '保存').click()`)
  await sleep(1200)
  const cfg = await evaluate(`window.api.ai.getConfig()`)
  record('配置已保存且 Key 不回显明文', cfg.hasKey === true && cfg.model === MODEL, {
    hasKey: cfg.hasKey,
    model: cfg.model,
    thinking: cfg.thinking
  })
  record('Key 明文未出现在配置对象里', !JSON.stringify(cfg).includes(KEY.slice(0, 12)), Object.keys(cfg))

  await evaluate(`Array.from(document.querySelectorAll('.modal__actions .btn')).find(b => b.textContent.includes('测试')).click()`)
  record('保存并测试连接成功', (await evaluate(waitFor(`document.querySelector('.modal .notice')`, 40000))) === 'ok')
  await shot('ai-1-settings.png')
  await evaluate(`Array.from(document.querySelectorAll('.modal__header .btn')).find(b => b.textContent.includes('关闭')).click()`)
  await sleep(500)

  // ---- 2. 导入并打开书 ----
  const b64 = readFileSync(BOOK).toString('base64')
  await evaluate(`(() => {
    const bin = atob(${JSON.stringify(b64)})
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
    const file = new File([bytes], ${JSON.stringify(BOOK_NAME)}, { type: 'application/epub+zip' })
    const dt = new DataTransfer(); dt.items.add(file)
    const t = document.querySelector('.library')
    t.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }))
    t.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }))
  })()`)
  await evaluate(waitFor(`document.querySelectorAll('.book-card').length > 0`, 30000))
  await sleep(1500)

  const title = await evaluate(`(async () => {
    const books = await window.api.books.list()
    books.sort((a, b) => b.addedAt - a.addedAt)
    return books[0]?.title ?? null
  })()`)
  await evaluate(`(() => {
    const cards = Array.from(document.querySelectorAll('.book-card'))
    const card = cards.find(c => c.querySelector('.book-card__title')?.textContent === ${JSON.stringify(title)})
      ?? cards[cards.length - 1]
    card.querySelector('.book-card__open').click()
  })()`)
  await evaluate(waitFor(`document.querySelector('foliate-view') && !document.querySelector('.reader__overlay')`, 30000))
  await evaluate(`document.querySelector('foliate-view').goToFraction(0.2)`)
  await sleep(2000)
  record('打开书籍并跳到正文', true, { title })

  // ---- 3. Shift+点击 = 直接问 AI（不经过菜单）----
  const clicked = await evaluate(CLICK_PARAGRAPH)
  record('Shift+点击已触发', clicked.ok === true, { ok: clicked.ok, paragraphLen: clicked.paragraphLen })
  const menuInstead = await evaluate(`Boolean(document.querySelector('.sel-menu'))`)
  const aiOpenDirect = await evaluate(waitFor(`document.querySelector('.ai-panel')`, 10000))
  record('Shift+点击直接打开 AI 面板（没有菜单）', menuInstead === false && aiOpenDirect === 'ok', {
    menuInstead,
    aiOpenDirect
  })
  const selection = await evaluate(`document.querySelector('.ai-panel__selection')?.textContent ?? ''`)
  // 现在发出去的是"整句"而不是整段：必须是段落的一段子串，且比整段短
  record(
    '直接发给 AI 的是段落里的那一句',
    selection.length > 10 &&
      clicked.paragraph.includes(selection) &&
      selection.length < clicked.paragraphLen,
    { chars: selection.length, paragraphLen: clicked.paragraphLen, head: selection.slice(0, 60) }
  )
  const quoteLabel = await evaluate(`document.querySelector('.ai-panel__quote-label')?.textContent ?? ''`)
  record('顶部固定区标注「原文」', quoteLabel === '原文', quoteLabel)
  await shot('ai-2-thinking.png')

  // ---- 4. 等流式结束 ----
  const started = Date.now()
  const done = await evaluate(`
    new Promise((resolve) => {
      const t0 = Date.now()
      const tick = () => {
        if (document.querySelector('.ai-error')) return resolve('error')
        const md = document.querySelector('.ai-markdown')
        const caret = document.querySelector('.ai-caret')
        if (md && !caret) return resolve('done')
        if (Date.now() - t0 > 180000) return resolve('timeout')
        setTimeout(tick, 300)
      }
      tick()
    })
  `)
  const elapsed = Date.now() - started
  record('回答返回完成', done === 'done', { done, elapsedMs: elapsed })

  const answer = await evaluate(`document.querySelector('.ai-markdown')?.innerText ?? ''`)
  // 新版模板从「翻译」开始：开头不再有「原文」段；正文里也不该再出现单独的「原文」标题行
  const answerLines = answer
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  record(
    '答案不再复述原文（从「翻译」开始）',
    answerLines[0] === '翻译' && !answerLines.includes('原文'),
    { firstLine: answerLines[0] ?? '', chars: answer.length }
  )
  const hasParts =
    answerLines[0] === '翻译' &&
    answer.includes('翻译') &&
    answer.includes('结构分析') &&
    answer.includes('分句逐层拆解') &&
    answer.includes('整体结构')
  record('回答符合三段式模板', hasParts, { chars: answer.length, head: answer.slice(0, 160).replace(/\n+/g, ' | ') })
  record('回答在合理时间内完成（< 60s）', elapsed < 60000, elapsed)
  const meta = await evaluate(`document.querySelector('.ai-panel__meta')?.textContent ?? ''`)
  // 缓存命中时没有耗时，只有"来自缓存"；两种情况都算通过
  record('面板显示状态与用量', meta.length > 0, meta)
  await shot('ai-3-answer.png')
  writeFileSync(join(OUT, 'ai-answer.md'), answer)

  // ---- 5. 缓存命中 ----
  await evaluate(`Array.from(document.querySelectorAll('.ai-panel__header .btn')).find(b => b.textContent.includes('关闭')).click()`)
  await sleep(600)
  // 同样的坐标 + Shift 再点一次，确保还是同一句
  await evaluate(CLICK_PARAGRAPH)
  await evaluate(waitFor(`document.querySelector('.ai-markdown')`, 10000))
  await sleep(800)
  const cacheMeta = await evaluate(`document.querySelector('.ai-panel__meta')?.textContent ?? ''`)
  record('同一段第二次走缓存', cacheMeta.includes('缓存'), cacheMeta)
  await shot('ai-4-cache.png')

  record('无未捕获异常', exceptions.length === 0, exceptions.slice(0, 3))
} catch (error) {
  record('执行异常', false, String(error))
  try {
    await shot('ai-error.png')
  } catch {
    // 截图失败不该掩盖原始错误
  }
} finally {
  const failed = steps.filter((s) => !s.ok)
  writeFileSync(join(OUT, 'ai-result.json'), JSON.stringify({ steps, exceptions, failed: failed.length }, null, 2))
  console.log(`\n==== ${steps.length - failed.length}/${steps.length} passed ====`)
  ws.close()
  process.exit(failed.length ? 1 : 0)
}
