#!/usr/bin/env node
/**
 * 可优化项 1–8 的端到端冒烟（T6 独立验证，2026-12-05）。
 *
 * 本文件做三件事：
 *   1. 提供一套可复用的「真实 Electron + CDP」helper（启动/连接、开书/换书、翻页到指定词、
 *      改字号、改窗口宽度、排版抽屉、设置开关、读 review.stats / cards、注入合成卡、
 *      等 AI 流式结束、截图与结果 JSON 落 .tmp/opt/）；
 *   2. 对七项功能写可跑断言：item 1（Alt 悬停微型释义，含单页/双页/滚动/窗口右/下边缘/
 *      reduced-motion/开关关闭）、item 2（快捷键静默收词三入口 + 角标 + 关闭恢复预览）、
 *      item 3（再遇见虚线下划线 + 点线直达查词 + 大章节 long task 观测）、
 *      item 4（个人释义沉淀复用 + phrase/sentence 卡 SQL 口径）、item 5（同源词正反例，
 *      含 t21 的 definition/inclusion 反例与 delightful→delight 正例）、
 *      item 7（无 Key 错误态 / 追问 2 轮上限 / 拆分主干 / 停止与重试 + buildMessagesFor 纯函数）、
 *      item 8（大屏 Pin 分栏：停靠/取消/窄屏回退、三档翻页不截入 dock、停靠+滚动、深色 dock、
 *      停靠切换首帧、设置开关默认值与降级）；
 *   3. 用 `OPT_INCLUDE_WIP` 兼容旧档位：默认档跑 item 2/4/5/7 + helper；加 WIP=1 跑全量。
 *
 * ── 用法 ─────────────────────────────────────────────────────────────────────
 *
 *   1) 先构建（脚本不会自己 build，避免和队友的构建抢 out/）：
 *        npm.cmd run build
 *
 *   2) 默认模式：脚本自己拉一个**隔离 profile** 的 Electron（不改用户数据），
 *      CDP 端口默认自动挑空闲端口（队友的探针常占用 944x，写死会连错应用）：
 *        npm.cmd run smoke:opt
 *
 *      等价手动：
 *        node --experimental-strip-types scripts/opt-features-smoke.mjs
 *
 *   3) 连接已经带调试端口跑着的 Electron（会在那个 profile 上建测试卡，注意）：
 *        OPT_ATTACH=1 OPT_CDP_PORT=9223 node --experimental-strip-types scripts/opt-features-smoke.mjs
 *
 *   4) 只跑某几项 / 全量 / 固定端口 / 归档标签：
 *        OPT_ONLY=4,5,7 ...
 *        OPT_INCLUDE_WIP=1 ...        # 加跑 item 1/3/8（全量档）
 *        OPT_CDP_PORT=9461 ...        # 固定端口；被占用会直接报错，不会连到别人
 *        OPT_TAG=full ...             # 结果/截图加后缀，和默认档的历史证据并存
 *
 *   默认档 = item 2 / 4 / 5 / 7 + helper 自检；item 1 / 3 / 8 需要 OPT_INCLUDE_WIP=1。
 *
 * ── 产物 ─────────────────────────────────────────────────────────────────────
 *
 *   .tmp/opt/opt-result.json   本轮步骤、通过率、构建/源码时间戳、AI 请求摘要、页面异常
 *   .tmp/opt/*.png             本轮关键截图
 *   .tmp/opt/profile/          默认模式使用的隔离 Electron profile
 *   .tmp/opt/opt-fixture.epub  脚本生成的最小测试书（含各断言要用的词）
 *   .tmp/opt/opt-long-fixture.epub  大章节测试书（item 3 的 long task 观测）
 *
 *   历史证据不会被覆盖：opt-result-*.json 与带 OPT_TAG 后缀的 png 保留（只清当前档 png/主结果）。
 *
 * ── 约定 ─────────────────────────────────────────────────────────────────────
 *
 *   - 不新增依赖：只用 Node 内置 + 仓库已有的 fflate（features-smoke 也在用）。
 *   - 不动产品源码；所有注入（合成卡、AI mock）都走已有的 window.api。
 *   - 「skipped」= 主动跳过（WIP / 环境不满足），不算失败；JSON 里单独统计。
 *   - AI 断言不依赖真实 Key：脚本起一个本地 OpenAI 兼容 mock（SSE），
 *     通过 window.api.ai.saveConfig 指过去；纯函数断言另外直接 import prompt.ts。
 */

import { spawn } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { createServer } from 'node:http'
import { createServer as createNetServer } from 'node:net'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { zipSync, strToU8 } from 'fflate'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const OUT = join(ROOT, '.tmp', 'opt')
const PROFILE = join(OUT, 'profile')
const FIXTURE = join(OUT, 'opt-fixture.epub')
const LONG_FIXTURE = join(OUT, 'opt-long-fixture.epub')
const ELECTRON = join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe')
const BUILD_MAIN = join(ROOT, 'out', 'main', 'index.js')
const SRC_DIR = join(ROOT, 'src')

const CDP_PORT = Number(process.env.OPT_CDP_PORT ?? process.env.CDP_PORT ?? 0)
const ATTACH = process.env.OPT_ATTACH === '1'
const INCLUDE_WIP = process.env.OPT_INCLUDE_WIP === '1'
/** 归档标签：默认档不传；全量档用 OPT_TAG=full，避免第二次跑覆盖第一次的 png / 结果 JSON */
const TAG = (process.env.OPT_TAG ?? '').trim().replace(/[^\w.-]+/g, '-')
const ONLY = new Set(
  (process.env.OPT_ONLY ?? '')
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
)
const wants = (item) => ONLY.size === 0 || ONLY.has(String(item))
const suffixed = (name, ext) => `${name}${TAG ? `-${TAG}` : ''}.${ext}`

const FIXTURE_TITLE = 'Opt Fixture'
const MORNING_SENTENCE =
  'The morning mist lingered along the harbor as the bell rang.'

const results = []
const pageExceptions = []

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * 记一条断言。
 * @param {string} item  可优化项编号（setup/helpers/item1…item8）
 * @param {string} name  中文断言名
 * @param {boolean} ok
 * @param {unknown} [detail]
 * @param {{skipped?: boolean, reason?: string, pendingFix?: string}} [meta]
 */
function record(item, name, ok, detail, meta = {}) {
  const step = {
    item,
    name,
    ok: meta.skipped ? true : Boolean(ok),
    skipped: Boolean(meta.skipped),
    reason: meta.reason,
    pendingFix: meta.pendingFix,
    detail,
    at: new Date().toISOString()
  }
  results.push(step)
  const tag = step.skipped ? 'SKIP' : step.ok ? 'PASS' : 'FAIL'
  const payload =
    detail === undefined ? '' : ` :: ${JSON.stringify(detail).slice(0, 700)}`
  console.log(`${tag} [${item}] ${name}${payload}`)
  return step
}

function fail(item, name, error, meta = {}) {
  record(item, name, false, { error: error instanceof Error ? error.message : String(error), stack: error instanceof Error ? error.stack?.split('\n').slice(0, 4) : undefined }, meta)
}

// ---------------------------------------------------------------- 构建信息

function mtimeOf(path) {
  try {
    return statSync(path).mtime.toISOString()
  } catch {
    return null
  }
}

/** 递归找 src 下最新 mtime：build 产物必须晚于它，否则验证的是旧构建 */
function newestSourceMtime(dir = SRC_DIR) {
  let newest = null
  let newestPath = null
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      const nested = newestSourceMtime(full)
      if (nested && (!newest || nested.mtime > newest)) {
        newest = nested.mtime
        newestPath = nested.path
      }
    } else if (entry.isFile()) {
      const mtime = statSync(full).mtime.toISOString()
      if (!newest || mtime > newest) {
        newest = mtime
        newestPath = full.slice(ROOT.length + 1)
      }
    }
  }
  return newest ? { mtime: newest, path: newestPath } : null
}

function buildInfo() {
  return {
    outMain: mtimeOf(BUILD_MAIN),
    outRenderer: mtimeOf(join(ROOT, 'out', 'renderer', 'index.html')),
    newestSource: newestSourceMtime(),
    sources: {
      'src/core/ai/prompt.ts': mtimeOf(join(ROOT, 'src', 'core', 'ai', 'prompt.ts')),
      'src/main/services/dict.ts': mtimeOf(join(ROOT, 'src', 'main', 'services', 'dict.ts')),
      'src/main/db/repositories/wordKnowledge.ts': mtimeOf(
        join(ROOT, 'src', 'main', 'db', 'repositories', 'wordKnowledge.ts')
      ),
      'src/renderer/src/components/AiPanel.tsx': mtimeOf(
        join(ROOT, 'src', 'renderer', 'src', 'components', 'AiPanel.tsx')
      ),
      'src/renderer/src/pages/Reader.tsx': mtimeOf(
        join(ROOT, 'src', 'renderer', 'src', 'pages', 'Reader.tsx')
      )
    }
  }
}

/**
 * 清理上一轮产物：只删当前档的截图与主结果，保留 opt-result-*.json / 带其它 TAG 的证据
 * （T6 会先跑默认档、再跑 OPT_INCLUDE_WIP=1 全量档，不希望后一次把前一次 JSON/截图删掉）。
 */
function prepareOutDir() {
  mkdirSync(OUT, { recursive: true })
  const mainName = suffixed('opt-result', 'json')
  for (const entry of readdirSync(OUT)) {
    const isPng = entry.endsWith('.png')
    const isMainResult = entry === mainName
    if (!isPng && !isMainResult) continue
    if (TAG && isPng) continue // 带 TAG 的档期不删其它档截图
    rmSync(join(OUT, entry), { force: true })
  }
}

// ---------------------------------------------------------------- 测试书

/** 生成最小 EPUB：内容固定，item 1/3/4/5/7 要用的词都在这几段里。 */
function writeFixture() {
  const container = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`

  const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:glide-opt-fixture-0001</dc:identifier>
    <dc:title>${FIXTURE_TITLE}</dc:title>
    <dc:creator>Glide Testbench</dc:creator>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-12-05T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>`

  const nav = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en">
<head><meta charset="utf-8"/><title>Contents</title></head>
<body><nav epub:type="toc"><ol><li><a href="ch1.xhtml">One</a></li></ol></nav></body>
</html>`

  const ch1 = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
<head><meta charset="utf-8"/><title>One</title></head>
<body>
  <h1 id="ch1">One</h1>
  <p class="first">The morning mist lingered along the harbor as the bell rang. A gull cried once and then the pier was quiet again, while the fishermen counted their nets and waited for the tide to turn.</p>
  <p>Scientists study the unpredictability of the weather and the predictable patterns of the sea. They predict that the unpredictable result will surprise everyone who reads the final report.</p>
  <p>The delight of the united workers was a detail they would not deliver to the device, nor refuse to design or remain silent about. The definition of inclusion was another matter entirely.</p>
  <p>She hoped, saving what she studied, and the runner told the teacher about the happiness of the children. Everyone agreed that the delightful lesson was worth repeating.</p>
  <p>The harbor market opened early and the fishermen carried their baskets along the wet stones. A small boat moved past the pier while the keeper wrote the numbers into a narrow book and the sky turned from grey to pale gold above the roofs.</p>
  <p>Later the children ran along the shore and counted the gulls that circled over the water. The teacher waited near the old bell and watched the tide slide back from the steps, leaving a line of shells and bright stones behind.</p>
  <p>In the afternoon the wind changed and the boats came home one by one. The keeper closed his book, the market grew quiet, and the harbor settled again into the long slow rhythm of the coast.</p>
  <p>By evening the lamps were lit along the front and the water held a soft reflection of the sky. A few people walked slowly past the pier, talking about the weather and the price of fish, while the last boat was tied beside the wall.</p>
  <p>The night was calm and the bell did not ring again until the morning. Far out at sea a light moved slowly across the dark, and the harbor waited for another day of nets and tides and patient work.</p>
</body>
</html>`

  const files = {
    mimetype: strToU8('application/epub+zip'),
    'META-INF/container.xml': strToU8(container),
    'OEBPS/content.opf': strToU8(opf),
    'OEBPS/nav.xhtml': strToU8(nav),
    'OEBPS/ch1.xhtml': strToU8(ch1)
  }
  const zipped = zipSync(files, { level: 0 })
  writeFileSync(FIXTURE, Buffer.from(zipped))

  // ---- 大章节测试书（item 3：TreeWalker 长章扫描的 long task 观测）----
  // 320 段 × 每段约 55 词 ≈ 1.8 万词：翻页时 encounterWordRanges 要遍历整章文本节点，
  // 足以观察扫描是否造成 >50ms 的 long task。每段都含 harbor，保证每页都有可画命中。
  const longParagraph = (index) => {
    const n = index + 1
    return `<p>Harbor ${n} the fishermen watched the tide and counted their nets while the morning mist lingered over the quiet pier. The bell rang once and the gulls turned above the water as the harbor settled into another slow and patient day of work.</p>`
  }
  const longBody = Array.from({ length: 320 }, (_, index) => longParagraph(index)).join('\n  ')
  const longCh1 = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
<head><meta charset="utf-8"/><title>Long One</title></head>
<body>
  <h1 id="long1">Long One</h1>
  ${longBody}
</body>
</html>`
  const longTitle = 'Opt Long Fixture'
  const longOpf = opf
    .replace('glide-opt-fixture-0001', 'glide-opt-long-fixture-0001')
    .replace(`<dc:title>${FIXTURE_TITLE}</dc:title>`, `<dc:title>${longTitle}</dc:title>`)
  const longFiles = {
    mimetype: strToU8('application/epub+zip'),
    'META-INF/container.xml': strToU8(container),
    'OEBPS/content.opf': strToU8(longOpf),
    'OEBPS/nav.xhtml': strToU8(nav),
    'OEBPS/ch1.xhtml': strToU8(longCh1)
  }
  const longZipped = zipSync(longFiles, { level: 0 })
  writeFileSync(LONG_FIXTURE, Buffer.from(longZipped))
  return { mainBytes: zipped.length, longBytes: longZipped.length }
}

// ---------------------------------------------------------------- AI mock（OpenAI 兼容）

/**
 * 本地 AI mock：只实现 /models 与 /chat/completions。
 * - stream=true → SSE 分块，内容按 system 判断（追问 / 主干 / 整句解释）；
 * - stream=false → 复习卡补全用的 JSON。
 * 请求体全部记下来，item 7 的 messages 顺序断言直接读它。
 */
async function startMockAi() {
  /** slow=true 时把每块间隔拉到 120ms，给「停止」按钮留出可点的窗口（item 7 停止/重试） */
  const state = { requests: [], slow: false }

  const server = createServer((req, res) => {
    if (req.method === 'GET' && req.url?.includes('/models')) {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ data: [{ id: 'opt-mock' }] }))
      return
    }
    if (req.method !== 'POST') {
      res.writeHead(404).end()
      return
    }
    let raw = ''
    req.on('data', (chunk) => {
      raw += chunk
    })
    req.on('end', () => {
      let body = {}
      try {
        body = JSON.parse(raw || '{}')
      } catch {
        body = {}
      }
      const messages = Array.isArray(body.messages) ? body.messages : []
      const system = typeof messages[0]?.content === 'string' ? messages[0].content : ''
      const lastUser =
        [...messages].reverse().find((message) => message?.role === 'user')?.content ?? ''
      state.requests.push({
        at: Date.now(),
        path: req.url,
        stream: body.stream === true,
        model: body.model,
        thinking: body.thinking ?? null,
        reasoning_effort: body.reasoning_effort ?? null,
        messages: messages.map((message) => ({
          role: message?.role,
          content: typeof message?.content === 'string' ? message.content : ''
        }))
      })

      if (body.stream !== true) {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    senseIndex: 0,
                    gloss: 'mock 句中释义',
                    translation: 'mock 整句翻译'
                  })
                }
              }
            ],
            usage: { prompt_tokens: 11, completion_tokens: 7 }
          })
        )
        return
      }

      let answer
      if (system.includes('这是一次追问')) {
        answer = state.slow
          ? `短答：${lastUser}。${'补充说明一句，让流式输出足够长，便于在途中点停止。'.repeat(12)}`
          : `短答：${lastUser}`
      } else if (system.includes('**主干**')) {
        answer = '**主干**\n> The mist lingered（薄雾停留）\n\n**从句与修饰**\n- as the bell rang：时间状语从句\n\n**一句话**\n> 主干是 mist lingered，其余是伴随与时间修饰。'
      } else {
        answer =
          '**翻译**\n> 清晨的薄雾沿着港口停留，钟声响起。\n\n## 1. 结构分析\n\n这是一个由 as 连接的时间状语复合句。\n\n## 2. 分句逐层拆解（含逐词/短语解析）\n\n- **The morning mist lingered along the harbor**\n  - mist：名词，主语\n  - lingered：动词，谓语\n\n## 3. 整体结构\n\n> The mist / lingered / as the bell rang'
      }
      void (async () => {
        try {
          res.writeHead(200, {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
            Connection: 'keep-alive'
          })
          const pieces = answer.match(/[\s\S]{1,48}/g) ?? [answer]
          for (const piece of pieces) {
            res.write(
              `data: ${JSON.stringify({ choices: [{ delta: { content: piece } }] })}\n\n`
            )
            await sleep(state.slow ? 120 : 12)
          }
          res.write(
            `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 21, completion_tokens: Math.max(1, pieces.length) } })}\n\n`
          )
          res.write('data: [DONE]\n\n')
          res.end()
        } catch {
          // 客户端取消（停止按钮 / 关面板）会断开连接，这里正常收尾即可
          try {
            res.end()
          } catch {
            /* ignore */
          }
        }
      })()
    })
  })

  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  return {
    state,
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(() => resolve()))
  }
}

// ---------------------------------------------------------------- CDP helper

async function connectCdp(port, timeoutMs = 120000) {
  const watchdog = Date.now() + timeoutMs
  let target = null
  while (Date.now() < watchdog) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/list`)
      const list = await response.json()
      target = list.find((entry) => entry.type === 'page' && entry.webSocketDebuggerUrl)
      if (target) break
    } catch {
      /* Electron 还没起来 */
    }
    await sleep(300)
  }
  if (!target) throw new Error(`等待 CDP 页面目标超时（端口 ${port}）`)

  const ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true })
    ws.addEventListener('error', reject, { once: true })
  })

  let seq = 0
  const pending = new Map()
  ws.addEventListener('message', (event) => {
    let message
    try {
      message = JSON.parse(event.data)
    } catch {
      return
    }
    if (message.id && pending.has(message.id)) {
      const { resolve, reject } = pending.get(message.id)
      pending.delete(message.id)
      if (message.error) reject(new Error(JSON.stringify(message.error)))
      else resolve(message.result)
      return
    }
    if (message.method === 'Runtime.exceptionThrown') {
      const details = message.params?.exceptionDetails
      pageExceptions.push(
        details?.exception?.description?.split('\n')[0] ?? details?.text ?? 'exception'
      )
    } else if (message.method === 'Runtime.consoleAPICalled' && message.params?.type === 'error') {
      pageExceptions.push(
        (message.params.args ?? [])
          .map((arg) => arg?.value ?? arg?.description ?? '')
          .join(' ')
          .slice(0, 300)
      )
    }
  })

  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++seq
      pending.set(id, { resolve, reject })
      try {
        ws.send(JSON.stringify({ id, method, params }))
      } catch (error) {
        pending.delete(id)
        reject(error)
      }
    })

  async function evaluate(expression) {
    const response = await send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true
    })
    if (response?.exceptionDetails) {
      throw new Error(
        response.exceptionDetails.exception?.description ??
          response.exceptionDetails.text ??
          'evaluate failed'
      )
    }
    return response?.result?.value
  }

  async function waitFor(expression, timeoutMs = 15000, intervalMs = 120) {
    // 必须把页面里的表达式收成 Boolean：直接返回 DOM 节点时 CDP 会报
    // "Object reference chain is too long"（returnByValue 序列化 DOM 树）。
    const probe = `(() => { try { return Boolean(${expression}) } catch (error) { return false } })()`
    const deadline = Date.now() + timeoutMs
    let lastError = null
    while (Date.now() < deadline) {
      try {
        const value = await evaluate(probe)
        if (value) return true
      } catch (error) {
        lastError = error
      }
      await sleep(intervalMs)
    }
    throw new Error(
      `waitFor 超时：${expression.slice(0, 160)}${lastError ? `（最后错误：${lastError.message}）` : ''}`
    )
  }

  async function screenshot(name) {
    try {
      const shot = await send('Page.captureScreenshot', { format: 'png' })
      const file = join(OUT, `${name}${TAG ? `-${TAG}` : ''}.png`)
      writeFileSync(file, Buffer.from(shot.data, 'base64'))
      return file
    } catch (error) {
      console.warn(`截图失败 ${name}: ${error instanceof Error ? error.message : error}`)
      return null
    }
  }

  async function mouseMove(x, y, modifiers = 0) {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, modifiers })
  }
  async function mouseDown(x, y, button = 'left', modifiers = 0) {
    await send('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x,
      y,
      button,
      buttons: button === 'right' ? 2 : 1,
      clickCount: 1,
      modifiers
    })
  }
  async function mouseUp(x, y, button = 'left', modifiers = 0) {
    await send('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x,
      y,
      button,
      buttons: 0,
      clickCount: 1,
      modifiers
    })
  }
  async function pressKey(key, code = key, modifiers = 0) {
    const virtual = { Escape: 27, ArrowRight: 39, ArrowLeft: 37, Enter: 13 }[key]
    await send('Input.dispatchKeyEvent', {
      type: 'rawKeyDown',
      key,
      code,
      modifiers,
      ...(virtual ? { windowsVirtualKeyCode: virtual, nativeVirtualKeyCode: virtual } : {})
    })
    await send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key,
      code,
      modifiers,
      ...(virtual ? { windowsVirtualKeyCode: virtual, nativeVirtualKeyCode: virtual } : {})
    })
  }

  await send('Runtime.enable')
  await send('Page.enable')
  return {
    ws,
    send,
    evaluate,
    waitFor,
    screenshot,
    mouseMove,
    mouseDown,
    mouseUp,
    pressKey,
    close: () => {
      try {
        ws.close()
      } catch {
        /* ignore */
      }
    }
  }
}

