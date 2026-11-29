#!/usr/bin/env node
/**
 * 手机尺寸的端到端验收。
 *
 * 为什么要有它：`docs/13-iOS出包与装机.md` 里那份真机清单，每一步都能在
 * Chrome 的触屏模拟里先证明一次（除了"系统气泡""安全区"这类只有真机能验的）。
 * 这样装机之后出问题，就能立刻区分"是我们代码坏了"还是"iOS 行为不一样"。
 *
 * 它自己会：起 vite 预览服务 → 起一个假的 OpenAI 兼容接口 → 开无头 Chrome
 * （390×844 + 触屏模拟）→ 按清单跑一遍 → 打印通过/失败。
 *
 * 用法：npm run e2e:mobile
 * 需要：本机有 Chrome。不在默认路径时用 CHROME_PATH 指定。
 */
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const APP_PORT = 5288
const MOCK_PORT = 5289
const DEBUG_PORT = 9342
const VIEWPORT = { width: 390, height: 844 }

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium'
].filter(Boolean)

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// ---------------------------------------------------------------- 假 AI 接口

const ANSWER = [
  '**原文**\n> The ferry was late.\n\n',
  '**翻译**\n> 渡轮晚点了。\n\n',
  '## 1. 结构分析\n\n这是一个主系表结构。\n\n',
  '## 2. 分句逐层拆解\n\n- **The ferry**：主语，"渡轮"\n- **was late**：系表结构\n\n',
  '## 3. 整体结构\n\n> The ferry / was late'
].join('')

function startMockAi() {
  const server = createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader('Access-Control-Allow-Headers', 'authorization,content-type')
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS')

    if (req.method === 'OPTIONS') return res.writeHead(204).end()

    if (req.url?.endsWith('/models')) {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      return res.end(JSON.stringify({ data: [{ id: 'mock-model' }] }))
    }

    if (req.url?.endsWith('/chat/completions')) {
      req.resume()
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive'
      })
      const chunks = []
      for (let i = 0; i < ANSWER.length; i += 12) chunks.push(ANSWER.slice(i, i + 12))
      let index = 0
      const tick = () => {
        if (index >= chunks.length) {
          res.write(
            `data: ${JSON.stringify({
              choices: [{ delta: {} }],
              usage: { prompt_tokens: 100, completion_tokens: 120 }
            })}\n\n`
          )
          res.write('data: [DONE]\n\n')
          return res.end()
        }
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: chunks[index] } }] })}\n\n`)
        index += 1
        setTimeout(tick, 40)
      }
      setTimeout(tick, 120)
      return
    }

    res.writeHead(404, { 'Content-Type': 'application/json' })
    res.end('{}')
  })

  return new Promise((resolve) => {
    server.listen(MOCK_PORT, '127.0.0.1', () => resolve(server))
  })
}

// ---------------------------------------------------------------- 预览服务

async function startAppServer() {
  const child = spawn(
    process.execPath,
    ['node_modules/vite/bin/vite.js', '--config', 'vite.config.web.ts', '--port', String(APP_PORT), '--strictPort'],
    { cwd: process.cwd(), stdio: 'ignore' }
  )

  for (let i = 0; i < 120; i += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${APP_PORT}/`)
      if (response.ok) return child
    } catch {
      // 还没起来
    }
    await sleep(250)
  }
  child.kill()
  throw new Error('预览服务没能在 30 秒内启动')
}

// ---------------------------------------------------------------- CDP

function findChrome() {
  const found = CHROME_CANDIDATES.find((path) => existsSync(path))
  if (!found) throw new Error('找不到 Chrome，请用 CHROME_PATH 指定可执行文件路径')
  return found
}