// ---------------------------------------------------------------- Electron 启动

/** 找一个空闲端口：队友可能同时用固定端口跑自己的 CDP 探针（9447/9448…），撞上会连错应用。 */
function findFreePort() {
  return new Promise((resolve, reject) => {
    const server = createNetServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      server.close(() => resolve(port))
    })
  })
}

/** 固定端口时先确认没被占用；占用就明确报错，绝不悄悄连到别人的 Electron 上。 */
function assertPortFree(port) {
  return new Promise((resolve, reject) => {
    const server = createNetServer()
    server.once('error', (error) => {
      reject(
        new Error(
          `CDP 端口 ${port} 已被占用（${error.code ?? 'listen failed'}）。可能是队友的 Electron 探针；` +
            '换一个 OPT_CDP_PORT，或去掉它让脚本自动挑空闲端口。'
        )
      )
    })
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)))
  })
}

function launchElectron(port) {
  if (!existsSync(ELECTRON)) {
    throw new Error(`找不到 Electron 二进制：${ELECTRON}（见 docs/10 §3.3）`)
  }
  if (!existsSync(BUILD_MAIN)) {
    throw new Error(`找不到构建产物 ${BUILD_MAIN}；先跑 npm.cmd run build（本脚本不自动构建）`)
  }
  rmSync(PROFILE, { recursive: true, force: true })
  mkdirSync(PROFILE, { recursive: true })
  const env = { ...process.env }
  // docs/10 §3.2：父进程带 ELECTRON_RUN_AS_NODE 时 Electron 会退化成 Node 直接崩
  delete env.ELECTRON_RUN_AS_NODE
  // 本地 AI mock 不能被系统代理绕走（Node 24+ 可能读 NODE_USE_ENV_PROXY）
  delete env.HTTP_PROXY
  delete env.HTTPS_PROXY
  delete env.ALL_PROXY
  delete env.NODE_USE_ENV_PROXY
  const child = spawn(
    ELECTRON,
    ['.', `--remote-debugging-port=${port}`, `--user-data-dir=${PROFILE}`],
    { cwd: ROOT, env, stdio: 'ignore', windowsHide: false }
  )
  return child
}

function killElectron(child) {
  if (!child || child.killed) return
  try {
    // Windows 上 Electron 的子进程（GPU/renderer）不随主进程退出时，用树杀兜底
    if (process.platform === 'win32' && child.pid) {
      spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true
      })
    } else {
      child.kill()
    }
  } catch {
    /* ignore */
  }
}

// ---------------------------------------------------------------- 书页 / 阅读器 helper

const VIEW_DOC = `document.querySelector('foliate-view')?.renderer?.getContents?.()[0]?.doc ?? null`

/** 当前页正文与 foliate 页码 */
const pageStateExpr = `(() => {
  const view = document.querySelector('foliate-view')
  const doc = view?.renderer?.getContents?.()[0]?.doc ?? null
  return {
    hasDoc: Boolean(doc),
    text: doc?.body ? (doc.body.textContent || '') : '',
    page: view?.renderer ? Number(view.renderer.page) : null,
    pages: view?.renderer ? Number(view.renderer.pages) : null,
    fontPx: doc?.body ? Number.parseFloat(doc.defaultView.getComputedStyle(doc.body).fontSize) : null
  }
})()`

/** 在书页 iframe 里找一个「同一文本节点、同一行后面还有词」的可见英文词 */
const FIND_WORD_EXPR = `(() => {
  const view = document.querySelector('foliate-view')
  const doc = ${VIEW_DOC}
  if (!doc) return { ok: false, reason: 'no-doc' }
  const BLOCKS = 'p, li, blockquote, dd, figcaption, h1, h2, h3, h4, h5, h6'
  const rectOf = (node, start, end) => {
    const range = doc.createRange()
    range.setStart(node, start)
    range.setEnd(node, end)
    const rect = range.getBoundingClientRect()
    return rect.width > 2 && rect.height > 2 ? rect : null
  }
  for (const p of doc.querySelectorAll('p')) {
    const full = (p.textContent || '').trim()
    if (full.length < 120) continue
    if ((full.match(/[.!?。！？]/g) || []).length < 2) continue
    const walker = doc.createTreeWalker(p, doc.defaultView.NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.data
      const re = /[A-Za-z]{4,}/g
      let match
      while ((match = re.exec(text))) {
        const rect = rectOf(node, match.index, match.index + match[0].length)
        if (!rect) continue
        const next = text.slice(match.index + match[0].length).match(/^(\\s+)([A-Za-z]{4,})/)
        if (!next || next[2].toLowerCase() === match[0].toLowerCase()) continue
        const nextStart = match.index + match[0].length + next[1].length
        const nextRect = rectOf(node, nextStart, nextStart + next[2].length)
        if (!nextRect) continue
        if (Math.abs(nextRect.top - rect.top) > 4 || nextRect.left - rect.right < 2) continue
        const x = rect.left + rect.width / 2
        const y = rect.top + rect.height / 2
        const hit = doc.elementFromPoint(x, y)
        if (!hit || !hit.closest(BLOCKS)) continue
        const frame = doc.defaultView.frameElement?.getBoundingClientRect()
        return {
          ok: true,
          word: match[0],
          x,
          y,
          rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
          frame: frame ? { left: frame.left, top: frame.top } : { left: 0, top: 0 },
          paragraphText: full.replace(/\\s+/g, ' ')
        }
      }
    }
  }
  return { ok: false, reason: 'no-word' }
})()`

/** 在书页里按单词文本选中一个完整词（边界校验），返回 iframe 坐标 */
const selectWordExpr = (word) => `(() => {
  const doc = ${VIEW_DOC}
  if (!doc) return { ok: false, reason: 'no-doc' }
  const target = ${JSON.stringify(String(word).toLowerCase())}
  const token = /[a-z']/i
  for (const p of doc.querySelectorAll('p')) {
    const walker = doc.createTreeWalker(p, doc.defaultView.NodeFilter.SHOW_TEXT)
    while (walker.nextNode()) {
      const node = walker.currentNode
      const value = node.nodeValue || ''
      const lower = value.toLowerCase()
      let at = lower.indexOf(target)
      while (at >= 0) {
        const before = lower[at - 1] || ''
        const after = lower[at + target.length] || ''
        if (!token.test(before) && !token.test(after)) {
          const range = doc.createRange()
          range.setStart(node, at)
          range.setEnd(node, at + target.length)
          const selection = doc.getSelection()
          selection.removeAllRanges()
          selection.addRange(range)
          const rect = range.getBoundingClientRect()
          const x = rect.left + rect.width / 2
          const y = rect.top + rect.height / 2
          const fire = (type, cx, cy) => {
            const element = doc.elementFromPoint(cx, cy) || doc.body
            element.dispatchEvent(
              new doc.defaultView.MouseEvent(type, {
                bubbles: true,
                cancelable: true,
                clientX: cx,
                clientY: cy,
                button: 0,
                view: doc.defaultView
              })
            )
          }
          fire('mousedown', x - Math.min(14, rect.width / 3), y)
          fire('mousemove', x, y)
          fire('mouseup', x, y)
          return { ok: true, x, y, text: value.slice(at, at + target.length) }
        }
        at = lower.indexOf(target, at + 1)
      }
    }
  }
  return { ok: false, reason: 'word-not-found' }
})()`

/** 往书页 iframe 的 elementFromPoint 处派发鼠标事件；extra 用来带修饰键 */
const dispatchInFrameExpr = (type, x, y, extra = '') => `(() => {
  const doc = ${VIEW_DOC}
  if (!doc) return false
  const element = doc.elementFromPoint(${x}, ${y}) || doc.body
  element.dispatchEvent(new doc.defaultView.MouseEvent('${type}', {
    bubbles: true,
    cancelable: true,
    clientX: ${x},
    clientY: ${y},
    button: 0,
    view: doc.defaultView
    ${extra}
  }))
  return true
})()`

const keyInFrameExpr = (type, key, extra = '') => `(() => {
  const doc = ${VIEW_DOC}
  if (!doc) return false
  doc.dispatchEvent(new doc.defaultView.KeyboardEvent('${type}', {
    key: '${key}',
    bubbles: true,
    cancelable: true
    ${extra}
  }))
  return true
})()`

/**
 * 当前页里某个英文词的可见位置（iframe 坐标 + 窗口坐标）。
 * 只认完整词边界、且四个边都在 iframe 视口内（避免选到下一屏的文本）。
 */
const wordSpotExpr = (word) => `(() => {
  const doc = ${VIEW_DOC}
  if (!doc) return { ok: false, reason: 'no-doc' }
  const target = ${JSON.stringify(String(word).toLowerCase())}
  const token = /[a-z']/i
  const vw = doc.documentElement.clientWidth
  const vh = doc.documentElement.clientHeight
  const frame = doc.defaultView?.frameElement?.getBoundingClientRect()
  const BLOCKS = 'p, li, blockquote, dd, figcaption, h1, h2, h3, h4, h5, h6'
  for (const block of doc.querySelectorAll(BLOCKS)) {
    const walker = doc.createTreeWalker(block, doc.defaultView.NodeFilter.SHOW_TEXT)
    while (walker.nextNode()) {
      const node = walker.currentNode
      const value = node.nodeValue || ''
      const lower = value.toLowerCase()
      let at = lower.indexOf(target)
      while (at >= 0) {
        const before = lower[at - 1] || ''
        const after = lower[at + target.length] || ''
        if (!token.test(before) && !token.test(after)) {
          const range = doc.createRange()
          range.setStart(node, at)
          range.setEnd(node, at + target.length)
          const rect = range.getBoundingClientRect()
          if (
            rect.width > 2 &&
            rect.height > 2 &&
            rect.top >= -1 &&
            rect.bottom <= vh + 1 &&
            rect.left >= -1 &&
            rect.right <= vw + 1
          ) {
            return {
              ok: true,
              word: value.slice(at, at + target.length),
              x: rect.left + rect.width / 2,
              y: rect.top + rect.height / 2,
              rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
              winX: (frame?.left ?? 0) + rect.left + rect.width / 2,
              winY: (frame?.top ?? 0) + rect.top + rect.height / 2
            }
          }
        }
        at = lower.indexOf(target, at + 1)
      }
    }
  }
  return { ok: false, reason: 'word-not-visible' }
})()`

/**
 * 在**当前可见页**里找一个贴近窗口右缘 / 下缘的英文词（item 1 的边缘气泡断言）。
 * 用窗口坐标判断，阈值刻意留出余量：右缘 vw-220、下缘 vh-150。
 */
const edgeWordExpr = (edge) => `(() => {
  const doc = ${VIEW_DOC}
  if (!doc) return { ok: false, reason: 'no-doc' }
  const vw = window.innerWidth
  const vh = window.innerHeight
  const frame = doc.defaultView?.frameElement?.getBoundingClientRect()
  const frameLeft = frame?.left ?? 0
  const frameTop = frame?.top ?? 0
  const BLOCKS = 'p, li, blockquote, dd, figcaption, h1, h2, h3, h4, h5, h6'
  let count = 0
  let best = null
  let bestScore = -Infinity
  for (const block of doc.querySelectorAll(BLOCKS)) {
    const walker = doc.createTreeWalker(block, doc.defaultView.NodeFilter.SHOW_TEXT)
    while (walker.nextNode()) {
      const node = walker.currentNode
      const text = node.data || ''
      const re = /[A-Za-z]{4,}/g
      let match
      while ((match = re.exec(text))) {
        const range = doc.createRange()
        range.setStart(node, match.index)
        range.setEnd(node, match.index + match[0].length)
        const rect = range.getBoundingClientRect()
        if (!(rect.width > 2 && rect.height > 2)) continue
        count += 1
        const winLeft = frameLeft + rect.left
        const winRight = frameLeft + rect.right
        const winTop = frameTop + rect.top
        const winBottom = frameTop + rect.bottom
        if (winLeft < 0 || winRight > vw + 1 || winTop < 4 || winBottom > vh - 4) continue
        const score = ${JSON.stringify(edge)} === 'right' ? winRight : winBottom
        if (score <= bestScore) continue
        const hit = doc.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
        if (!hit || !hit.closest(BLOCKS)) continue
        bestScore = score
        best = {
          ok: true,
          word: match[0],
          x: rect.left + rect.width / 2,
          y: rect.top + rect.height / 2,
          rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
          winX: frameLeft + rect.left + rect.width / 2,
          winY: frameTop + rect.top + rect.height / 2,
          edge: ${JSON.stringify(edge)},
          distanceToEdge: Math.round(${JSON.stringify(edge)} === 'right' ? vw - winRight : vh - winBottom),
          innerWidth: vw,
          innerHeight: vh
        }
      }
    }
  }
  if (best) return { ...best, stats: { words: count } }
  return {
    ok: false,
    reason: 'no-edge-word',
    innerWidth: vw,
    innerHeight: vh,
    stats: { words: count, frame: frame ? { left: Math.round(frame.left), top: Math.round(frame.top), width: Math.round(frame.width), height: Math.round(frame.height) } : null }
  }
})()`

/** 读 Alt 气泡：词、释义、窗口矩形、有无动画、是否误弹菜单/查词面板 */
const READ_HOVER_GLOSS = `(() => {
  const bubble = document.querySelector('.hover-gloss')
  const menu = Boolean(document.querySelector('.sel-menu'))
  const dict = Boolean(document.querySelector('.dict-panel'))
  const ai = Boolean(document.querySelector('.ai-panel'))
  if (!bubble) return { exists: false, menu, dict, ai }
  const rect = bubble.getBoundingClientRect()
  const style = getComputedStyle(bubble)
  return {
    exists: true,
    word: (bubble.querySelector('.hover-gloss__word')?.textContent ?? '').trim(),
    gloss: (bubble.querySelector('.hover-gloss__gloss')?.textContent ?? '').trim(),
    title: bubble.querySelector('.hover-gloss__gloss')?.getAttribute('title') ?? '',
    rect: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height },
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
    animationName: style.animationName,
    menu,
    dict,
    ai
  }
})()`

/** 阅读舞台 / 停靠分栏 / 翻页覆盖层的几何（item 8：dock 不被截进纸页） */
const DOCK_GEOMETRY = `(() => {
  const view = document.querySelector('foliate-view')
  const stage = document.querySelector('.reader__stage')
  const hostEl = document.querySelector('.reader__host')
  const dockEl = document.querySelector('.reader__dock')
  const layerEl = document.querySelector('.reader__turn-layer')
  const host = hostEl?.getBoundingClientRect()
  const dock = dockEl?.getBoundingClientRect()
  const layer = layerEl?.getBoundingClientRect()
  const turns = Array.from(document.querySelectorAll('.reader__turn-layer .turn')).map((el) => {
    const r = el.getBoundingClientRect()
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }
  })
  const cs = stage ? getComputedStyle(stage) : null
  return {
    docked: Boolean(document.querySelector('.reader--docked')),
    host: host ? { left: host.left, top: host.top, right: host.right, bottom: host.bottom, width: host.width } : null,
    dock: dock ? { left: dock.left, top: dock.top, right: dock.right, bottom: dock.bottom, width: dock.width } : null,
    layer: layer ? { left: layer.left, top: layer.top, right: layer.right, bottom: layer.bottom } : null,
    pageRight: cs ? cs.getPropertyValue('--page-right').trim() : '',
    turnCount: turns.length,
    turns,
    dockPanel: (() => {
      const p = document.querySelector('.reader__dock .dict-panel, .reader__dock .ai-panel, .reader__dock .panel--notes')
      return p ? (p.className || '') : null
    })(),
    floatingDict: Boolean(document.querySelector('.dict-panel')) && !document.querySelector('.reader__dock .dict-panel'),
    dictOpen: Boolean(document.querySelector('.dict-panel')),
    dictOpen: Boolean(document.querySelector('.dict-panel')),
    page: view?.renderer ? Number(view.renderer.page) : null,
    flow: view?.renderer?.getAttribute?.('flow') ?? null,
    innerWidth: window.innerWidth
  }
})()`

/** 停靠/取消固定切换的逐帧采样：面板既不在 dock 也不在浮窗 = 掉了一帧（首帧断言） */
const PIN_SAMPLE = `(() => ({
  dock: Boolean(document.querySelector('.reader__dock')),
  dockPanel: Boolean(document.querySelector('.reader__dock .dict-panel, .reader__dock .ai-panel, .reader__dock .panel--notes')),
  anyPanel: Boolean(document.querySelector('.dict-panel, .ai-panel, .panel--notes')),
  docked: Boolean(document.querySelector('.reader--docked'))
}))()`

function createReaderHelpers(cdp) {
  const { evaluate, waitFor, screenshot } = cdp

  async function readerState() {
    return evaluate(pageStateExpr)
  }

  async function waitReaderReady(timeoutMs = 60000) {
    await waitFor(
      `(() => {
        const view = document.querySelector('foliate-view')
        const doc = view?.renderer?.getContents?.()[0]?.doc
        return Boolean(document.querySelector('.reader') && doc && doc.body && (doc.body.textContent || '').trim().length > 30 && !document.querySelector('.reader__overlay'))
      })()`,
      timeoutMs
    )
    await sleep(350)
  }

  /** 打开指定书（library 里按 data-book-id 找）；已经开着同一本就什么都不做 */
  async function openBook(bookId) {
    const already = await evaluate(`Boolean(document.querySelector('.reader'))`)
    if (already) return
    await waitFor(`document.querySelector('.library')`, 60000)
    const clicked = await evaluate(`(() => {
      const card = document.querySelector('[data-book-id="' + ${JSON.stringify(bookId)} + '"]')
      const button = card?.querySelector('.book-card__open')
      if (button) button.click()
      else card?.click()
      return Boolean(card)
    })()`)
    if (!clicked) throw new Error(`书库里找不到 bookId=${bookId}`)
    await waitReaderReady()
  }

  function findWordSpot() {
    return evaluate(FIND_WORD_EXPR)
  }

  async function selectWord(word) {
    const selected = await evaluate(selectWordExpr(word))
    if (!selected?.ok) throw new Error(`书页里找不到词 ${word}：${selected?.reason ?? ''}`)
    return selected
  }

  function clickMenuItem(label) {
    return evaluate(`(() => {
      const button = Array.from(document.querySelectorAll('.sel-menu__item'))
        .find((item) => (item.textContent || '').includes(${JSON.stringify(label)}))
      if (!button) return false
      button.click()
      return true
    })()`)
  }

  async function openDictPanel(word) {
    // 先翻到「这一页看得见」这个词：selectWord 只保证章节里存在，页面在别的屏上时菜单位置没意义
    await gotoWord(word).catch(() => false)
    await selectWord(word)
    await waitFor(`document.querySelector('.sel-menu')`, 15000)
    await clickMenuItem('查词')
    await waitFor(`document.querySelector('.dict-panel')`, 10000)
    await waitFor(
      `(() => {
        const panel = document.querySelector('.dict-panel')
        if (!panel) return false
        const hint = panel.querySelector('.dict-panel__hint')?.textContent ?? ''
        return !hint.includes('查询中')
      })()`,
      12000
    )
    await sleep(180)
    return readDictPanel()
  }

  function readDictPanel() {
    return evaluate(`(() => {
      const panel = document.querySelector('.dict-panel')
      if (!panel) return { open: false }
      const personal = panel.querySelector('.dict-panel__personal')
      const senses = panel.querySelector('.dict-panel__senses')
      const cognate = panel.querySelector('.dict-panel__cognate')
      return {
        open: true,
        headword: panel.querySelector('.dict-panel__headword')?.textContent?.trim() ?? '',
        personal: personal
          ? {
              label: personal.querySelector('.dict-panel__personal-label')?.textContent?.trim() ?? '',
              text: personal.querySelector('.dict-panel__personal-text')?.textContent?.trim() ?? '',
              meta: personal.querySelector('.dict-panel__personal-meta')?.textContent?.trim() ?? '',
              contextOpen: Boolean(personal.querySelector('details.dict-panel__personal-sentence')),
              ariaLabel: personal.getAttribute('aria-label')
            }
          : null,
        personalBeforeSenses: Boolean(
          personal && senses && (personal.compareDocumentPosition(senses) & Node.DOCUMENT_POSITION_FOLLOWING)
        ),
        cognate: cognate
          ? {
              text: (cognate.textContent || '').replace(/\\s+/g, ' ').trim(),
              title: cognate.getAttribute('title') ?? ''
            }
          : null,
        hint: panel.querySelector('.dict-panel__hint')?.textContent?.trim() ?? '',
        senseCount: panel.querySelectorAll('.dict-panel__sense').length
      }
    })()`)
  }

  async function closeDictPanel() {
    await evaluate(`document.querySelector('.dict-panel .dict-panel__close')?.click()`)
    await waitFor(`!document.querySelector('.dict-panel')`, 6000).catch(() => undefined)
    await sleep(120)
  }

  async function closeOverlays() {
    for (let i = 0; i < 3; i += 1) {
      const open = await evaluate(
        `Boolean(document.querySelector('.dict-panel, .ai-panel, .panel--notes, .sel-menu, .modal'))`
      )
      if (!open) break
      await evaluate(
        `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`
      )
      await sleep(220)
    }
    await sleep(120)
  }

  async function turnPage(direction) {
    const selector = direction > 0 ? '.reader__page-btn--next' : '.reader__page-btn--prev'
    const clicked = await evaluate(`(() => {
      const button = document.querySelector(${JSON.stringify(selector)})
      if (button) { button.click(); return true }
      return false
    })()`)
    if (!clicked) {
      await evaluate(
        `window.dispatchEvent(new KeyboardEvent('keydown', { key: '${direction > 0 ? 'ArrowRight' : 'ArrowLeft'}', bubbles: true }))`
      )
    }
    await sleep(750)
  }

  /** 当前可见页上是否真的能看到这个词（区分章节里存在 ≠ 这一页看得到） */
  const wordVisibleExpr = (word) => `(() => {
    const doc = ${VIEW_DOC}
    if (!doc) return false
    const target = ${JSON.stringify(String(word).toLowerCase())}
    const token = /[a-z']/i
    const vw = doc.documentElement.clientWidth
    const vh = doc.documentElement.clientHeight
    for (const p of doc.querySelectorAll('p')) {
      const walker = doc.createTreeWalker(p, doc.defaultView.NodeFilter.SHOW_TEXT)
      while (walker.nextNode()) {
        const node = walker.currentNode
        const value = node.nodeValue || ''
        const lower = value.toLowerCase()
        let at = lower.indexOf(target)
        while (at >= 0) {
          const before = lower[at - 1] || ''
          const after = lower[at + target.length] || ''
          if (!token.test(before) && !token.test(after)) {
            const range = doc.createRange()
            range.setStart(node, at)
            range.setEnd(node, at + target.length)
            const rect = range.getBoundingClientRect()
            if (
              rect.width > 2 &&
              rect.height > 2 &&
              rect.top >= -1 &&
              rect.bottom <= vh + 1 &&
              rect.left >= -1 &&
              rect.right <= vw + 1
            ) {
              return true
            }
          }
          at = lower.indexOf(target, at + 1)
        }
      }
    }
    return false
  })()`

  /** 翻页直到「这一页看得见」word（最多 maxPages 页）；找不到返回 false */
  async function gotoWord(word, maxPages = 12) {
    for (let i = 0; i < maxPages; i += 1) {
      if (await evaluate(wordVisibleExpr(word))) return true
      await turnPage(1)
    }
    return evaluate(wordVisibleExpr(word))
  }

  /** 翻到指定页码（foliate 的 renderer.page 是 1 基） */
  async function gotoPageNumber(pageNumber, maxSteps = 12) {
    for (let i = 0; i < maxSteps; i += 1) {
      const state = await readerState()
      if (state.page === pageNumber) return true
      await turnPage(state.page < pageNumber ? 1 : -1)
    }
    return (await readerState()).page === pageNumber
  }

  /** 窗口宽度（Browser 域失败时退回 window.resizeTo） */
  async function resizeWindow(width, height) {
    try {
      const info = await cdp.send('Browser.getWindowForTarget')
      if (info?.windowId) {
        await cdp.send('Browser.setWindowBounds', {
          windowId: info.windowId,
          bounds: { width, height, windowState: 'normal' }
        })
      }
    } catch {
      await evaluate(`window.resizeTo(${width}, ${height})`).catch(() => undefined)
    }
    for (let i = 0; i < 40; i += 1) {
      const current = await evaluate('window.innerWidth')
      if (Math.abs(current - width) <= 40) {
        await sleep(250)
        return current
      }
      await evaluate(`window.resizeTo(${width}, ${height})`).catch(() => undefined)
      await sleep(200)
    }
    return evaluate('window.innerWidth')
  }

  // 书 id 在导入之后才会赋值；用闭包变量给 readReaderStyle 用
  let bookIdForStyle = null
  function bindStyleBookId(bookId) {
    bookIdForStyle = bookId
  }
  async function readReaderStyle() {
    return evaluate(`window.api.settings.getReaderStyle(${JSON.stringify(bookIdForStyle)})`)
  }

  /** 保存排版 + 重载页面 + 重开书（Reader 只在挂载时读一次排版） */
  async function applyReaderStyle(bookId, patch) {
    const current = await evaluate(
      `window.api.settings.getReaderStyle(${JSON.stringify(bookId)})`
    )
    const next = { ...current, ...patch }
    await evaluate(
      `window.api.settings.saveReaderStyle(${JSON.stringify(next)}, ${JSON.stringify(bookId)})`
    )
    await cdp.send('Page.reload')
    await sleep(2500)
    await waitFor(`document.querySelector('.library')`, 30000)
    await openBook(bookId)
    await waitReaderReady()
    return { before: current, after: next }
  }

  async function setFontSize(bookId, fontSize) {
    return applyReaderStyle(bookId, { fontSize })
  }

  async function setInteraction(patch) {
    return evaluate(`(async () => {
      const current = await window.api.settings.getInteraction()
      return window.api.settings.saveInteraction({ ...current, ...${JSON.stringify(patch)} })
    })()`)
  }

  async function getInteraction() {
    return evaluate('window.api.settings.getInteraction()')
  }

  async function setAppearance(patch) {
    return evaluate(`(async () => {
      const current = await window.api.settings.getAppearance()
      return window.api.settings.saveAppearance({ ...current, ...${JSON.stringify(patch)} })
    })()`)
  }

  async function getAppearance() {
    return evaluate('window.api.settings.getAppearance()')
  }

  async function openSettingsDialog() {
    const opened = await evaluate(`(() => {
      const button = Array.from(document.querySelectorAll('.reader__actions button'))
        .find((item) => (item.textContent || '').includes('设置'))
      if (!button) return false
      button.click()
      return true
    })()`)
    if (!opened) throw new Error('阅读器顶栏找不到「设置」按钮')
    await waitFor(`document.querySelector('.modal--settings')`, 10000)
    await sleep(250)
  }

  async function closeSettingsDialog() {
    await evaluate(
      `document.querySelector('.modal--settings .modal__header button')?.click()`
    )
    await waitFor(`!document.querySelector('.modal--settings')`, 8000).catch(() => undefined)
    await sleep(250)
  }

  /** 设置页里的「开 / 关」两态开关（按 data-setting 字段找） */
  async function clickSettingToggle(field, label) {
    const clicked = await evaluate(`(() => {
      const field = document.querySelector('[data-setting="' + ${JSON.stringify(field)} + '"]')
      if (!field) return false
      const button = Array.from(field.querySelectorAll('button'))
        .find((item) => (item.textContent || '').trim() === ${JSON.stringify(label)})
      if (!button) return false
      button.click()
      return true
    })()`)
    await sleep(450)
    return clicked
  }

  async function reviewStats() {
    return evaluate('window.api.review.stats()')
  }

  /** 读卡片：直接走「全部卡片」搜索（renderer 上能拿到的最全口径） */
  async function readCards(query) {
    const result = await evaluate(
      `window.api.review.catalog({ groupBy: 'added', query: ${JSON.stringify(query)}, limit: 20 })`
    )
    return {
      total: result?.total ?? null,
      cards: (result?.cards ?? []).map((card) => ({
        id: card.id,
        surface: card.surface,
        gloss: card.gloss,
        glossSource: card.glossSource,
        mastered: card.mastered,
        bookTitle: card.bookTitle
      }))
    }
  }

  async function createCard(input) {
    return evaluate(`window.api.review.create(${JSON.stringify(input)})`)
  }

  async function masterCard(cardId, mastered = true) {
    return evaluate(
      `window.api.review.master(${JSON.stringify(cardId)}, ${mastered})`
    )
  }

  async function lookupDict(word) {
    return evaluate(`window.api.dict.lookup(${JSON.stringify(word)})`)
  }

  async function configureMockAi(mockUrl) {
    return evaluate(`window.api.ai.saveConfig({
      baseUrl: ${JSON.stringify(mockUrl)},
      model: 'opt-mock',
      apiKey: 'sk-opt-smoke',
      thinking: false
    })`)
  }

  async function typeInto(selector, text) {
    return evaluate(`(() => {
      const element = document.querySelector(${JSON.stringify(selector)})
      if (!element) return false
      const prototype = element instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype
      const setter = Object.getOwnPropertyDescriptor(prototype, 'value').set
      setter.call(element, ${JSON.stringify(text)})
      element.dispatchEvent(new Event('input', { bubbles: true }))
      return true
    })()`)
  }

  async function clickByText(selector, text) {
    return evaluate(`(() => {
      const element = Array.from(document.querySelectorAll(${JSON.stringify(selector)}))
        .find((item) => (item.textContent || '').includes(${JSON.stringify(text)}))
      if (!element) return false
      element.click()
      return true
    })()`)
  }

  /** 当前页一个可见单词的位置（先用 gotoWord 保证这一页看得到） */
  async function wordSpot(word) {
    return evaluate(wordSpotExpr(word))
  }

  /** 当前页贴近窗口右缘 / 下缘的单词（找不到返回 {ok:false}） */
  function findEdgeWord(edge) {
    return evaluate(edgeWordExpr(edge))
  }

  /** 记住最后一次 Alt 悬停探针的位置：气泡超时诊断要用它做命中测试 */
  let lastHoverSpot = null

  /** 往书页 iframe 的指针位置派发 mousemove（可带 altKey），触发 Alt 悬停探针 */
  async function hoverAt(spot, extra = ', altKey: true') {
    lastHoverSpot = spot
    await evaluate(dispatchInFrameExpr('mousemove', spot.x, spot.y, extra))
  }

  async function releaseAlt() {
    await evaluate(keyInFrameExpr('keyup', 'Alt', ', altKey: false'))
    await evaluate(
      `window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Alt', bubbles: true }))`
    )
  }

  function readHoverGloss() {
    return evaluate(READ_HOVER_GLOSS)
  }

  /** 等 Alt 气泡；超时时把交互配置 / 浮层 / 文档状态一起带进错误，方便定位脚本还是产品问题 */
  async function waitHoverGloss(timeoutMs = 6000, spot = null) {
    try {
      await waitFor(`document.querySelector('.hover-gloss')`, timeoutMs)
      return { ok: true }
    } catch (error) {
      const effectiveSpot = spot ?? lastHoverSpot
      const probe = effectiveSpot
        ? `{ x: ${Number(effectiveSpot.x) || 0}, y: ${Number(effectiveSpot.y) || 0} }`
        : 'null'
      const diag = await evaluate(`(async () => {
        const interaction = await window.api.settings.getInteraction().catch(() => null)
        const view = document.querySelector('foliate-view')
        const contents = view?.renderer?.getContents?.() ?? []
        const doc = contents[0]?.doc ?? null
        const frame = doc?.defaultView?.frameElement?.getBoundingClientRect() ?? null
        const stage = document.querySelector('.reader__stage')?.getBoundingClientRect() ?? null
        const host = document.querySelector('.reader__host')?.getBoundingClientRect() ?? null
        const spot = ${probe}
        let hit = null
        if (doc && spot) {
          try {
            const el = doc.elementFromPoint(spot.x, spot.y)
            hit = el ? { tag: el.tagName, cls: String(el.className || '').slice(0, 60), text: (el.textContent || '').slice(0, 30) } : null
          } catch (error) {
            hit = { error: String(error) }
          }
        }
        return {
          altHoverGloss: interaction?.altHoverGloss ?? null,
          sentenceModifier: interaction?.sentenceModifier ?? null,
          menu: Boolean(document.querySelector('.sel-menu')),
          dict: Boolean(document.querySelector('.dict-panel')),
          docked: Boolean(document.querySelector('.reader--docked')),
          panels: document.querySelectorAll('.reader__stage > .panel').length,
          panelHeadings: Array.from(document.querySelectorAll('.reader__stage > .panel .panel__heading'))
            .map((el) => (el.textContent || '').trim()),
          contents: contents.length,
          innerWidth: window.innerWidth,
          docClient: doc ? { w: doc.documentElement.clientWidth, h: doc.documentElement.clientHeight } : null,
          stage: stage ? { left: stage.left, top: stage.top, width: stage.width, height: stage.height } : null,
          host: host ? { left: host.left, top: host.top, width: host.width, height: host.height } : null,
          frame: frame ? { left: frame.left, top: frame.top, width: frame.width, height: frame.height } : null,
          hoverInk: doc ? doc.querySelectorAll('.glide-hover-ink').length : null,
          spot,
          hit,
          active: document.activeElement?.tagName ?? null
        }
      })()`).catch((diagError) => ({ diagError: String(diagError) }))
      throw new Error(`${error.message}；diag=${JSON.stringify(diag)}`)
    }
  }

  /** 窗口级键盘：Reader 的兜底监听挂在 window 上（菜单/设置里也能用） */
  async function pressWindowKey(key, extra = '') {
    return evaluate(`(() => {
      const event = new KeyboardEvent('keydown', { key: ${JSON.stringify(key)}, bubbles: true, cancelable: true ${extra} })
      window.dispatchEvent(event)
      return event.defaultPrevented
    })()`)
  }

  /** 阅读舞台 / dock / 翻页层几何 */
  function readDockGeometry() {
    return evaluate(DOCK_GEOMETRY)
  }

  /** 持续采样一个表达式（毫秒），用于「停靠切换首帧」「角标生命周期」这类时间断言 */
  async function sampleFor(ms, expr, interval = 40) {
    const samples = []
    const end = Date.now() + ms
    while (Date.now() < end) {
      samples.push(await evaluate(expr).catch(() => null))
      await sleep(interval)
    }
    return samples
  }

  /** 打开阅读器右侧「排版」抽屉 */
  async function openTypesetDrawer() {
    const opened = await evaluate(`(() => {
      const button = Array.from(document.querySelectorAll('.reader__bar button'))
        .find((item) => (item.textContent || '').trim() === '排版')
      if (!button) return false
      button.click()
      return true
    })()`)
    if (!opened) throw new Error('阅读器顶栏找不到「排版」按钮')
    await waitFor(
      `Array.from(document.querySelectorAll('.panel__heading')).some((el) => (el.textContent || '').includes('排版'))`,
      8000
    )
    await sleep(200)
  }

  async function closeTypesetDrawer() {
    // 顶栏「排版」是切换按钮：再点一次最稳（不依赖抽屉内部关闭按钮的文案）
    const toggled = await evaluate(`(() => {
      const button = Array.from(document.querySelectorAll('.reader__bar button'))
        .find((item) => (item.textContent || '').trim() === '排版')
      if (!button) return false
      button.click()
      return true
    })()`)
    if (!toggled) {
      await evaluate(`(() => {
        const panel = Array.from(document.querySelectorAll('.reader__stage > .panel'))
          .find((el) => (el.querySelector('.panel__heading')?.textContent || '').includes('排版'))
        const close = panel ? Array.from(panel.querySelectorAll('.panel__header button'))
          .find((b) => (b.textContent || '').includes('关闭')) : null
        if (close) { close.click(); return true }
        return false
      })()`)
    }
    await waitFor(
      `!Array.from(document.querySelectorAll('.reader__stage > .panel'))
        .some((el) => (el.querySelector('.panel__heading')?.textContent || '').includes('排版'))`,
      6000
    ).catch(() => undefined)
    await sleep(250)
  }

  /** 点排版抽屉里某个「开关/档位」按钮（按精确文案，或 theme-option 的 data-theme-option） */
  async function clickDrawerButton(label, options = {}) {
    const clicked = await evaluate(`(() => {
      const panel = Array.from(document.querySelectorAll('.reader__stage > .panel'))
        .find((el) => (el.querySelector('.panel__heading')?.textContent || '').includes('排版'))
      if (!panel) return false
      const buttons = Array.from(panel.querySelectorAll('button'))
      const themeKey = ${JSON.stringify(options.themeKey ?? null)}
      const target = themeKey
        ? buttons.find((b) => b.getAttribute('data-theme-option') === themeKey) ||
          panel.querySelector('.theme-option--' + themeKey)
        : buttons.find((b) => (b.textContent || '').trim() === ${JSON.stringify(label)})
      if (!target) return false
      target.click()
      return true
    })()`)
    await sleep(450)
    return clicked
  }

  /** 关设置弹窗后 Reader 会重读划词交互配置；用真实设置页开关，验证 UI 链路 */
  async function toggleInteractionSetting(field, label) {
    await openSettingsDialog()
    const clicked = await clickSettingToggle(field, label)
    await closeSettingsDialog()
    await sleep(500)
    return clicked
  }

  /** 静默收词角标 */
  function readQuickAddBadge() {
    return evaluate(`(() => {
      const badge = document.querySelector('.reader__quickadd')
      return badge
        ? {
            text: (badge.textContent || '').trim(),
            kind: badge.getAttribute('data-quick-add'),
            role: badge.getAttribute('role')
          }
        : null
    })()`)
  }

  /** 卡片搜索总数（review.catalog 的 query 口径） */
  async function catalogTotal(query) {
    const result = await evaluate(
      `window.api.review.catalog({ groupBy: 'added', query: ${JSON.stringify(query)}, limit: 20 })`
    )
    return {
      total: result?.total ?? null,
      cards: (result?.cards ?? []).map((card) => ({
        surface: card.surface,
        lemma: card.lemma,
        gloss: card.gloss,
        glossSource: card.glossSource,
        kind: card.kind,
        bookTitle: card.bookTitle
      }))
    }
  }

  /** 关掉浮层（Esc 逐层），不离开阅读器 */
  async function ensureReaderNoOverlays() {
    for (let i = 0; i < 4; i += 1) {
      const open = await evaluate(
        `Boolean(document.querySelector('.dict-panel, .ai-panel, .panel--notes, .sel-menu, .modal, .reader__dock'))`
      )
      if (!open) break
      await evaluate(
        `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`
      )
      await sleep(260)
    }
    await sleep(120)
  }

  /** 回书库（Esc 逐层；有浮层先收浮层） */
  async function leaveReader() {
    for (let i = 0; i < 6; i += 1) {
      const open = await evaluate(`Boolean(document.querySelector('.reader'))`)
      if (!open) break
      await evaluate(
        `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`
      )
      await sleep(650)
    }
    await waitFor(`document.querySelector('.library')`, 15000)
    await sleep(300)
  }

  /** 换书：先回书库，再打开目标书 */
  async function switchBook(bookId) {
    const open = await evaluate(`Boolean(document.querySelector('.reader'))`)
    if (open) await leaveReader()
    await openBook(bookId)
    await waitReaderReady()
  }

  /** 新 profile 的设置默认值（clean startup 断言） */
  async function readSettingsDefaults() {
    const [interaction, appearance, shortcuts] = await Promise.all([
      evaluate('window.api.settings.getInteraction()'),
      evaluate('window.api.settings.getAppearance()'),
      evaluate('window.api.settings.getShortcuts()')
    ])
    return { interaction, appearance, shortcuts }
  }

  /**
   * 尝试把 window.api.dict.lookup 换成会失败的探针（T5-O1：词库查询失败时首次 Esc 不被吞）。
   * contextBridge 暴露的对象可能是只读的：能打就打，打不上由调用方记 skipped。
   */
  async function installFailingLookup() {
    const result = await evaluate(`(() => {
      const dict = window.api?.dict
      if (!dict) return { ok: false, reason: 'no-window-api-dict' }
      const original = dict.lookup
      if (typeof original !== 'function') return { ok: false, reason: 'lookup-not-function' }
      window.__optLookupCalls = []
      window.__optLookupOriginal = original
      const probe = function (word) {
        window.__optLookupCalls.push(String(word))
        return Promise.reject(new Error('injected-dict-failure'))
      }
      let patch = 'assign'
      try { dict.lookup = probe } catch (error) { patch += ':threw' }
      let patched = dict.lookup === probe
      if (!patched) {
        try {
          Object.defineProperty(dict, 'lookup', { configurable: true, value: probe })
          patch += '+define'
          patched = dict.lookup === probe
        } catch (error) {
          patch += '+define-threw'
        }
      }
      return { ok: patched, patch, originalType: typeof original }
    })()`)
    return result
  }

  async function lookupCallCount() {
    return evaluate(`(Array.isArray(window.__optLookupCalls) ? window.__optLookupCalls.slice() : [])`)
  }

  async function restoreLookup() {
    return evaluate(`(() => {
      const dict = window.api?.dict
      const original = window.__optLookupOriginal
      if (!dict || typeof original !== 'function') return false
      try { dict.lookup = original } catch (error) {}
      if (dict.lookup !== original) {
        try { Object.defineProperty(dict, 'lookup', { configurable: true, value: original }) } catch (error) {}
      }
      delete window.__optLookupOriginal
      return dict.lookup === original
    })()`)
  }

  /**
   * 给 capturePage 套一层记录器：停靠时翻页的截图矩形必须只覆盖正文页（不含 dock）。
   * 同样依赖 contextBridge 对象可写；不可写返回 false，调用方退回几何断言。
   */
  async function instrumentCapturePage() {
    return evaluate(`(() => {
      const reader = window.api?.reader
      if (!reader || typeof reader.capturePage !== 'function') return { ok: false, reason: 'no-capture-page' }
      const original = reader.capturePage
      if (reader.__optCaptureWrapped) return { ok: true, wrapped: true }
      window.__optCaptures = []
      const wrapped = function (rect) {
        try { window.__optCaptures.push({ ...rect, at: Date.now() }) } catch (error) {}
        return original.apply(reader, arguments)
      }
      reader.__optCaptureWrapped = true
      try { reader.capturePage = wrapped } catch (error) {}
      let patched = reader.capturePage === wrapped
      if (!patched) {
        try { Object.defineProperty(reader, 'capturePage', { configurable: true, value: wrapped }) } catch (error) {}
        patched = reader.capturePage === wrapped
      }
      return { ok: patched, wrapped: true }
    })()`)
  }

  function readCaptures() {
    return evaluate(`(Array.isArray(window.__optCaptures) ? window.__optCaptures.slice() : [])`)
  }

  function clearCaptures() {
    return evaluate(`(() => { window.__optCaptures = []; return true })()`)
  }

  return {
    readerState,
    waitReaderReady,
    openBook,
    switchBook,
    leaveReader,
    findWordSpot,
    selectWord,
    wordSpot,
    findEdgeWord,
    hoverAt,
    releaseAlt,
    readHoverGloss,
    waitHoverGloss,
    pressWindowKey,
    clickMenuItem,
    openDictPanel,
    readDictPanel,
    closeDictPanel,
    closeOverlays,
    ensureReaderNoOverlays,
    turnPage,
    gotoWord,
    gotoPageNumber,
    resizeWindow,
    applyReaderStyle,
    setFontSize,
    readReaderStyle,
    bindStyleBookId,
    setInteraction,
    getInteraction,
    setAppearance,
    getAppearance,
    openSettingsDialog,
    closeSettingsDialog,
    clickSettingToggle,
    toggleInteractionSetting,
    readSettingsDefaults,
    reviewStats,
    readCards,
    createCard,
    masterCard,
    lookupDict,
    configureMockAi,
    typeInto,
    clickByText,
    openTypesetDrawer,
    closeTypesetDrawer,
    clickDrawerButton,
    readDockGeometry,
    sampleFor,
    readQuickAddBadge,
    catalogTotal,
    installFailingLookup,
    lookupCallCount,
    restoreLookup,
    instrumentCapturePage,
    readCaptures,
    clearCaptures,
    evaluate: cdp.evaluate,
    send: cdp.send,
    waitFor: cdp.waitFor,
    screenshot
  }
}