async function connect() {
  const profile = mkdtempSync(join(tmpdir(), 'ayreader-e2e-'))
  const chrome = spawn(
    findChrome(),
    [
      '--headless=new',
      '--disable-gpu',
      '--hide-scrollbars',
      '--no-first-run',
      '--no-default-browser-check',
      '--remote-allow-origins=*',
      `--user-data-dir=${profile}`,
      `--remote-debugging-port=${DEBUG_PORT}`,
      'about:blank'
    ],
    { stdio: 'ignore' }
  )

  let socketUrl = null
  for (let i = 0; i < 100; i += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`)
      const targets = await response.json()
      const page = targets.find((target) => target.type === 'page')
      if (page?.webSocketDebuggerUrl) {
        socketUrl = page.webSocketDebuggerUrl
        break
      }
    } catch {
      // 还没起来
    }
    await sleep(250)
  }
  if (!socketUrl) {
    chrome.kill()
    throw new Error('Chrome 没能在 25 秒内启动')
  }

  const ws = new WebSocket(socketUrl)
  await new Promise((resolve, reject) => {
    ws.onopen = resolve
    ws.onerror = reject
  })

  let seq = 0
  const pending = new Map()
  const contexts = []

  ws.onmessage = (event) => {
    const message = JSON.parse(event.data)
    if (message.method === 'Runtime.executionContextCreated') {
      contexts.push(message.params.context)
      return
    }
    if (!message.id) return
    const task = pending.get(message.id)
    if (!task) return
    pending.delete(message.id)
    message.error ? task.reject(new Error(JSON.stringify(message.error))) : task.resolve(message.result)
  }

  const send = (method, params = {}) => {
    const id = ++seq
    ws.send(JSON.stringify({ id, method, params }))
    return new Promise((resolve, reject) => pending.set(id, { resolve, reject }))
  }

  const evaluate = async (expression, contextId) => {
    const { result, exceptionDetails } = await send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
      contextId
    })
    if (exceptionDetails) throw new Error(JSON.stringify(exceptionDetails).slice(0, 300))
    return result.value
  }

  return { ws, send, evaluate, contexts, kill: () => chrome.kill() }
}

// ---------------------------------------------------------------- 小工具

async function waitFor(fn, { timeout = 8000, interval = 200, label = '条件' } = {}) {
  const started = Date.now()
  for (;;) {
    if (await fn()) return true
    if (Date.now() - started > timeout) throw new Error(`等待超时：${label}`)
    await sleep(interval)
  }
}

/** 找到书页 iframe 的执行上下文（主框架里没有 foliate-view 这个自定义元素） */
async function findBookContext(cdp) {
  for (const context of [...cdp.contexts].reverse()) {
    try {
      const size = await cdp.evaluate(
        `(() => {
          if (typeof customElements === 'undefined') return -1;
          if (customElements.get('foliate-view')) return -1;
          return document.body ? document.body.innerText.trim().length : -1;
        })()`,
        context.id
      )
      if (typeof size === 'number' && size > 80) return context.id
    } catch {
      // 上下文已销毁
    }
  }
  return null
}

const clickByText = (text) => `(() => {
  const el = Array.from(document.querySelectorAll('button')).find(
    (node) => (node.textContent || '').trim().includes(${JSON.stringify(text)})
  );
  if (!el) return false;
  el.click();
  return true;
})()`

// ---------------------------------------------------------------- 用例

const results = []

function record(name, ok, detail = '') {
  results.push({ name, ok, detail })
  const mark = ok ? '✓' : '✗'
  console.log(`${mark} ${name}${detail ? `  — ${detail}` : ''}`)
}

async function test(name, run) {
  try {
    const detail = await run()
    record(name, true, detail ?? '')
  } catch (error) {
    record(name, false, error instanceof Error ? error.message : String(error))
  }
}

const pageNumber = `(() => {
  const text = document.querySelector('.reader__pages')?.textContent || '';
  const match = text.match(/第\\s*(\\d+)/);
  return match ? Number(match[1]) : 0;
})()`

const tapInBook = (ratioX, y) => `(() => {
  const width = document.documentElement.clientWidth;
  const x = Math.round(width * ${ratioX});
  const target = document.elementFromPoint(x, ${y}) || document.body;
  for (const type of ['mousedown', 'mouseup', 'click']) {
    target.dispatchEvent(new MouseEvent(type, {
      bubbles: true, cancelable: true, button: 0, clientX: x, clientY: ${y}
    }));
  }
  return true;
})()`

/** 在书页里选一段文字（模拟长按拖动后的结果），触发 selectionchange */
const selectInBook = `(() => {
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let node = null;
  while (walker.nextNode()) {
    if ((walker.currentNode.textContent || '').trim().length > 40) {
      node = walker.currentNode;
      break;
    }
  }
  if (!node) return null;
  const range = document.createRange();
  range.setStart(node, 0);
  range.setEnd(node, 16);
  const selection = document.getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
  return range.toString();
})()`

// ---------------------------------------------------------------- 主流程

let appServer = null
let mockServer = null
let cdp = null

try {
  console.log('启动预览服务…')
  appServer = await startAppServer()
  mockServer = await startMockAi()
  cdp = await connect()

  await cdp.send('Page.enable')
  await cdp.send('Runtime.enable')
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    ...VIEWPORT,
    deviceScaleFactor: 2,
    mobile: true
  })
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
  await cdp.send('Page.navigate', { url: `http://127.0.0.1:${APP_PORT}/` })

  // ---- A 启动 ----
  await test('A1 启动后进入书库', async () => {
    await waitFor(() => cdp.evaluate(`Boolean(document.querySelector('.library__hero'))`), {
      label: '书库出现'
    })
    const touch = await cdp.evaluate(
      `matchMedia('(hover: none) and (pointer: coarse)').matches`
    )
    if (!touch) throw new Error('触屏媒体查询没生效，后面的触屏用例不可信')
    return '触屏模式已识别'
  })

  await test('A2 书库里有示例书', async () => {
    const count = await cdp.evaluate(`document.querySelectorAll('.book-card').length`)
    if (count < 1) throw new Error('书架是空的（示例书没种进来）')
    return `${count} 本`
  })

  // ---- B 阅读 ----
  await test('B3 打开书并显示页码', async () => {
    await cdp.evaluate(`document.querySelector('.book-card__open').click()`)
    await waitFor(async () => (await cdp.evaluate(pageNumber)) >= 1, { label: '页码出现' })
    return `第 ${await cdp.evaluate(pageNumber)} 页`
  })

  let bookContext = null
  await test('B3b 找到书页 iframe', async () => {
    await waitFor(async () => {
      bookContext = await findBookContext(cdp)
      return bookContext !== null
    }, { label: '书页文档可访问' })
    return `context #${bookContext}`
  })

  await test('B4 点屏幕右侧翻下一页', async () => {
    const before = await cdp.evaluate(pageNumber)
    await cdp.evaluate(tapInBook(0.85, 420), bookContext)
    await sleep(900)
    const after = await cdp.evaluate(pageNumber)
    if (after !== before + 1) throw new Error(`页码没变：${before} → ${after}`)
    return `${before} → ${after}`
  })

  await test('B4b 点屏幕左侧翻上一页', async () => {
    const before = await cdp.evaluate(pageNumber)
    await cdp.evaluate(tapInBook(0.1, 420), bookContext)
    await sleep(900)
    const after = await cdp.evaluate(pageNumber)
    if (after !== before - 1) throw new Error(`页码没变：${before} → ${after}`)
    return `${before} → ${after}`
  })

  await test('B5 调字号立刻生效', async () => {
    const before = await cdp.evaluate(
      `parseFloat(getComputedStyle(document.documentElement).fontSize)`,
      bookContext
    )
    const opened = await cdp.evaluate(clickByText('排版'))
    if (!opened) throw new Error('找不到「排版」按钮')
    await sleep(400)
    await cdp.evaluate(clickByText('A+'))
    await sleep(800)
    const after = await cdp.evaluate(
      `parseFloat(getComputedStyle(document.documentElement).fontSize)`,
      bookContext
    )
    if (!(after > before)) throw new Error(`字号没变：${before} → ${after}`)
    await cdp.evaluate(clickByText('关闭'))
    return `${before}px → ${after}px`
  })

  await test('B6 阅读进度已写库', async () => {
    const fraction = await cdp.evaluate(`(async () => {
      const books = await window.api.books.list();
      const progress = await window.api.progress.get(books[0].id);
      return progress ? progress.fraction : 0;
    })()`)
    if (!(fraction > 0)) throw new Error('进度是 0，翻页没有保存')
    return `${Math.round(fraction * 100)}%`
  })

  // ---- C 划词 ----
  await test('C7 长按选词弹出菜单', async () => {
    const selected = await cdp.evaluate(selectInBook, bookContext)
    if (!selected) throw new Error('书页里没有可选文字')
    await waitFor(() => cdp.evaluate(`Boolean(document.querySelector('.sel-menu'))`), {
      label: '划词菜单出现'
    })
    const items = await cdp.evaluate(`document.querySelectorAll('.sel-menu__item').length`)
    return `选中「${selected.slice(0, 10)}…」，${items} 个操作`
  })

  await test('C8 点正文收起菜单', async () => {
    await cdp.evaluate(tapInBook(0.8, 600), bookContext)
    await waitFor(() => cdp.evaluate(`!document.querySelector('.sel-menu')`), {
      label: '菜单收起'
    })
    return '已收起'
  })

  // ---- D AI ----
  await test('D9 保存配置并测试连接', async () => {
    const result = await cdp.evaluate(`(async () => {
      await window.api.ai.saveConfig({
        baseUrl: 'http://127.0.0.1:${MOCK_PORT}',
        model: 'mock-model',
        apiKey: 'sk-e2e',
        thinking: false
      });
      return window.api.ai.test();
    })()`)
    if (!result.ok) throw new Error(result.message)
    return result.message
  })

  await test('D10 问 AI 是流式输出', async () => {
    await cdp.evaluate(selectInBook, bookContext)
    await waitFor(() => cdp.evaluate(`Boolean(document.querySelector('.sel-menu'))`), {
      label: '菜单出现'
    })
    const opened = await cdp.evaluate(`(() => {
      const item = Array.from(document.querySelectorAll('.sel-menu__item')).find(
        (node) => (node.textContent || '').includes('AI')
      );
      if (!item) return false;
      item.click();
      return true;
    })()`)
    if (!opened) throw new Error('菜单里没有「问 AI」')

    const readLength = `(document.querySelector('.ai-panel__body')?.innerText || '').length`
    await waitFor(async () => (await cdp.evaluate(readLength)) > 0, { label: 'AI 面板出现文字' })
    const early = await cdp.evaluate(readLength)
    await sleep(900)
    const later = await cdp.evaluate(readLength)
    if (!(later > early)) throw new Error(`文字没有增长：${early} → ${later}（不是流式）`)
    return `${early} → ${later} 字`
  })

  // ---- E 数据 ----
  await test('E11 加入生词本', async () => {
    const before = await cdp.evaluate(`(async () => (await window.api.vocab.list()).length)()`)
    await cdp.evaluate(clickByText('关闭'))
    await sleep(400)
    const added = await cdp.evaluate(`(async () => {
      const word = await window.api.vocab.add({ term: 'threshold-e2e', definition: '门槛' });
      return word.duplicate ? 'duplicate' : 'added';
    })()`)
    const after = await cdp.evaluate(`(async () => (await window.api.vocab.list()).length)()`)
    if (after <= before) throw new Error(`生词数没变：${before} → ${after}`)
    return `${before} → ${after}（${added}）`
  })

  await test('E12 导出 CSV 落到文件', async () => {
    const report = await cdp.evaluate(`(async () => {
      const written = await window.api.vocab.exportCsv();
      const fs = window.Capacitor?.Plugins?.Filesystem;
      const file = await fs.readFile({ path: written.path, directory: 'DOCUMENTS' });
      const text = typeof file.data === 'string' ? file.data : '';
      return { path: written.path, count: written.count, head: text.slice(0, 40), hasTerm: text.includes('threshold-e2e') };
    })()`)
    if (!report.head.startsWith('\ufeff')) throw new Error('CSV 没有 BOM，Excel 会乱码')
    if (!report.hasTerm) throw new Error('CSV 里没有刚加的测试词条')
    return `${report.count} 条 → ${report.path}`
  })

  // ---- 截图存档 ----
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
  const shotPath = join(tmpdir(), 'ayreader-e2e.png')
  writeFileSync(shotPath, Buffer.from(data, 'base64'))

  console.log(`\n截图：${shotPath}`)
} catch (error) {
  console.error('\n运行中断：', error instanceof Error ? error.message : error)
  process.exitCode = 1
} finally {
  cdp?.kill()
  mockServer?.close()
  appServer?.kill()
}

const failed = results.filter((item) => !item.ok)
console.log(`\n${'—'.repeat(48)}`)
console.log(`通过 ${results.length - failed.length}/${results.length}`)
if (failed.length) {
  console.log('失败：')
  for (const item of failed) console.log(`  · ${item.name} — ${item.detail}`)
  process.exitCode = 1
}