// ---------------------------------------------------------------- 纯函数：prompt.ts

/**
 * item 7 的纯函数断言：不启动 Electron，直接 import src/core/ai/prompt.ts。
 * 覆盖模板 id（explain.v3 / word.v1 / explain.backbone.v1 / .followup）与 messages 顺序。
 */
async function runPromptChecks() {
  const section = 'item7'
  let mod
  try {
    mod = await import(pathToFileURL(join(ROOT, 'src', 'core', 'ai', 'prompt.ts')).href)
  } catch (error) {
    record(section, '导入 src/core/ai/prompt.ts（Node --experimental-strip-types）', false, {
      error: error instanceof Error ? error.message : String(error)
    })
    return
  }
  const {
    buildMessagesFor,
    EXPLAIN_TEMPLATE_ID,
    WORD_TEMPLATE_ID,
    BACKBONE_TEMPLATE_ID
  } = mod

  const base = {
    bookId: 'book-1',
    cfi: 'epubcfi(/6/4!/4/2:0)',
    text: 'It was the best of times, it was the worst of times.',
    mode: 'passage',
    contextBefore: 'Before this sentence.',
    contextAfter: 'After this sentence.'
  }

  const first = buildMessagesFor(base)
  record(
    section,
    '纯函数：首轮整句 = explain.v3 / system+原文两条',
    first.templateId === EXPLAIN_TEMPLATE_ID &&
      first.messages.length === 2 &&
      first.messages[0].role === 'system' &&
      first.messages[1].role === 'user' &&
      first.messages[1].content.includes('It was the best of times'),
    { templateId: first.templateId, roles: first.messages.map((m) => m.role) }
  )

  const wordFirst = buildMessagesFor({ ...base, mode: 'word', word: 'best' })
  record(
    section,
    '纯函数：词模式 = word.v1，user 内容以「词：best」开头',
    wordFirst.templateId === WORD_TEMPLATE_ID &&
      wordFirst.messages.length === 2 &&
      wordFirst.messages[1].content.startsWith('词：best') &&
      wordFirst.messages[1].content.includes('所在句'),
    { templateId: wordFirst.templateId, head: wordFirst.messages[1].content.slice(0, 42) }
  )

  const backbone = buildMessagesFor({ ...base, instruction: 'backbone' })
  record(
    section,
    '纯函数：拆分主干 = explain.backbone.v1 / 独立 system（含「主干」、不含追问规则）',
    backbone.templateId === BACKBONE_TEMPLATE_ID &&
      backbone.messages.length === 2 &&
      backbone.messages[0].content.includes('**主干**') &&
      !backbone.messages[0].content.includes('这是一次追问') &&
      backbone.messages[0].content.includes('不要整句翻译'),
    { templateId: backbone.templateId }
  )

  const follow1 = buildMessagesFor({ ...base, followUp: { history: [], question: '  为什么用 the best？  ' } })
  record(
    section,
    `纯函数：第一轮追问 = ${EXPLAIN_TEMPLATE_ID}.followup / system→原文→问题`,
    follow1.templateId === `${EXPLAIN_TEMPLATE_ID}.followup` &&
      follow1.messages.map((m) => m.role).join(',') === 'system,user,user' &&
      follow1.messages[0].content.startsWith(first.messages[0].content) &&
      follow1.messages[0].content.includes('这是一次追问') &&
      follow1.messages[1].content === first.messages[1].content &&
      follow1.messages[2].content === '为什么用 the best？',
    { templateId: follow1.templateId, roles: follow1.messages.map((m) => m.role) }
  )

  const history = [
    { role: 'user', content: '上一轮问题' },
    { role: 'assistant', content: '上一轮回答' }
  ]
  const follow2 = buildMessagesFor({ ...base, followUp: { history, question: '那这里呢？' } })
  record(
    section,
    '纯函数：第二轮追问 = system→原文→history(user/assistant)→问题',
    follow2.messages.map((m) => m.role).join(',') === 'system,user,user,assistant,user' &&
      follow2.messages[2].content === '上一轮问题' &&
      follow2.messages[3].content === '上一轮回答' &&
      follow2.messages[4].content === '那这里呢？',
    { roles: follow2.messages.map((m) => m.role) }
  )

  const wordFollow = buildMessagesFor({
    ...base,
    mode: 'word',
    word: 'best',
    followUp: { history: [], question: 'best 是什么词性？' }
  })
  record(
    section,
    '纯函数：词模式追问 = word.v1.followup，user 内容仍是词模式',
    wordFollow.templateId === 'word.v1.followup' &&
      wordFollow.messages[1].content.startsWith('词：best'),
    { templateId: wordFollow.templateId }
  )

  const dirty = [
    { role: 'system', content: '非法角色' },
    { role: 'user', content: '   ' },
    { role: 'user', content: null },
    { role: 'assistant', content: 42 },
    { role: 'user', content: 'k1' },
    { role: 'assistant', content: 'a1' },
    { role: 'user', content: 'k2' },
    { role: 'assistant', content: 'a2' },
    { role: 'user', content: 'k3' },
    { role: 'assistant', content: 'a3' }
  ]
  const washed = buildMessagesFor({ ...base, followUp: { history: dirty, question: 'q' } })
  record(
    section,
    '纯函数：history 清洗（丢非法角色/空内容，只留最近 4 条）',
    washed.messages.length === 7 &&
      washed.messages.slice(2, 6).map((m) => m.content).join('|') === 'k2|a2|k3|a3',
    { contents: washed.messages.map((m) => m.content) }
  )

  const blank = buildMessagesFor({ ...base, followUp: { history, question: '   ' } })
  record(
    section,
    '纯函数：空白问题不进入追问分支（templateId 不加 .followup）',
    blank.templateId === EXPLAIN_TEMPLATE_ID && blank.messages.length === 2,
    { templateId: blank.templateId, roles: blank.messages.map((m) => m.role) }
  )

  const againA = buildMessagesFor({ ...base, followUp: { history, question: 'q' } })
  const againB = buildMessagesFor({ ...base, followUp: { history, question: 'q' } })
  record(
    section,
    '纯函数：无状态（同入参两次结果完全一致，缓存 key 稳定）',
    JSON.stringify(againA) === JSON.stringify(againB)
  )
}

// ---------------------------------------------------------------- item 4：个人释义

async function checkItem4(ctx) {
  const { r, book } = ctx
  const section = 'item4'
  const userGloss = '早晨（我在 Opt Fixture 里遇到的意思）'
  const context =
    'The morning mist lingered along the harbor as the bell rang.'

  // 4a. 建一张用户手改的卡 → 再次查词必须带出个人释义，且 bestGloss 与之一致
  const created = await r.createCard({
    kind: 'word',
    surface: 'morning',
    lemma: 'morning',
    gloss: userGloss,
    context,
    contextBefore: '',
    contextAfter: '',
    hitStart: 0,
    hitEnd: 0,
    bookId: book.id,
    cfi: null,
    chapterLabel: 'One',
    glossSource: 'user'
  })
  const morningLookup = await r.lookupDict('morning')
  record(
    section,
    '建卡后再次查词：personalGloss 来自用户手改，bestGloss 与之一致',
    Boolean(created?.card?.id) &&
      morningLookup?.personalGloss?.text === userGloss &&
      morningLookup?.personalGloss?.source === 'user' &&
      morningLookup?.bestGloss === userGloss,
    {
      created: created?.created,
      personalGloss: morningLookup?.personalGloss,
      bestGloss: morningLookup?.bestGloss
    }
  )
  record(
    section,
    '个人释义带出处（书名 + 原句 context）',
    morningLookup?.personalGloss?.bookTitle === FIXTURE_TITLE &&
      String(morningLookup?.personalGloss?.context ?? '').includes('morning mist lingered'),
    {
      bookTitle: morningLookup?.personalGloss?.bookTitle,
      context: morningLookup?.personalGloss?.context
    }
  )

  // 4b. 来源优先级：user 最旧也必须胜过更新的 ai / dict（跨书，book_id null ↔ 本书）
  // 注意：priority 卡不写 context，避免建卡后的异步 AI 补全把 gloss 改掉。
  const nullBookInput = (word, gloss, glossSource) => ({
    kind: 'word',
    surface: word,
    lemma: word,
    gloss,
    context: '',
    bookId: null,
    glossSource
  })
  await r.createCard(nullBookInput('zzsourceone', '用户旧释义（最权威）', 'user'))
  await sleep(25)
  await r.createCard({
    ...nullBookInput('zzsourceone', 'AI 新释义（不该胜出）', 'ai'),
    bookId: book.id
  })
  const sourceOne = await r.lookupDict('zzsourceone')

  await r.createCard(nullBookInput('zzsourcetwo', 'AI 旧释义', 'ai'))
  await sleep(25)
  await r.createCard({
    ...nullBookInput('zzsourcetwo', 'AI 新释义', 'ai'),
    bookId: book.id
  })
  const sourceTwo = await r.lookupDict('zzsourcetwo')

  await r.createCard(nullBookInput('zzsourcethree', '词库释义（最弱）', 'dict'))
  await sleep(25)
  await r.createCard({
    ...nullBookInput('zzsourcethree', '用户释义（胜出）', 'user'),
    bookId: book.id
  })
  const sourceThree = await r.lookupDict('zzsourcethree')

  record(
    section,
    '来源优先级：user（更旧）> ai（更新）',
    sourceOne?.personalGloss?.source === 'user' &&
      sourceOne?.personalGloss?.text === '用户旧释义（最权威）',
    sourceOne?.personalGloss
  )
  record(
    section,
    '同来源取最新：两条 ai 时返回后建的那条',
    sourceTwo?.personalGloss?.source === 'ai' &&
      sourceTwo?.personalGloss?.text === 'AI 新释义' &&
      sourceTwo?.bestGloss === 'AI 新释义',
    sourceTwo?.personalGloss
  )
  record(
    section,
    '来源优先级：user 也胜过 dict（词库首义）',
    sourceThree?.personalGloss?.source === 'user' &&
      sourceThree?.personalGloss?.text === '用户释义（胜出）',
    sourceThree?.personalGloss
  )

  // 4c. review.stats / cards helper 可读（顺带验证建卡确实落库）
  const stats = await r.reviewStats()
  const cards = await r.readCards('zzsourceone')
  record(
    section,
    'review.stats / 全部卡片搜索可读（helper 自检）',
    stats?.available === true &&
      typeof stats?.total === 'number' &&
      stats.total >= 4 &&
      cards.cards.some((card) => card.surface === 'zzsourceone'),
    { stats, cards }
  )

  // 4d. SQL 口径抽查：个人释义只认 word/phrase 卡（kind IN ('word','phrase')）
  await r.createCard({
    kind: 'phrase',
    surface: 'morning mist',
    lemma: 'morning mist',
    gloss: '晨雾（词组卡口径）',
    context,
    bookId: book.id,
    chapterLabel: 'One',
    glossSource: 'user'
  })
  const phraseLookup = await r.lookupDict('morning mist')
  await r.createCard({
    kind: 'sentence',
    surface: context,
    lemma: null,
    gloss: '句子卡释义不该当词条释义',
    context,
    bookId: book.id,
    chapterLabel: 'One',
    glossSource: 'user'
  })
  const sentenceLookup = await r.lookupDict(context)
  const sentenceCards = await r.catalogTotal(context)
  record(
    section,
    'SQL 口径：phrase 卡参与个人释义（kind IN word/phrase），sentence 卡不参与',
    phraseLookup?.personalGloss?.text === '晨雾（词组卡口径）' &&
      phraseLookup?.personalGloss?.source === 'user' &&
      sentenceLookup?.personalGloss === null &&
      sentenceCards.cards.some((card) => card.kind === 'sentence'),
    {
      phrase: phraseLookup?.personalGloss,
      sentence: sentenceLookup?.personalGloss,
      sentenceCardCount: sentenceCards.total
    }
  )

  // 4e. UI：查词面板把「我的释义」排在义项上方
  const panel = await r.openDictPanel('morning')
  await r.screenshot('04-item4-dict-personal')
  record(
    section,
    'UI：查词面板出现「我的释义」，正文与来源/出处正确，并排在义项之前',
    panel?.open === true &&
      panel?.personal?.label === '我的释义' &&
      panel?.personal?.text === userGloss &&
      panel?.personal?.meta.includes('我改过的') &&
      panel?.personal?.meta.includes(FIXTURE_TITLE) &&
      panel?.personal?.contextOpen === true &&
      panel?.personalBeforeSenses === true,
    panel
  )
  await r.closeDictPanel()
}

// ---------------------------------------------------------------- item 5：同源词

async function checkItem5(ctx) {
  const { r } = ctx
  const section = 'item5'

  // 5a. 合成复习库：词根已建卡并标记已掌握
  const seedRoots = ['light', 'liver', 'tail', 'vice', 'main', 'fuse', 'sign', 'unit', 'predict', 'happy']
  const seeded = []
  for (const root of seedRoots) {
    const result = await r.createCard({
      kind: 'word',
      surface: root,
      lemma: root,
      gloss: `词根 ${root}`,
      context: '',
      bookId: null,
      glossSource: 'user'
    })
    if (result?.card?.id) await r.masterCard(result.card.id, true)
    seeded.push({ root, created: result?.created, id: result?.card?.id ?? null })
  }
  record(
    section,
    '合成复习库：10 个词根建卡并标记已掌握',
    seeded.every((entry) => Boolean(entry.id)),
    seeded
  )

  // 5b. 反例：词根都认识，但这些词的 cognate 必须是 null（t12 已修；t18 还在修屈折绕过）
  const negatives = ['delight', 'deliver', 'detail', 'device', 'remain', 'refuse', 'design', 'united']
  const negativeResults = {}
  for (const word of negatives) {
    const lookup = await r.lookupDict(word)
    negativeResults[word] = lookup?.cognate ?? null
  }
  const negativePass = Object.values(negativeResults).every((value) => value === null)
  record(
    section,
    '反例：delight/deliver/detail/device/remain/refuse/design/united 的 cognate 全为 null',
    negativePass,
    negativeResults,
    negativePass ? {} : { pendingFix: 't18（t13 仍报屈折/派生绕过；本项应全 null）' }
  )

  // 5b2. t21 之后的新反例（词根 fine/dice/clue/pare/mute/move/pose 都认识且已掌握）：
  //      definition 等「后缀 + 前缀」深层拆解必须不再提示；delightful→delight 是正确后缀关系。
  const t21Roots = ['fine', 'dice', 'clue', 'pare', 'mute', 'move', 'pose', 'delight']
  const t21Seeded = []
  for (const root of t21Roots) {
    const result = await r.createCard({
      kind: 'word',
      surface: root,
      lemma: root,
      gloss: `词根 ${root}`,
      context: '',
      bookId: null,
      glossSource: 'user'
    })
    if (result?.card?.id) await r.masterCard(result.card.id, true)
    t21Seeded.push({ root, id: result?.card?.id ?? null })
  }
  const t21Negatives = [
    'definition',
    'inclusion',
    'indication',
    'dedication',
    'preparation',
    'immutable',
    'removal',
    'disposal'
  ]
  const t21Results = {}
  for (const word of t21Negatives) {
    const lookup = await r.lookupDict(word)
    t21Results[word] = lookup?.cognate ?? null
  }
  const t21NegativePass = Object.values(t21Results).every((value) => value === null)
  record(
    section,
    't21 新反例：definition/inclusion/indication/dedication/preparation/immutable/removal/disposal 的 cognate 全为 null',
    t21Seeded.every((entry) => Boolean(entry.id)) && t21NegativePass,
    { seeded: t21Seeded, cognates: t21Results }
  )

  const delightful = await r.lookupDict('delightful')
  const prediction = await r.lookupDict('prediction')
  record(
    section,
    't21 正例：delightful→delight（suffix，停用表只作用 prefix）、prediction→predict（suffix，predict 已建）',
    delightful?.cognate?.root === 'delight' &&
      delightful?.cognate?.kind === 'suffix' &&
      delightful?.cognate?.known === true &&
      prediction?.cognate?.root === 'predict' &&
      prediction?.cognate?.kind === 'suffix',
    { delightful: delightful?.cognate, prediction: prediction?.cognate }
  )

  // 5c. 正例：unpredictability/unpredictable → predict(prefix)，happiness → happy(suffix)
  const positives = {}
  for (const word of ['unpredictability', 'unpredictable', 'happiness']) {
    positives[word] = await r.lookupDict(word)
  }
  const positivePass =
    positives.unpredictability?.cognate?.root === 'predict' &&
    positives.unpredictability?.cognate?.kind === 'prefix' &&
    positives.unpredictability?.cognate?.known === true &&
    positives.unpredictable?.cognate?.root === 'predict' &&
    positives.happiness?.cognate?.root === 'happy' &&
    positives.happiness?.cognate?.kind === 'suffix' &&
    positives.happiness?.cognate?.known === true
  record(section, '正例：unpredictability/unpredictable → predict，happiness → happy，且 known=true', positivePass, {
    unpredictability: positives.unpredictability?.cognate,
    unpredictable: positives.unpredictable?.cognate,
    happiness: positives.happiness?.cognate
  })

  // 5d. UI：正例出现提示；反例不出现
  const positivePanel = await r.openDictPanel('unpredictability')
  await r.screenshot('05-item5-dict-cognate')
  record(
    section,
    'UI：unpredictability 头部出现「与已掌握的 predict 同源」',
    positivePanel?.cognate !== null &&
      positivePanel?.cognate?.text.includes('predict') &&
      positivePanel?.cognate?.text.includes('同源') &&
      positivePanel?.cognate?.title.includes('predict'),
    positivePanel?.cognate
  )
  await r.closeDictPanel()

  const delightfulPanel = await r.openDictPanel('delightful')
  await r.screenshot('05-item5-dict-delightful')
  record(
    section,
    'UI：delightful 出现「与已掌握的 delight 同源」（合法后缀派生不被停用表误杀）',
    delightfulPanel?.cognate !== null &&
      delightfulPanel?.cognate?.text.includes('delight') &&
      delightfulPanel?.cognate?.text.includes('同源'),
    delightfulPanel?.cognate
  )
  await r.closeDictPanel()

  const uiNegatives = {}
  for (const word of ['delight', 'united', 'definition', 'inclusion']) {
    const panel = await r.openDictPanel(word)
    uiNegatives[word] = { headword: panel?.headword, cognate: panel?.cognate }
    await r.closeDictPanel()
  }
  record(
    section,
    'UI：delight/united/definition/inclusion 不出现 .dict-panel__cognate（与 API 同口径）',
    Object.values(uiNegatives).every((entry) => entry.cognate === null),
    uiNegatives
  )
}

// ---------------------------------------------------------------- item 7：AI 追问 / 主干

async function checkItem7E2E(ctx) {
  const { r, mock } = ctx
  const section = 'item7'

  // 7a0. 无 Key 场景（干净启动没有配 Key）：AI 面板进入错误态，不出现追问区/主干按钮
  await r.ensureReaderNoOverlays()
  const noKeySpot = await r.findWordSpot()
  if (!noKeySpot?.ok) throw new Error(`无 Key 探针找不到可点击的单词：${noKeySpot?.reason ?? ''}`)
  await r.evaluate(dispatchInFrameExpr('mousedown', noKeySpot.x, noKeySpot.y, ', shiftKey: true'))
  await r.evaluate(dispatchInFrameExpr('mouseup', noKeySpot.x, noKeySpot.y, ', shiftKey: true'))
  await r.evaluate(dispatchInFrameExpr('click', noKeySpot.x, noKeySpot.y, ', shiftKey: true'))
  await r.waitFor(`document.querySelector('.ai-panel')`, 15000)
  await r.waitFor(`document.querySelector('.ai-error')`, 15000)
  const noKeyState = await r.evaluate(`(() => {
    const panel = document.querySelector('.ai-panel')
    return {
      error: (panel?.querySelector('.ai-error__message')?.textContent ?? '').trim(),
      ask: Boolean(panel?.querySelector('.ai-panel__ask')),
      backbone: Boolean(
        Array.from(panel?.querySelectorAll('.ai-panel__actions button') ?? []).find((button) =>
          (button.textContent || '').includes('拆分句子主干')
        )
      ),
      keyButton: Boolean(
        Array.from(panel?.querySelectorAll('.ai-error__actions button') ?? []).find((button) =>
          (button.textContent || '').includes('设置 Key')
        )
      )
    }
  })()`)
  await r.screenshot('07-item7-no-key')
  record(
    section,
    '无 Key：AI 面板进入错误态（提示 API Key），追问输入区不出现（操作按钮保留以便修好 Key 后重试）',
    noKeyState.error.includes('API Key') &&
      noKeyState.ask === false &&
      noKeyState.keyButton === true,
    noKeyState
  )
  await r.closeOverlays()
  await sleep(400)

  // 7a. mock 配置生效
  const config = await r.configureMockAi(mock.url)
  record(section, 'AI 配置指到本地 mock（hasKey=true，不花真实 Key）', config?.hasKey === true, {
    baseUrl: config?.baseUrl,
    model: config?.model,
    hasKey: config?.hasKey
  })

  // 7b. Shift+点击整句 → AI 面板流式结束
  const spot = await r.findWordSpot()
  if (!spot?.ok) throw new Error(`书页里找不到可点击的单词：${spot?.reason ?? ''}`)
  await r.evaluate(dispatchInFrameExpr('mousedown', spot.x, spot.y, ', shiftKey: true'))
  await r.evaluate(dispatchInFrameExpr('mouseup', spot.x, spot.y, ', shiftKey: true'))
  await r.evaluate(dispatchInFrameExpr('click', spot.x, spot.y, ', shiftKey: true'))
  await r.waitFor(`document.querySelector('.ai-panel')`, 15000)
  await r.waitFor(
    `(() => {
      const panel = document.querySelector('.ai-panel')
      if (!panel) return false
      const markdown = panel.querySelector('.ai-markdown')
      return Boolean(markdown && (markdown.textContent || '').trim().length > 20 && !panel.querySelector('.ai-thinking'))
    })()`,
    30000
  )
  const panelAfterOpen = await r.evaluate(`(() => {
    const panel = document.querySelector('.ai-panel')
    return {
      selection: (panel?.querySelector('.ai-panel__selection')?.textContent ?? '').trim(),
      askPresent: Boolean(panel?.querySelector('.ai-panel__ask')),
      askHint: (panel?.querySelector('.ai-panel__ask-hint')?.textContent ?? '').trim(),
      backboneButton: Boolean(
        Array.from(panel?.querySelectorAll('.ai-panel__actions button') ?? []).find((button) =>
          (button.textContent || '').includes('拆分句子主干')
        )
      ),
      meta: (panel?.querySelector('.ai-panel__meta')?.textContent ?? '').trim()
    }
  })()`)
  record(
    section,
    'Shift+点击整句：AI 面板流式结束后出现追问输入区（0/2 轮）与主干按钮',
    panelAfterOpen.selection.includes(spot.word) &&
      panelAfterOpen.askPresent === true &&
      panelAfterOpen.askHint === '0/2 轮' &&
      panelAfterOpen.backboneButton === true,
    panelAfterOpen
  )

  // 7c. 拆分句子主干 → 独立模板重跑（模板差异从 mock 收到的 system 判断）
  const backboneClicked = await r.clickByText('.ai-panel__actions button', '拆分句子主干')
  await r.waitFor(
    `(() => {
      const panel = document.querySelector('.ai-panel')
      const meta = panel?.querySelector('.ai-panel__meta')?.textContent ?? ''
      const markdown = panel?.querySelector('.ai-markdown')?.textContent ?? ''
      return meta.includes('主干拆解') && markdown.includes('主干') && Boolean(panel.querySelector('.ai-panel__ask'))
    })()`,
    30000
  )
  const backboneRequest = [...mock.state.requests].reverse().find(
    (request) => request.stream && request.messages[0]?.content.includes('**主干**')
  )
  record(
    section,
    '拆分句子主干：面板标记「主干拆解」且请求使用独立主干 system',
    backboneClicked === true &&
      Boolean(backboneRequest) &&
      backboneRequest.messages[0].content.includes('只做一件事') &&
      !backboneRequest.messages[0].content.includes('这是一次追问') &&
      backboneRequest.messages[1]?.role === 'user',
    { backboneRequest: backboneRequest ? summarizeRequest(backboneRequest) : null }
  )

  // 7d. 重新生成回到普通整句解释
  await r.clickByText('.ai-panel__actions button', '重新生成')
  await r.waitFor(
    `(() => {
      const panel = document.querySelector('.ai-panel')
      const meta = panel?.querySelector('.ai-panel__meta')?.textContent ?? ''
      const markdown = panel?.querySelector('.ai-markdown')?.textContent ?? ''
      return !meta.includes('主干拆解') && markdown.includes('翻译') && Boolean(panel.querySelector('.ai-panel__ask'))
    })()`,
    30000
  )
  record(section, '点「重新生成」回到普通整句解释（主干标记消失）', true)

  // 7e. 第一轮追问：mock 放慢流式，途中点「停止」→ 已停止 + 重试；重试后仍只占 1 轮
  const q1 = '慢速：这里为什么用这个时态？'
  const q2 = '那有没有更自然的同义替换？'
  const normalRequest = findNormalExplainRequest(mock)
  mock.state.slow = true
  await r.typeInto('.ai-panel__ask-input', q1)
  await r.clickByText('.ai-panel__ask button[type="submit"]', '追问')
  await r.waitFor(
    `(() => {
      const turn = document.querySelector('.ai-followup__turn')
      if (!turn) return false
      return Boolean(Array.from(document.querySelectorAll('.ai-panel__actions button')).find((b) => (b.textContent || '').includes('停止')))
    })()`,
    15000
  )
  await sleep(250)
  const stopClicked = await r.clickByText('.ai-panel__actions button', '停止')
  await r.waitFor(
    `(() => {
      const turn = document.querySelector('.ai-followup__turn')
      if (!turn) return false
      const pending = turn.querySelector('.ai-followup__pending')
      return Boolean(pending && (pending.textContent || '').includes('已停止'))
    })()`,
    15000
  )
  const stoppedTurn = await r.evaluate(`(() => {
    const turn = document.querySelector('.ai-followup__turn')
    const pending = turn?.querySelector('.ai-followup__pending')
    const retry = pending ? Array.from(pending.querySelectorAll('button')).find((b) => (b.textContent || '').includes('重试')) : null
    return {
      pending: (pending?.textContent ?? '').trim(),
      retry: Boolean(retry),
      turns: document.querySelectorAll('.ai-followup__turn').length
    }
  })()`)
  await r.screenshot('07-item7-stop-retry-aborted')
  record(
    section,
    '追问流式中点「停止」：该轮显示「已停止」并给出重试按钮，不新增轮次',
    stopClicked === true && stoppedTurn.pending.includes('已停止') && stoppedTurn.retry === true && stoppedTurn.turns === 1,
    stoppedTurn
  )

  mock.state.slow = false
  await r.evaluate(`(() => {
    const pending = document.querySelector('.ai-followup__pending')
    const retry = pending ? Array.from(pending.querySelectorAll('button')).find((b) => (b.textContent || '').includes('重试')) : null
    if (retry) retry.click()
    return Boolean(retry)
  })()`)
  await r.waitFor(
    `(() => {
      const turns = document.querySelectorAll('.ai-followup__turn')
      if (turns.length < 1) return false
      const content = turns[turns.length - 1].querySelector('.ai-followup__content')
      const hint = document.querySelector('.ai-panel__ask-hint')?.textContent ?? ''
      return (content?.textContent ?? '').trim().length > 4 && hint.includes('1/2 轮')
    })()`,
    30000
  )
  const followRequests = mock.state.requests.filter(
    (request) => request.stream && request.messages[0]?.content.includes('这是一次追问')
  )
  const retryFollow = followRequests[followRequests.length - 1]
  record(
    section,
    '停止后点「重试」：重新请求并完成该轮，仍是 1/2 轮；重试 messages 仍带原文',
    followRequests.length >= 2 &&
      retryFollow?.messages.map((m) => m.role).join(',') === 'system,user,user' &&
      retryFollow?.messages[1].content === normalRequest?.messages[1]?.content &&
      retryFollow?.messages[2].content === q1,
    { count: followRequests.length, request: retryFollow ? summarizeRequest(retryFollow) : null }
  )

  // 7f. 第二轮追问（history 回放）：带上一轮问答，问满后输入框禁用
  await r.typeInto('.ai-panel__ask-input', q2)
  await r.clickByText('.ai-panel__ask button[type="submit"]', '追问')
  await r.waitFor(
    `(() => {
      const turns = document.querySelectorAll('.ai-followup__turn')
      if (turns.length < 2) return false
      const content = turns[turns.length - 1].querySelector('.ai-followup__content')
      const hint = document.querySelector('.ai-panel__ask-hint')?.textContent ?? ''
      return (content?.textContent ?? '').trim().length > 4 && hint.includes('已满 2 轮')
    })()`,
    30000
  )
  const followRequests2 = mock.state.requests.filter(
    (request) => request.stream && request.messages[0]?.content.includes('这是一次追问')
  )
  const secondFollow = followRequests2[followRequests2.length - 1]
  record(
    section,
    '第二轮追问：messages = system→原文→history(user/assistant)→本轮问题',
    followRequests2.length === 3 &&
      secondFollow?.messages.map((m) => m.role).join(',') === 'system,user,user,assistant,user' &&
      secondFollow?.messages[2].content === q1 &&
      secondFollow?.messages[3].content === `短答：${q1}` &&
      secondFollow?.messages[4].content === q2,
    { count: followRequests2.length, request: secondFollow ? summarizeRequest(secondFollow) : null }
  )

  // 7g. 2 轮上限：输入框禁用、提示已满、追问按钮不再可点
  const capState = await r.evaluate(`(() => {
    const input = document.querySelector('.ai-panel__ask-input')
    const button = document.querySelector('.ai-panel__ask button[type="submit"]')
    return {
      turns: document.querySelectorAll('.ai-followup__turn').length,
      disabled: Boolean(input?.disabled),
      placeholder: input?.getAttribute('placeholder') ?? '',
      hint: (document.querySelector('.ai-panel__ask-hint')?.textContent ?? '').trim(),
      submitDisabled: Boolean(button?.disabled)
    }
  })()`)
  await r.screenshot('07-item7-ai-followup')
  record(
    section,
    '2 轮上限：输入框禁用 +「已满 2 轮」提示，只渲染 2 轮问答',
    capState.turns === 2 &&
      capState.disabled === true &&
      capState.hint.includes('已满 2 轮') &&
      capState.submitDisabled === true &&
      capState.placeholder.includes('已问满 2 轮'),
    capState
  )
  await r.closeOverlays()
}

function summarizeRequest(request) {
  return {
    stream: request.stream,
    model: request.model,
    roles: request.messages.map((message) => message.role),
    contents: request.messages.map((message) => String(message.content).slice(0, 80))
  }
}

function findNormalExplainRequest(mock) {
  return mock.state.requests.find(
    (request) =>
      request.stream &&
      !request.messages[0]?.content.includes('这是一次追问') &&
      !request.messages[0]?.content.includes('**主干**')
  )
}

// ---------------------------------------------------------------- helper 自检

async function checkHelpers(ctx) {
  const { r, book, mock } = ctx
  const section = 'helpers'

  // 字号 helper：20px（Reader 只在挂载时读排版，必须重载重开）
  const beforeStyle = await r.readReaderStyle()
  const { after } = await r.setFontSize(book.id, 20)
  const state = await r.readerState()
  record(
    section,
    'helper：setFontSize 保存排版 + 重载重开书后书页字号生效',
    after.fontSize === 20 && Math.abs((state.fontPx ?? 0) - 20) < 0.6,
    { fontSize: after.fontSize, fontPx: state.fontPx }
  )
  await r.applyReaderStyle(book.id, { fontSize: beforeStyle.fontSize })

  // 窗口 helper：宽 / 窄两个方向
  const wide = await r.resizeWindow(1600, 1000)
  const narrow = await r.resizeWindow(1120, 900)
  record(
    section,
    'helper：resizeWindow 可切 >=1200 宽屏与窄屏（innerWidth 跟随）',
    wide >= 1500 && narrow <= 1150,
    { wide, narrow }
  )
  await r.resizeWindow(1280, 900)

  // 设置开关 helper：用真实设置弹窗把 pinPanels 开/关一次（window 已回到窄屏，不会触发分栏）
  const appearanceBefore = await r.getAppearance()
  await r.openSettingsDialog()
  const fieldPresent = await r.evaluate(
    `Boolean(document.querySelector('.modal--settings [data-setting="pinPanels"]'))`
  )
  await r.clickSettingToggle('pinPanels', '开')
  const onValue = (await r.getAppearance())?.pinPanels
  await r.clickSettingToggle('pinPanels', '关')
  const offValue = (await r.getAppearance())?.pinPanels
  await r.closeSettingsDialog()
  record(
    section,
    'helper：设置页开关（data-setting）可读写，pinPanels 开→true / 关→false',
    fieldPresent === true && onValue === true && offValue === false,
    { fieldPresent, onValue, offValue, before: appearanceBefore?.pinPanels }
  )
  await r.setInteraction({}) // 读一次不写坏（空 patch 等价于原值）
  const interaction = await r.getInteraction()
  record(
    section,
    'helper：interaction 设置可读（altHoverGloss / encounterHint 有值）',
    typeof interaction?.altHoverGloss === 'boolean' && typeof interaction?.encounterHint === 'boolean',
    {
      altHoverGloss: interaction?.altHoverGloss,
      encounterHint: interaction?.encounterHint,
      sentenceModifier: interaction?.sentenceModifier
    }
  )
}

// ---------------------------------------------------------------- item 1：Alt 悬停微型释义

/**
 * item 1（t2）断言点（与 HoverGloss.tsx / Reader.tsx 对齐）：
 *   - Alt + 悬停 240ms → 出现 .hover-gloss，词头=指针下的词、释义非空、不弹菜单/查词；
 *   - 松 Alt 立即收起；Alt+轻点也直接浮出且不弹菜单；
 *   - 单页 / 双页 / 滚动模式各测一次；窗口右缘、下缘各测一次（floating-ui 贴边翻转/平移）；
 *   - 关闭 altHoverGloss 开关后悬停不再出现；reduced-motion 下气泡仍在、CSS 动画为 none；
 *   - T5-O1：若可注入词库查询失败 → 首次 Esc 不被吞（能回书库）且同词可重试。
 *
 * 最后一项会把阅读器退回书库（Esc 不被吞的可观测证据），所以本项放在全量档最后跑。
 */
async function checkItem1(ctx) {
  const { r, book } = ctx
  const section = 'item1'
  if (!INCLUDE_WIP) {
    record(section, 'Alt 悬停微型释义气泡（默认档跳过；OPT_INCLUDE_WIP=1 全量档运行）', false, null, {
      skipped: true,
      reason: 'WIP 门槛：用 OPT_INCLUDE_WIP=1 运行'
    })
    return
  }

  await r.ensureReaderNoOverlays()
  await r.resizeWindow(1200, 800)
  await r.waitReaderReady().catch(() => undefined)
  await sleep(500)

  // ---- 1a. 单页：出现 / 不弹菜单 / 松 Alt 收起 / Alt+轻点 ----
  await r.openTypesetDrawer()
  await r.clickDrawerButton('单页')
  await r.closeTypesetDrawer()
  await r.gotoPageNumber(1)
  await sleep(700)
  const spot = await r.wordSpot('morning')
  if (!spot?.ok) throw new Error(`单页找不到 morning：${spot?.reason ?? ''}`)
  await r.hoverAt(spot)
  await r.waitHoverGloss(6000)
  await sleep(180)
  const bubble = await r.readHoverGloss()
  await r.screenshot('01-item1-alt-hover-single')
  record(
    section,
    '单页：Alt 悬停 240ms 出现单行气泡（词头正确、释义非空、不弹菜单/查词）',
    bubble.exists === true &&
      bubble.word.toLowerCase() === spot.word.toLowerCase() &&
      bubble.gloss.length > 0 &&
      bubble.menu === false &&
      bubble.dict === false &&
      bubble.ai === false,
    bubble
  )

  await r.releaseAlt()
  await r.waitFor(`!document.querySelector('.hover-gloss')`, 3000)
  record(section, '松开 Alt：气泡立即收起', true)

  await r.evaluate(dispatchInFrameExpr('mousedown', spot.x, spot.y, ', altKey: true'))
  await r.evaluate(dispatchInFrameExpr('mouseup', spot.x, spot.y, ', altKey: true'))
  await r.evaluate(dispatchInFrameExpr('click', spot.x, spot.y, ', altKey: true'))
  await r.waitHoverGloss(4000, spot)
  const afterClick = await r.readHoverGloss()
  record(
    section,
    'Alt+轻点单词：直接浮出气泡，不弹划词菜单 / 查词面板',
    afterClick.exists === true &&
      afterClick.word.toLowerCase() === spot.word.toLowerCase() &&
      afterClick.menu === false &&
      afterClick.dict === false,
    afterClick
  )
  await r.releaseAlt()
  await sleep(300)

  // ---- 1b. 关闭 altHoverGloss 开关：悬停不再出现（设置页真实开关 → Reader refreshInteraction） ----
  await r.toggleInteractionSetting('altHoverGloss', '关')
  const offInteraction = await r.getInteraction()
  await r.hoverAt(spot)
  await sleep(700)
  const offBubble = await r.readHoverGloss()
  record(
    section,
    '关闭「Alt 悬停微型释义」开关后：Alt 悬停不再出气泡（且没有残留菜单）',
    offInteraction.altHoverGloss === false &&
      offBubble.exists === false &&
      offBubble.menu === false &&
      offBubble.dict === false,
    { altHoverGloss: offInteraction.altHoverGloss, bubble: offBubble }
  )
  await r.releaseAlt()
  await r.toggleInteractionSetting('altHoverGloss', '开')
  await sleep(300)

  // ---- 1c. 双页：不同版式下气泡仍贴词出现 ----
  await r.resizeWindow(1600, 1000)
  await sleep(500)
  await r.openTypesetDrawer()
  await r.clickDrawerButton('双页')
  await r.closeTypesetDrawer()
  await sleep(1000)
  const doubleStyle = await r.readReaderStyle()
  const doubleSpot = await r.wordSpot('morning')
  if (!doubleSpot?.ok) throw new Error(`双页找不到 morning：${doubleSpot?.reason ?? ''}`)
  await r.hoverAt(doubleSpot)
  await r.waitHoverGloss(6000)
  await sleep(180)
  const doubleBubble = await r.readHoverGloss()
  await r.screenshot('01-item1-alt-hover-double')
  record(
    section,
    '双页（1600×1000、spread=double）：Alt 悬停气泡正常出现且不弹菜单',
    doubleBubble.exists === true &&
      doubleBubble.gloss.length > 0 &&
      doubleStyle?.spread === 'double' &&
      (await r.evaluate('window.innerWidth')) >= 1500,
    { spread: doubleStyle?.spread, innerWidth: await r.evaluate('window.innerWidth'), bubble: doubleBubble }
  )
  await r.releaseAlt()
  await sleep(250)

  // ---- 1d. 窗口右缘 / 下缘：气泡必须留在视口内（贴边翻转或平移） ----
  const edgeResults = {}
  for (const edge of ['right', 'bottom']) {
    let edgeSpot = await r.findEdgeWord(edge)
    for (let attempt = 0; attempt < 8 && !edgeSpot?.ok; attempt += 1) {
      await r.turnPage(1)
      edgeSpot = await r.findEdgeWord(edge)
    }
    if (!edgeSpot?.ok) {
      record(section, `窗口${edge === 'right' ? '右' : '下'}缘：当前书页找不到贴近边缘的英文词`, false, edgeSpot, {
        skipped: true,
        reason: '测试书页没有满足阈值的词'
      })
      edgeResults[edge] = { skipped: true, edgeSpot }
      continue
    }
    await r.hoverAt(edgeSpot)
    await r.waitHoverGloss(6000)
    await sleep(180)
    const edgeBubble = await r.readHoverGloss()
    await r.screenshot(`01-item1-alt-hover-edge-${edge}`)
    const inside =
      edgeBubble.exists === true &&
      edgeBubble.rect.left >= -1 &&
      edgeBubble.rect.top >= -1 &&
      edgeBubble.rect.right <= edgeBubble.innerWidth + 1 &&
      edgeBubble.rect.bottom <= edgeBubble.innerHeight + 1
    edgeResults[edge] = { edgeSpot, bubble: edgeBubble, inside }
    record(
      section,
      `窗口${edge === 'right' ? '右' : '下'}缘：气泡贴边不溢出视口（flip/shift 生效）`,
      inside && edgeBubble.word.toLowerCase() === edgeSpot.word.toLowerCase(),
      { edgeSpot: { word: edgeSpot.word, winX: edgeSpot.winX, winY: edgeSpot.winY }, bubble: edgeBubble }
    )
    await r.releaseAlt()
    await sleep(250)
  }

  // ---- 1e. 滚动模式：同样可出气泡 ----
  await r.openTypesetDrawer()
  await r.clickDrawerButton('滚动')
  await r.closeTypesetDrawer()
  await sleep(1200)
  await r.gotoWord('morning')
  await sleep(400)
  const scrollSpot = await r.wordSpot('morning')
  if (!scrollSpot?.ok) throw new Error(`滚动模式找不到 morning：${scrollSpot?.reason ?? ''}`)
  await r.hoverAt(scrollSpot)
  await r.waitHoverGloss(6000)
  await sleep(180)
  const scrollBubble = await r.readHoverGloss()
  await r.screenshot('01-item1-alt-hover-scroll')
  record(
    section,
    '滚动模式：Alt 悬停气泡正常出现且留在视口内',
    scrollBubble.exists === true &&
      scrollBubble.gloss.length > 0 &&
      scrollBubble.rect.left >= -1 &&
      scrollBubble.rect.top >= -1 &&
      scrollBubble.rect.right <= scrollBubble.innerWidth + 1 &&
      scrollBubble.rect.bottom <= scrollBubble.innerHeight + 1,
    scrollBubble
  )
  await r.releaseAlt()
  await sleep(250)

  // ---- 1f. reduced-motion：气泡仍出现，但 CSS 不做位移动画 ----
  await r.send('Emulation.setEmulatedMedia', {
    media: '',
    features: [{ name: 'prefers-reduced-motion', value: 'reduce' }]
  })
  const reducedSpot = await r.wordSpot('morning')
  if (!reducedSpot?.ok) throw new Error('reduced-motion 下找不到 morning')
  await r.hoverAt(reducedSpot)
  await r.waitHoverGloss(6000)
  await sleep(200)
  const reducedBubble = await r.readHoverGloss()
  record(
    section,
    'reduced-motion：气泡照常出现，且 .hover-gloss 动画为 none',
    reducedBubble.exists === true &&
      (reducedBubble.animationName === 'none' || reducedBubble.animationName === ''),
    reducedBubble
  )
  await r.releaseAlt()
  await r.send('Emulation.setEmulatedMedia', {
    media: '',
    features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }]
  })
  await sleep(250)

  // ---- 1g. T5-O1：词库查询失败时首次 Esc 不被吞 + 同词可重试（不可注入则跳过并说明） ----
  await r.ensureReaderNoOverlays()
  const injected = await r.installFailingLookup()
  if (!injected?.ok) {
    record(section, 'T5-O1：词库查询失败时首次 Esc 不被吞 + 同词可重试', false, null, {
      skipped: true,
      reason: `contextBridge 对象只读，无法注入查询失败（${injected?.patch ?? injected?.reason ?? 'unknown'}）——按任务约定在报告标注`
    })
    await r.restoreLookup().catch(() => undefined)
  } else {
    const probeSpot = await r.wordSpot('morning')
    if (!probeSpot?.ok) throw new Error('T5-O1 找不到 morning')
    await r.hoverAt(probeSpot)
    await sleep(700)
    const hiddenBubble = await r.readHoverGloss()
    const callsFirst = await r.lookupCallCount()
    await r.pressWindowKey('Escape')
    const backToLibrary = await r.evaluate(`(async () => {
      const deadline = Date.now() + 10000
      while (Date.now() < deadline) {
        if (document.querySelector('.library') && !document.querySelector('.reader')) return true
        await new Promise((resolve) => setTimeout(resolve, 150))
      }
      return false
    })()`)
    record(
      section,
      'T5-O1：查词失败（无可见气泡）时第一次 Esc 不被吞，能正常回到书库',
      hiddenBubble.exists === false &&
        callsFirst.includes('morning') &&
        backToLibrary === true,
      { hiddenBubble, lookupCalls: callsFirst, backToLibrary }
    )

    await r.openBook(book.id)
    await r.waitReaderReady()
    await r.gotoWord('morning')
    const retrySpot = await r.wordSpot('morning')
    if (!retrySpot?.ok) throw new Error('T5-O1 重开书后找不到 morning')
    const callsBeforeRetry = (await r.lookupCallCount()).length
    await r.hoverAt(retrySpot)
    await sleep(900)
    const callsAfterRetry = await r.lookupCallCount()
    const restored = await r.restoreLookup()
    const health = await r.lookupDict('morning')
    record(
      section,
      'T5-O1：失败后同一个词可再次发起查询（未被 key 卡死），恢复原 lookup 后查词正常',
      callsAfterRetry.length > callsBeforeRetry &&
        callsAfterRetry.filter((word) => word === 'morning').length >= 2 &&
        restored === true &&
        health?.available === true,
      {
        callsBeforeRetry,
        callsAfterRetry,
        restored,
        dictAvailable: health?.available
      }
    )
    await r.releaseAlt()
  }
}

// ---------------------------------------------------------------- item 3：再遇见虚线下划线

/**
 * item 3（t2）断言点：
 *   - 建一张未毕业的卡（lemma 出现在当前页）→ 翻走再翻回 → iframe 的
 *     CSS.highlights['glide-encounter'] 有 ranges，命中词包含卡片 lemma；
 *   - 样式是 1px dotted 下划线、priority=1（压在存储高亮/TTS 之下）；
 *   - 点带线的词直接打开查词面板（不弹划词菜单）；
 *   - 设置里关闭 encounterHint → 当前页的下划线立即清除；再打开并翻页 → 重新画出；
 *   - 大章节（320 段测试书）翻页时用 PerformanceObserver 观测 long task（>50ms）。
 */
async function checkItem3(ctx) {
  const { r, book, longBook } = ctx
  const section = 'item3'
  if (!INCLUDE_WIP) {
    record(section, '再遇见正文虚线下划线（默认档跳过；OPT_INCLUDE_WIP=1 全量档运行）', false, null, {
      skipped: true,
      reason: 'WIP 门槛：用 OPT_INCLUDE_WIP=1 运行'
    })
    return
  }

  const encounterExpr = `(() => {
    const doc = ${VIEW_DOC}
    if (!doc) return { ok: false, reason: 'no-doc' }
    const registry = doc.defaultView.CSS?.highlights
    const highlight = registry?.get('glide-encounter') ?? null
    const style = doc.querySelector('style[data-glide-encounter]')?.textContent ?? ''
    const texts = []
    if (highlight) for (const range of highlight) texts.push(range.toString())
    return {
      ok: Boolean(highlight),
      size: highlight?.size ?? texts.length,
      priority: highlight?.priority ?? null,
      texts: texts.slice(0, 60),
      style
    }
  })()`

  // 确保主书打开
  const readerOpen = await r.evaluate(`Boolean(document.querySelector('.reader'))`)
  if (!readerOpen) {
    await r.openBook(book.id)
    await r.waitReaderReady()
  }
  await r.ensureReaderNoOverlays()

  const target = 'bell'
  await r.createCard({
    kind: 'word',
    surface: target,
    lemma: target,
    gloss: '钟声（再遇见探针）',
    context: MORNING_SENTENCE,
    bookId: book.id,
    cfi: null,
    chapterLabel: 'One',
    glossSource: 'user'
  })

  // 通过 API 建的卡不会触发 Reader 的 refreshEncounter，重载重开书让挂载时重新扫当前页
  await r.applyReaderStyle(book.id, {})
  await r.gotoPageNumber(1)
  await sleep(1400)
  let painted = null
  for (let attempt = 0; attempt < 3 && !painted?.ok; attempt += 1) {
    try {
      await r.waitFor(`(${encounterExpr})`, 8000)
    } catch {
      /* 还没画出来：翻走再翻回触发一次重扫 */
    }
    painted = await r.evaluate(encounterExpr)
    if (painted?.ok) break
    await r.turnPage(1)
    await sleep(1000)
    await r.turnPage(-1)
    await sleep(1600)
  }
  await r.screenshot('03-item3-encounter-hint')
  record(
    section,
    '再遇见：当前页在学词出现 glide-encounter 虚线下划线（命中词含 bell）',
    painted?.ok === true &&
      painted.size > 0 &&
      painted.texts.some((text) => String(text).toLowerCase() === target),
    { size: painted?.size, priority: painted?.priority, texts: painted?.texts?.slice(0, 12) }
  )
  record(
    section,
    '再遇见样式：1px dotted 下划线、priority=1（压在存储高亮/TTS 之下）',
    String(painted?.style ?? '').includes('dotted') &&
      String(painted?.style ?? '').includes('1px') &&
      painted?.priority === 1,
    { priority: painted?.priority, styleHead: String(painted?.style ?? '').split('\n').slice(0, 4) }
  )

  // ---- 3a. 点带线的词：直接查词，不弹划词菜单 ----
  await r.gotoWord('bell')
  await sleep(300)
  const bellSpot = await r.wordSpot('bell')
  if (!bellSpot?.ok) throw new Error(`再遇见点词探针找不到 bell：${bellSpot?.reason ?? ''}`)
  await r.evaluate(dispatchInFrameExpr('mousedown', bellSpot.x, bellSpot.y, ''))
  await r.evaluate(dispatchInFrameExpr('mouseup', bellSpot.x, bellSpot.y, ''))
  await r.evaluate(dispatchInFrameExpr('click', bellSpot.x, bellSpot.y, ''))
  await r.waitFor(`document.querySelector('.dict-panel')`, 10000)
  await r.waitFor(
    `(() => {
      const panel = document.querySelector('.dict-panel')
      if (!panel) return false
      const head = (panel.querySelector('.dict-panel__headword')?.textContent ?? '').trim()
      const hint = panel.querySelector('.dict-panel__hint')?.textContent ?? ''
      return head.length > 0 && !hint.includes('查询中')
    })()`,
    10000
  ).catch(() => undefined)
  const clickState = await r.evaluate(`(() => ({
    headword: (document.querySelector('.dict-panel__headword')?.textContent ?? '').trim(),
    menu: Boolean(document.querySelector('.sel-menu'))
  }))()`)
  await r.screenshot('03-item3-encounter-click')
  record(
    section,
    '点带下划线的在学词：直接打开查词面板，不弹划词菜单',
    String(clickState.headword).toLowerCase() === 'bell' && clickState.menu === false,
    clickState
  )
  await r.closeDictPanel()

  // ---- 3b. 关闭 encounterHint：当前页下划线立即清除；再打开并翻页 → 重新画出 ----
  await r.toggleInteractionSetting('encounterHint', '关')
  const offInteraction = await r.getInteraction()
  await sleep(500)
  const cleared = await r.evaluate(encounterExpr)
  record(
    section,
    '关闭「再遇见提示」开关：当前页虚线下划线立即清除（不重开书）',
    offInteraction.encounterHint === false && cleared.ok === false,
    { encounterHint: offInteraction.encounterHint, highlight: cleared }
  )

  await r.toggleInteractionSetting('encounterHint', '开')
  const onInteraction = await r.getInteraction()
  let repainted = null
  for (let attempt = 0; attempt < 4 && !repainted?.ok; attempt += 1) {
    await r.turnPage(1)
    await sleep(900)
    await r.turnPage(-1)
    await sleep(1400)
    repainted = await r.evaluate(encounterExpr)
  }
  record(
    section,
    '重新打开开关并翻页：虚线下划线重新画出',
    onInteraction.encounterHint === true && repainted?.ok === true && repainted.size > 0,
    { encounterHint: onInteraction.encounterHint, size: repainted?.size }
  )

  // ---- 3c. 大章节 long task 观测 ----
  if (!longBook?.id) {
    record(section, '大章节 long task 观测', false, null, {
      skipped: true,
      reason: '测试书导入失败，没有长章书'
    })
  } else {
    await r.switchBook(longBook.id)
    await sleep(1500)
    await r.createCard({
      kind: 'word',
      surface: 'harbor',
      lemma: 'harbor',
      gloss: '港口（长章再遇见探针）',
      context: 'Harbor the fishermen watched the tide and counted their nets.',
      bookId: longBook.id,
      cfi: null,
      chapterLabel: 'Long One',
      glossSource: 'user'
    })
    // 触发一次扫页，然后装 longtask 观察器
    await r.turnPage(1)
    await sleep(1200)
    await r.turnPage(-1)
    await sleep(1200)
    const observer = await r.evaluate(`(() => {
      window.__optLongTasks = []
      try {
        if (!window.__optLongTaskObserver) {
          window.__optLongTaskObserver = new PerformanceObserver((list) => {
            for (const entry of list.getEntries()) {
              window.__optLongTasks.push({ start: entry.startTime, duration: entry.duration })
            }
          })
          window.__optLongTaskObserver.observe({ entryTypes: ['longtask'] })
        }
        return { ok: true }
      } catch (error) {
        return { ok: false, error: String(error) }
      }
    })()`)

    const paintCounts = []
    const startedAt = await r.evaluate('performance.now()')
    for (let i = 0; i < 6; i += 1) {
      await r.turnPage(1)
      await sleep(950)
      const pagePaint = await r.evaluate(encounterExpr)
      paintCounts.push(pagePaint?.size ?? 0)
    }
    const elapsed = await r.evaluate('performance.now()') - startedAt
    const tasks = await r.evaluate('window.__optLongTasks ?? []')
    const longTasks = tasks.filter((entry) => entry.duration > 50)
    const maxDuration = tasks.reduce((max, entry) => Math.max(max, entry.duration), 0)
    await r.screenshot('03-item3-longchapter')
    record(
      section,
      '大章节（320 段）翻页：TreeWalker 扫描期间 long task 观测（>50ms 计数/最大时长）',
      observer?.ok === true &&
        paintCounts.some((count) => count > 0) &&
        elapsed > 0,
      {
        observer,
        pages: paintCounts.length,
        paintCounts,
        turnWindowMs: Math.round(elapsed),
        longTaskCount: longTasks.length,
        maxLongTaskMs: Number(maxDuration.toFixed(1)),
        longTasks: longTasks.slice(0, 10)
      }
    )
    await r.evaluate(`(() => {
      try { window.__optLongTaskObserver?.disconnect?.() } catch (error) {}
      window.__optLongTaskObserver = null
      return true
    })()`)
    // 回到主书，后续 item8 / item2 / item1 都在主书上
    await r.switchBook(book.id)
  }
}

// ---------------------------------------------------------------- item 8：大屏 Pin 分栏

/**
 * item 8（t5）断言点：
 *   - 设置开关 pinPanels 默认关；打开后窗口 >=1200px 时查词面板头部出现「固定到右侧」；
 *   - 点固定 → 面板进 .reader__dock，正文 host 收窄且右边贴住 dock 左边；
 *   - 三档翻页（直接/平滑/仿真）都不把 dock 截进翻页截图/翻页层（host/layer 右边界不外溢）；
 *   - 取消固定 → 面板回浮窗、正文恢复全宽，切换过程不掉帧（停靠切换首帧）；
 *   - 窄屏（<1200）没有固定按钮且 dock 消失，面板回浮窗；回宽屏按钮回来；
 *   - 停靠 + 滚动模式仍成立；深色主题下 dock 用暗色背景；关开关后退出分栏。
 */
async function checkItem8(ctx) {
  const { r } = ctx
  const section = 'item8'
  if (!INCLUDE_WIP) {
    record(section, '大屏右侧 Pin 分栏（默认档跳过；OPT_INCLUDE_WIP=1 全量档运行）', false, null, {
      skipped: true,
      reason: 'WIP 门槛：用 OPT_INCLUDE_WIP=1 运行'
    })
    return
  }

  const readerOpen = await r.evaluate(`Boolean(document.querySelector('.reader'))`)
  if (!readerOpen) {
    record(section, 'item8 前置：阅读器未打开', false, null, { skipped: true, reason: 'item 3 未回到主书' })
    return
  }
  await r.ensureReaderNoOverlays()
  await r.resizeWindow(1600, 1000)
  await r.openTypesetDrawer()
  await r.clickDrawerButton('翻页')
  await r.clickDrawerButton('单页')
  await r.clickDrawerButton('白纸', { themeKey: 'light' })
  await r.closeTypesetDrawer()
  await sleep(900)

  const appearanceBefore = await r.getAppearance()
  record(
    section,
    '设置默认值：干净启动下 pinPanels 默认关（窄屏回退才有意义）',
    appearanceBefore?.pinPanels === false,
    { pinPanels: appearanceBefore?.pinPanels }
  )

  await r.openSettingsDialog()
  const fieldPresent = await r.evaluate(
    `Boolean(document.querySelector('.modal--settings [data-setting="pinPanels"]'))`
  )
  await r.clickSettingToggle('pinPanels', '开')
  const savedOn = (await r.getAppearance())?.pinPanels
  await r.closeSettingsDialog()
  await sleep(300)
  record(
    section,
    '设置页「宽屏固定分栏」开关可写：打开后 pinPanels=true',
    fieldPresent === true && savedOn === true,
    { fieldPresent, savedOn }
  )

  const captureSpy = await r.instrumentCapturePage()
  await r.gotoPageNumber(1)
  await r.openDictPanel('morning')
  const pinButton = await r.evaluate(`(() => {
    const button = document.querySelector('.dict-panel [data-pin-toggle]')
    return button
      ? { toggle: button.getAttribute('data-pin-toggle'), text: (button.textContent || '').trim() }
      : null
  })()`)
  record(
    section,
    '宽屏打开查词面板：头部出现「固定到右侧」',
    pinButton?.toggle === 'pin' && pinButton.text.includes('固定到右侧'),
    { pinButton, innerWidth: await r.evaluate('window.innerWidth') }
  )

  // ---- 8a. 点击固定：首帧采样 + 几何（host 右边 = dock 左边） ----
  await r.evaluate(`document.querySelector('.dict-panel [data-pin-toggle]')?.click()`)
  const pinSamples = await r.sampleFor(1200, PIN_SAMPLE, 40)
  await r.waitFor(`document.querySelector('.reader__dock .dict-panel')`, 8000).catch(() => undefined)
  await sleep(500)
  const pinned = await r.readDockGeometry()
  const pinGapFrames = pinSamples.filter((sample) => sample && !sample.dockPanel && !sample.anyPanel).length
  const dockSettled = pinSamples.filter((sample) => sample?.dockPanel).length
  await r.screenshot('08-item8-pin-dock')
  record(
    section,
    '点固定：面板停靠 .reader__dock，正文 host 收窄且右边贴住 dock 左边',
    pinned.docked === true &&
      Boolean(pinned.dockPanel) &&
      Boolean(pinned.host && pinned.dock) &&
      pinned.host.width < pinned.innerWidth - 250 &&
      Math.abs(pinned.host.right - pinned.dock.left) <= 2,
    {
      host: pinned.host,
      dock: pinned.dock,
      pageRight: pinned.pageRight,
      dockPanel: pinned.dockPanel,
      unpin: await r.evaluate(`Boolean(document.querySelector('.reader__dock [data-pin-toggle="unpin"]'))`)
    }
  )
  record(
    section,
    '停靠切换首帧：固定过程中面板没有从 DOM 消失（dock 出现后持续可见）',
    pinGapFrames === 0 && dockSettled >= 5,
    { frames: pinSamples.length, pinGapFrames, dockSettled }
  )

  // ---- 8b. 三档翻页：截图矩形 / 翻页层 / host 都不覆盖 dock ----
  const turnModes = [
    { label: '直接', key: 'instant' },
    { label: '平滑', key: 'slide' },
    { label: '仿真', key: 'curl' }
  ]
  const turnResults = []
  for (const mode of turnModes) {
    await r.clearCaptures()
    await r.gotoPageNumber(1)
    await sleep(400)
    await r.openTypesetDrawer()
    const modeClicked = await r.clickDrawerButton(mode.label)
    await r.closeTypesetDrawer()
    await sleep(700)
    const preInfo = await r.evaluate(`(() => {
      const view = document.querySelector('foliate-view')
      const renderer = view?.renderer
      return {
        page: renderer?.page ?? null,
        pages: renderer?.pages ?? null,
        atEnd: renderer?.atEnd ?? null,
        button: Boolean(document.querySelector('.reader__page-btn--next')),
        flow: renderer?.getAttribute?.('flow') ?? null,
        turning: Boolean(document.querySelector('.reader__host--turning')),
        drawerOpen: Array.from(document.querySelectorAll('.reader__stage > .panel'))
          .some((el) => (el.querySelector('.panel__heading')?.textContent || '').includes('排版'))
      }
    })()`)
    const before = await r.readerState()
    await r.turnPage(1)
    await sleep(1500)
    const after = await r.readerState()
    let fallback = null
    if (before.page === after.page) {
      fallback = await r.evaluate(`(async () => {
        const view = document.querySelector('foliate-view')
        if (!view) return { ok: false, error: 'no-view' }
        try {
          await view.goRight()
          return { ok: true }
        } catch (error) {
          return { ok: false, error: String(error) }
        }
      })()`)
      await sleep(1400)
    }
    const afterAll = fallback ? await r.readerState() : after
    const geometry = await r.readDockGeometry()
    const captures = await r.readCaptures()
    const dockLeft = geometry.dock?.left ?? null
    const captureInside =
      dockLeft === null ||
      captures.every((capture) => Number(capture.x) + Number(capture.width) <= dockLeft + 1)
    const layerInside = geometry.layer ? dockLeft === null || geometry.layer.right <= dockLeft + 1 : false
    const hostAligned =
      Boolean(geometry.host && geometry.dock) &&
      Math.abs(geometry.host.right - geometry.dock.left) <= 2
    const pagesAdvanced = before.page !== afterAll.page
    const dockAlive = Boolean(geometry.dockPanel)
    const entry = {
      mode: mode.key,
      modeClicked,
      pagesAdvanced,
      preInfo,
      pageBefore: before.page,
      pageAfter: afterAll.page,
      clickPageAfter: after.page,
      fallback,
      dockAlive,
      captureInside,
      captures,
      layerInside,
      hostAligned,
      layer: geometry.layer
    }
    turnResults.push(entry)
    await r.screenshot(`08-item8-turn-${mode.key}`)
    record(
      section,
      `三档翻页·${mode.label}：翻页后 dock 仍在，截图矩形/翻页层不扫进 dock`,
      modeClicked === true &&
        pagesAdvanced === true &&
        dockAlive === true &&
        captureInside === true &&
        layerInside === true &&
        hostAligned === true,
      entry
    )
  }

  // ---- 8c. 取消固定：回浮窗 + 首帧 ----
  await r.evaluate(`document.querySelector('.reader__dock [data-pin-toggle="unpin"]')?.click()`)
  const unpinSamples = await r.sampleFor(1200, PIN_SAMPLE, 40)
  await sleep(400)
  const unpinned = await r.readDockGeometry()
  const unpinGapFrames = unpinSamples.filter((sample) => sample && !sample.dockPanel && !sample.anyPanel).length
  const floatingFrames = unpinSamples.filter((sample) => sample?.anyPanel && !sample?.dockPanel).length
  await r.screenshot('08-item8-unpin-float')
  record(
    section,
    '取消固定：查词面板回到浮窗、正文恢复全宽，切换过程不掉帧',
    unpinned.docked === false &&
      unpinned.floatingDict === true &&
      unpinned.dock === null &&
      (unpinned.host ? Math.abs(unpinned.host.right - unpinned.innerWidth) <= 2 : false),
    { host: unpinned.host, innerWidth: unpinned.innerWidth, floatingDict: unpinned.floatingDict }
  )
  record(
    section,
    '取消固定首帧：面板一直可见（浮窗或 dock，二者其一）',
    unpinGapFrames === 0 && floatingFrames >= 5,
    { frames: unpinSamples.length, unpinGapFrames, floatingFrames }
  )

  // ---- 8d. 窄屏回退 / 回宽屏按钮回来 ----
  await r.evaluate(`document.querySelector('.dict-panel [data-pin-toggle="pin"]')?.click()`)
  await r.waitFor(`document.querySelector('.reader__dock .dict-panel')`, 8000)
  await r.resizeWindow(1120, 900)
  await sleep(1000)
  const narrow = await r.evaluate(`(() => ({
    pinButtons: document.querySelectorAll('[data-pin-toggle]').length,
    dock: Boolean(document.querySelector('.reader__dock .dict-panel')),
    dictOpen: Boolean(document.querySelector('.dict-panel')),
    floating: Boolean(document.querySelector('.dict-panel')) && !document.querySelector('.reader__dock .dict-panel'),
    innerWidth: window.innerWidth
  }))()`)
  record(
    section,
    '窄屏（<1200）：没有固定按钮、dock 消失、查词面板回到浮窗',
    narrow.pinButtons === 0 && narrow.dock === false && narrow.dictOpen === true && narrow.floating === true,
    narrow
  )

  await r.resizeWindow(1600, 1000)
  await sleep(900)
  const wideAgain = await r.evaluate(`(() => ({
    pinButtons: document.querySelectorAll('[data-pin-toggle]').length,
    pinToggle: document.querySelector('.dict-panel [data-pin-toggle]')?.getAttribute('data-pin-toggle') ?? null,
    dock: Boolean(document.querySelector('.reader__dock'))
  }))()`)
  record(
    section,
    '回到宽屏：固定按钮重新出现（开关仍开），不会自动停靠',
    wideAgain.pinButtons === 1 && wideAgain.pinToggle === 'pin' && wideAgain.dock === false,
    wideAgain
  )

  // ---- 8e. 停靠 + 滚动模式 ----
  await r.evaluate(`document.querySelector('.dict-panel [data-pin-toggle="pin"]')?.click()`)
  await r.waitFor(`document.querySelector('.reader__dock .dict-panel')`, 8000)
  await sleep(400)
  await r.openTypesetDrawer()
  const scrollClicked = await r.clickDrawerButton('滚动')
  await r.closeTypesetDrawer()
  await sleep(1300)
  const scrollGeo = await r.readDockGeometry()
  const scrollStyle = await r.readReaderStyle()
  const scrollPageButtons = await r.evaluate(
    `Boolean(document.querySelector('.reader__page-btn--next')) || Boolean(document.querySelector('.reader__pages'))`
  )
  await r.screenshot('08-item8-dock-scrolled')
  record(
    section,
    '停靠 + 滚动模式：dock 保持、正文仍收窄，不再显示页码/翻页键',
    scrollClicked === true &&
      scrollGeo.docked === true &&
      Boolean(scrollGeo.dockPanel) &&
      scrollGeo.host.width < scrollGeo.innerWidth - 250 &&
      scrollStyle?.flow === 'scrolled' &&
      scrollPageButtons === false,
    { scrollClicked, flow: scrollStyle?.flow, host: scrollGeo.host, pageButtonsVisible: scrollPageButtons }
  )

  // ---- 8f. 深色主题下的 dock ----
  await r.openTypesetDrawer()
  const darkClicked = await r.clickDrawerButton('夜间', { themeKey: 'dark' })
  await r.closeTypesetDrawer()
  await sleep(900)
  const darkDock = await r.evaluate(`(() => {
    const reader = document.querySelector('.reader')
    const dock = document.querySelector('.reader__dock')
    const style = dock ? getComputedStyle(dock) : null
    return {
      theme: reader?.getAttribute('data-theme') ?? null,
      dock: Boolean(dock),
      backgroundImage: style?.backgroundImage ?? '',
      panel: Boolean(document.querySelector('.reader__dock .dict-panel'))
    }
  })()`)
  await r.screenshot('08-item8-dock-dark')
  record(
    section,
    '深色主题下的停靠分栏：reader[data-theme=dark]、dock 使用暗色渐变、卡片仍显示',
    darkClicked === true &&
      darkDock.theme === 'dark' &&
      darkDock.dock === true &&
      /rgba?\(0, 0, 0/.test(darkDock.backgroundImage) &&
      darkDock.panel === true,
    darkDock
  )

  // ---- 8g. 恢复原布局，关开关退出分栏 ----
  await r.openTypesetDrawer()
  await r.clickDrawerButton('翻页')
  await r.clickDrawerButton('白纸', { themeKey: 'light' })
  await r.closeTypesetDrawer()
  await sleep(900)
  await r.openSettingsDialog()
  await r.clickSettingToggle('pinPanels', '关')
  const savedOff = (await r.getAppearance())?.pinPanels
  await r.closeSettingsDialog()
  await sleep(1000)
  const afterOff = await r.evaluate(`(() => ({
    dock: Boolean(document.querySelector('.reader__dock')),
    dockPanel: Boolean(document.querySelector('.reader__dock .dict-panel')),
    dictOpen: Boolean(document.querySelector('.dict-panel')),
    pinButtons: document.querySelectorAll('[data-pin-toggle]').length
  }))()`)
  record(
    section,
    '关开关：pinPanels=false，面板退出分栏回到浮窗',
    savedOff === false && afterOff.dock === false && afterOff.dictOpen === true && afterOff.pinButtons === 0,
    { savedOff, afterOff }
  )
  await r.closeDictPanel()
  // 恢复「自动」双页策略，避免影响后续 item 的默认排版
  await r.openTypesetDrawer()
  await r.clickDrawerButton('自动')
  await r.closeTypesetDrawer()
  await sleep(600)
  void captureSpy
}

// ---------------------------------------------------------------- item 2：快捷键静默收词

/**
 * item 2（t6）断言点：
 *   - 设置开关 instantAdd 默认关；打开后三条入口（划词菜单 / 查词面板 / 快捷键 A）
 *     都直接落库：不弹 ReviewPreviewDialog、页脚出现「+1」角标（约 1.2s 自动消失）；
 *   - 落库卡片 surface 正确、glossSource 为 dict/ai/user 之一（本地词库占位或后台补齐）；
 *   - 同书同词重复收：角标「已收过」，不重复建卡、不重置 FSRS；
 *   - 关闭开关后，菜单「加入复习」恢复预览弹窗，Esc 关闭不写库。
 */
async function checkItem2(ctx) {
  const { r } = ctx
  const section = 'item2'
  /** catalog 搜索会命中 context，且长章书里也有 harbor；静默收词只认主书里的那条 surface 卡 */
  const mainBookCards = (result, surface) =>
    (result?.cards ?? []).filter(
      (card) =>
        String(card.surface).toLowerCase() === String(surface).toLowerCase() &&
        card.bookTitle === FIXTURE_TITLE
    )

  await r.ensureReaderNoOverlays()
  await r.resizeWindow(1200, 800)
  await r.waitReaderReady()
  await sleep(300)

  const beforeToggle = await r.getInteraction()
  record(
    section,
    '设置默认值：instantAdd 默认关（老数据/干净启动都读成 false）',
    beforeToggle?.instantAdd === false,
    { instantAdd: beforeToggle?.instantAdd, altHoverGloss: beforeToggle?.altHoverGloss }
  )

  const toggleOn = await r.toggleInteractionSetting('instantAdd', '开')
  const enabled = await r.getInteraction()
  record(
    section,
    '设置页「快捷键静默收词」开关可写：打开后 instantAdd=true',
    toggleOn === true && enabled?.instantAdd === true,
    { toggleOn, instantAdd: enabled?.instantAdd }
  )

  // ---- 2a. 入口一：划词菜单「加入复习」→ 静默落库 ----
  await r.gotoWord('harbor')
  await r.selectWord('harbor')
  await r.waitFor(`document.querySelector('.sel-menu')`, 12000)
  const menuLabels = await r.evaluate(
    `Array.from(document.querySelectorAll('.sel-menu__item')).map((b) => (b.textContent || '').trim())`
  )
  const menuAdd = await r.clickMenuItem('加入复习')
  await r.waitFor(`document.querySelector('.reader__quickadd')`, 10000)
  const badgeMenu = await r.readQuickAddBadge()
  const previewMenu = await r.evaluate(`Boolean(document.querySelector('.modal.review-preview'))`)
  await sleep(250)
  const cardMenu = await r.catalogTotal('harbor')
  await r.screenshot('02-item2-silent-add-menu')
  record(
    section,
    '菜单入口：点「加入复习」直接落库（无预览窗），角标 +1，卡片 surface 正确',
    menuAdd === true &&
      menuLabels.some((label) => label.includes('加入复习')) &&
      badgeMenu?.kind === 'ok' &&
      badgeMenu?.text === '+1' &&
      previewMenu === false &&
      mainBookCards(cardMenu, 'harbor').length === 1 &&
      mainBookCards(cardMenu, 'harbor').every((card) =>
        ['dict', 'ai', 'user'].includes(String(card.glossSource))
      ),
    { menuLabels, badgeMenu, previewMenu, cardMenu }
  )

  // 角标生命周期：约 600ms 时还在、约 1.8s 时已消失（口径 1.2s）
  await sleep(450)
  const badgeMid = await r.readQuickAddBadge()
  await sleep(1100)
  const badgeGone = await r.readQuickAddBadge()
  record(
    section,
    '页脚角标约 1.2s 自动消失（不弹 toast、不推动底栏）',
    badgeMid !== null && badgeGone === null,
    { badgeMid, badgeGone }
  )

  // 重复收同一个词：角标「已收过」，不重复建卡
  await r.gotoWord('harbor')
  await r.selectWord('harbor')
  await r.waitFor(`document.querySelector('.sel-menu')`, 12000)
  await r.clickMenuItem('加入复习')
  await r.waitFor(`document.querySelector('.reader__quickadd')`, 10000)
  const badgeRepeat = await r.readQuickAddBadge()
  await sleep(250)
  const cardRepeat = await r.catalogTotal('harbor')
  const harborCountBefore = mainBookCards(cardMenu, 'harbor').length
  const harborCountAfter = mainBookCards(cardRepeat, 'harbor').length
  record(
    section,
    '重复收同一个词：角标「已收过」，不重复建卡',
    badgeRepeat?.kind === 'repeat' &&
      badgeRepeat?.text === '已收过' &&
      harborCountAfter === harborCountBefore,
    { badgeRepeat, harborCountBefore, harborCountAfter, totalBefore: cardMenu.total, totalAfter: cardRepeat.total }
  )

  // ---- 2b. 入口二：查词面板底部「加入复习」→ 静默落库（reduced-motion 下角标仍出现） ----
  await r.ensureReaderNoOverlays()
  await r.send('Emulation.setEmulatedMedia', {
    media: '',
    features: [{ name: 'prefers-reduced-motion', value: 'reduce' }]
  })
  await r.openDictPanel('tide')
  const dictAddClicked = await r.evaluate(`(() => {
    const button = Array.from(document.querySelectorAll('.dict-panel__action'))
      .find((item) => (item.textContent || '').trim() === '加入复习')
    if (!button) return false
    button.click()
    return true
  })()`)
  await r.waitFor(`document.querySelector('.reader__quickadd')`, 10000)
  const badgeDict = await r.readQuickAddBadge()
  const previewDict = await r.evaluate(`Boolean(document.querySelector('.modal.review-preview'))`)
  await sleep(250)
  const cardDict = await r.catalogTotal('tide')
  await r.screenshot('02-item2-silent-add-dict-reduced')
  record(
    section,
    '查词面板入口：面板底部「加入复习」直接落库（无预览窗），reduced-motion 下角标仍出现',
    dictAddClicked === true &&
      badgeDict?.kind === 'ok' &&
      badgeDict?.text === '+1' &&
      previewDict === false &&
      mainBookCards(cardDict, 'tide').length === 1,
    { dictAddClicked, badgeDict, previewDict, cardDict }
  )
  await r.closeDictPanel()
  await r.send('Emulation.setEmulatedMedia', {
    media: '',
    features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }]
  })

  // ---- 2c. 入口三：快捷键 A（菜单已选中词，按 A 直接落库） ----
  await r.ensureReaderNoOverlays()
  await r.gotoWord('pier')
  await r.selectWord('pier')
  await r.waitFor(`document.querySelector('.sel-menu')`, 12000)
  const shortcutPressed = await r.pressWindowKey('a')
  await r.waitFor(`document.querySelector('.reader__quickadd')`, 10000)
  const badgeShortcut = await r.readQuickAddBadge()
  const previewShortcut = await r.evaluate(`Boolean(document.querySelector('.modal.review-preview'))`)
  const dictAfterShortcut = await r.evaluate(`Boolean(document.querySelector('.dict-panel'))`)
  await sleep(250)
  const cardShortcut = await r.catalogTotal('pier')
  await r.screenshot('02-item2-silent-add-shortcut')
  record(
    section,
    '快捷键 A 入口：按一下直接落库（无预览窗/不弹查词），角标 +1',
    shortcutPressed === true &&
      badgeShortcut?.kind === 'ok' &&
      badgeShortcut?.text === '+1' &&
      previewShortcut === false &&
      dictAfterShortcut === false &&
      mainBookCards(cardShortcut, 'pier').length === 1,
    { shortcutPressed, badgeShortcut, previewShortcut, dictAfterShortcut, cardShortcut }
  )

  // ---- 2d. 关闭开关：恢复预览弹窗，Esc 关闭不写库 ----
  await r.ensureReaderNoOverlays()
  await r.toggleInteractionSetting('instantAdd', '关')
  const offInteraction = await r.getInteraction()
  await r.gotoWord('quiet')
  await r.selectWord('quiet')
  await r.waitFor(`document.querySelector('.sel-menu')`, 12000)
  await r.clickMenuItem('加入复习')
  await r.waitFor(`document.querySelector('.modal.review-preview')`, 8000)
  const previewTitle = await r.evaluate(
    `(document.querySelector('.modal.review-preview .modal__header h2')?.textContent ?? '').trim()`
  )
  const beforeEsc = await r.catalogTotal('quiet')
  await r.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`)
  await r.waitFor(`!document.querySelector('.modal.review-preview')`, 6000).catch(() => undefined)
  await sleep(250)
  const afterEsc = await r.catalogTotal('quiet')
  const quietBefore = mainBookCards(beforeEsc, 'quiet').length
  const quietAfter = mainBookCards(afterEsc, 'quiet').length
  record(
    section,
    '关闭开关后：菜单「加入复习」恢复预览弹窗，Esc 关闭不写库',
    offInteraction?.instantAdd === false &&
      previewTitle.length > 0 &&
      quietBefore === 0 &&
      quietAfter === 0,
    { instantAdd: offInteraction?.instantAdd, previewTitle, quietBefore, quietAfter, beforeEsc, afterEsc }
  )
  await r.ensureReaderNoOverlays()
}

// ---------------------------------------------------------------- main

async function main() {
  const startedAt = new Date().toISOString()
  prepareOutDir()
  const fixtureSizes = writeFixture()

  // 0) 构建基线：验证对象必须是最终工作树的构建（out 晚于 src 最新 mtime）
  const build = buildInfo()
  const newestSource = build.newestSource?.mtime ?? null
  record(
    'setup',
    '构建产物不早于 src 最新 mtime（验证的是最终构建）',
    Boolean(build.outMain && build.outRenderer && newestSource) &&
      build.outMain >= newestSource &&
      build.outRenderer >= newestSource,
    {
      outMain: build.outMain,
      outRenderer: build.outRenderer,
      newestSource: build.newestSource
    }
  )

  // 1) 纯函数断言先跑：不依赖 Electron，E2E 挂了也能留下 item 7 的一半证据
  if (wants(7)) await runPromptChecks()

  let child = null
  let cdp = null
  let mock = null
  let r = null
  let activePort = CDP_PORT
  let longBook = null

  try {
    if (!ATTACH) {
      // 端口必须由自己掌控：队友的 CDP 探针可能正占用 944x 端口，
      // 连错应用会得到「看起来全过」的假证据（同时污染别人的 profile）。
      if (CDP_PORT) await assertPortFree(CDP_PORT)
      else activePort = await findFreePort()
      child = launchElectron(activePort)
    } else {
      console.log(`[opt] attach 模式：连接 127.0.0.1:${CDP_PORT}（会在当前 profile 上建测试卡）`)
    }

    mock = await startMockAi()
    cdp = await connectCdp(activePort, ATTACH ? 15000 : 120000)
    await cdp.send('Emulation.setEmulatedMedia', {
      media: '',
      features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }]
    })
    r = createReaderHelpers(cdp)

    // 连上之后核对 userData 目录：attach 到别人的 Electron / 端口串台时必须立刻失败
    const dataDir = await cdp.evaluate('window.api.app.getDataDir()')
    if (!ATTACH && String(dataDir).replace(/\\/g, '/').toLowerCase() !== PROFILE.replace(/\\/g, '/').toLowerCase()) {
      throw new Error(
        `连到了非本脚本的 Electron：userData=${dataDir}，期望 ${PROFILE}。` +
          '很可能是 CDP 端口被占用；换端口或去掉 OPT_CDP_PORT 让脚本自动挑。'
      )
    }
    if (ATTACH) console.log(`[opt] attach userData=${dataDir}`)
    record('setup', 'CDP 连接到本脚本启动的 Electron（userData 校验）', true, {
      dataDir,
      port: activePort,
      attach: ATTACH
    })

    // 干净启动（脚本每次 rm profile）：设置默认值必须还是产品默认
    const defaults = await r.readSettingsDefaults()
    record(
      'setup',
      '干净启动设置默认值：altHoverGloss/encounterHint=true，instantAdd=false，pinPanels=false',
      defaults.interaction?.altHoverGloss === true &&
        defaults.interaction?.encounterHint === true &&
        defaults.interaction?.instantAdd === false &&
        defaults.appearance?.pinPanels === false,
      {
        altHoverGloss: defaults.interaction?.altHoverGloss,
        encounterHint: defaults.interaction?.encounterHint,
        instantAdd: defaults.interaction?.instantAdd,
        pinPanels: defaults.appearance?.pinPanels,
        sentenceModifier: defaults.interaction?.sentenceModifier,
        quickAdd: defaults.shortcuts?.reviewQuickAdd
      }
    )

    // 2) 等书库就绪 → 导入两本测试书（主书 + 大章节书）→ 开主书
    await cdp.waitFor(`document.querySelector('.library') || document.querySelector('.reader')`, 120000)
    await sleep(800)

    const importFixture = async (fixturePath, importName, title) => {
      const imported = await cdp.evaluate(`(async () => {
        const base64 = ${JSON.stringify(readFileSync(fixturePath).toString('base64'))}
        const binary = atob(base64)
        const bytes = new Uint8Array(binary.length)
        for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
        try {
          return await window.api.books.import(${JSON.stringify(importName)}, bytes)
        } catch (error) {
          return { error: String(error) }
        }
      })()`)
      if (!imported?.bookId) throw new Error(`导入 ${importName} 失败：${JSON.stringify(imported)}`)
      // 导入时 title 取文件名；用 saveMeta 写回 OPF 里的书名（item 4 的「出处」断言依赖它）
      await cdp.evaluate(
        `window.api.books.saveMeta(${JSON.stringify(imported.bookId)}, { title: ${JSON.stringify(title)}, author: 'Glide Testbench' }, null)`
      )
      return { id: imported.bookId, title, duplicate: imported.duplicate ?? null }
    }

    const book = await importFixture(FIXTURE, 'opt-fixture.epub', FIXTURE_TITLE)
    longBook = await importFixture(LONG_FIXTURE, 'opt-long-fixture.epub', 'Opt Long Fixture')
    record(
      'setup',
      '导入测试书 opt-fixture.epub（含 item 1/3/4/5/7 所需词）+ 大章节书（item 3 long task）',
      Boolean(book.id) && Boolean(longBook.id),
      {
        bookId: book.id,
        longBookId: longBook.id,
        duplicate: book.duplicate,
        longDuplicate: longBook.duplicate
      }
    )
    await cdp.send('Page.reload')
    await sleep(2500)
    await cdp.waitFor(`document.querySelector('.library')`, 30000)
    r.bindStyleBookId(book.id)
    await r.openBook(book.id)
    await r.waitReaderReady()
    const openState = await r.readerState()
    await cdp.screenshot('00-reader-open')
    record(
      'setup',
      '书库 → 打开测试书 → 阅读器正文就绪',
      openState.hasDoc === true && (openState.text || '').trim().length > 100,
      { page: openState.page, pages: openState.pages, textLen: (openState.text || '').length }
    )

    // 3) 稳定项：item 4 / 5 / 7 + helper 自检
    // 每项单独兜底：某一项断言抛错不能吞掉后面几项的证据（T6 需要看到全量 PASS/FAIL）。
    const runCheck = async (item, label, fn) => {
      try {
        await fn()
      } catch (error) {
        fail(item, label, error)
      }
    }
    if (wants(4)) await runCheck(4, 'item 4 断言执行', () => checkItem4({ r, book, cdp, mock }))
    if (wants(5)) await runCheck(5, 'item 5 断言执行', () => checkItem5({ r, book }))
    if (wants(7)) await runCheck(7, 'item 7 断言执行', () => checkItem7E2E({ r, book, mock }))
    if (wants('helpers')) await runCheck('helpers', 'helper 自检执行', () => checkHelpers({ r, book, mock }))

    // 4) 全量档才跑的三项：item 3（会换到长章书再回来）→ item 8 → item 2 → item 1 最后
    //    （item 1 的 T5-O1 断言会把阅读器退回书库，放在最后避免影响其它项）
    if (wants(3)) await runCheck(3, 'item 3 断言执行', () => checkItem3({ r, book, longBook }))
    if (wants(8)) await runCheck(8, 'item 8 断言执行', () => checkItem8({ r, book }))
    if (wants(2)) await runCheck(2, 'item 2 断言执行', () => checkItem2({ r, book }))
    if (wants(1)) await runCheck(1, 'item 1 断言执行', () => checkItem1({ r, book }))

    // 页面异常（忽略 ResizeObserver 这类已知的无害噪音）
    const meaningfulExceptions = pageExceptions.filter(
      (entry) => !/ResizeObserver|ResizeObserver loop/i.test(entry)
    )
    record(
      'setup',
      '运行期无未捕获的页面异常',
      meaningfulExceptions.length === 0,
      meaningfulExceptions.slice(0, 8)
    )
  } catch (error) {
    fail('setup', '冒烟运行中断', error)
  } finally {
    try {
      cdp?.close()
    } catch {
      /* ignore */
    }
    if (!ATTACH) killElectron(child)
    try {
      await mock?.close()
    } catch {
      /* ignore */
    }
  }

  const passed = results.filter((step) => step.ok && !step.skipped).length
  const failed = results.filter((step) => !step.ok && !step.skipped).length
  const skipped = results.filter((step) => step.skipped).length
  const byItem = {}
  for (const step of results) {
    const key = String(step.item)
    byItem[key] ??= { passed: 0, failed: 0, skipped: 0 }
    if (step.skipped) byItem[key].skipped += 1
    else if (step.ok) byItem[key].passed += 1
    else byItem[key].failed += 1
  }
  const reportFile = join(OUT, suffixed('opt-result', 'json'))
  const report = {
    startedAt,
    finishedAt: new Date().toISOString(),
    mode: ATTACH ? `attach:${activePort}` : `spawn:${activePort}`,
    tag: TAG || null,
    includeWip: INCLUDE_WIP,
    only: [...ONLY],
    node: process.version,
    electron: existsSync(ELECTRON) ? readFileSync(join(ROOT, 'node_modules', 'electron', 'package.json'), 'utf8').match(/"version":\s*"([^"]+)"/)?.[1] ?? null : null,
    build,
    fixture: {
      path: FIXTURE,
      bytes: fixtureSizes.mainBytes,
      longPath: LONG_FIXTURE,
      longBytes: fixtureSizes.longBytes
    },
    summary: {
      total: results.length,
      passed,
      failed,
      skipped,
      passRate: passed + failed === 0 ? null : Number(((passed / (passed + failed)) * 100).toFixed(1)),
      byItem
    },
    steps: results,
    aiRequests: mock
      ? mock.state.requests.map((request) => ({
          stream: request.stream,
          model: request.model,
          thinking: request.thinking,
          reasoning_effort: request.reasoning_effort,
          roles: request.messages.map((message) => message.role),
          head: request.messages.map((message) => String(message.content).slice(0, 120))
        }))
      : [],
    pageExceptions
  }
  writeFileSync(reportFile, JSON.stringify(report, null, 2))
  console.log(
    `\n==== opt-features-smoke：${passed}/${passed + failed} PASS（${skipped} skipped）====`
  )
  console.log(`结果 JSON：${reportFile}`)
  const failedSteps = results.filter((step) => !step.ok && !step.skipped)
  if (failedSteps.length) {
    console.log('\n失败项：')
    for (const step of failedSteps) console.log(` - [${step.item}] ${step.name}`)
    process.exitCode = 1
  }
}

await main()
