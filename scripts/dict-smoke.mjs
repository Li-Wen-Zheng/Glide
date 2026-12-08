// 本地词库冒烟：验证 resources/dict/dict_v*.db 能被主进程打开、查得到、变形能还原。
//
// 用法：
//   npm.cmd run build
//   .\node_modules\electron\dist\electron.exe . --remote-debugging-port=9360 --user-data-dir=.tmp\dict\profile
//   $env:CDP_PORT='9360'; npm.cmd run smoke:dict
//
// 只打数据链路（真 IPC + 真库），不模拟划词——界面部分由 typecheck/build 兜。
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const CDP_PORT = Number(process.env.CDP_PORT ?? 9360)
const OUT = join(ROOT, '.tmp', 'dict')

mkdirSync(OUT, { recursive: true })

const steps = []
const record = (name, ok, detail) => {
  steps.push({ name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail === undefined ? '' : ' :: ' + JSON.stringify(detail).slice(0, 300)}`)
}

const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json()
const page = targets.find((t) => t.type === 'page')
if (!page) throw new Error('没有可调试页面，确认应用已带 --remote-debugging-port 启动')

const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((r) => ws.addEventListener('open', r, { once: true }))

let seq = 0
const pending = new Map()
ws.addEventListener('message', (e) => {
  const m = JSON.parse(e.data)
  if (m.id && pending.has(m.id)) {
    const { resolve, reject } = pending.get(m.id)
    pending.delete(m.id)
    m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result)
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

try {
  await send('Runtime.enable')

  const stats = await evaluate('window.api.dict.stats()')
  record('词库可用', stats?.available === true, stats)
  record('词库版本 v0.3.0', stats?.version === 'v0.3.0', stats?.version)
  record('词条数 ≥ 4.9 万', (stats?.entries ?? 0) >= 49000, stats?.entries)

  // 直接命中
  const direct = await evaluate(`window.api.dict.lookup('mitigate')`)
  record('直接命中 lemma', direct?.found === true && direct?.entry?.lemma === 'mitigate', {
    lemma: direct?.entry?.lemma,
    cn: direct?.entry?.senses?.[0]?.cn
  })
  record('英/美音标都在', Boolean(direct?.entry?.phoneticUk) && Boolean(direct?.entry?.phoneticUs), {
    uk: direct?.entry?.phoneticUk,
    us: direct?.entry?.phoneticUs
  })
  record('义项带 pos/cn/order，中文非空', (direct?.entry?.senses ?? []).every((s) => s.pos && s.cn && s.order), direct?.entry?.senses?.[0])

  // 变形还原（词形表）。mitigated 在 9 万词表里是独立词头（形容词），不再走变形，改用 Studies。
  const inflected = await evaluate(`window.api.dict.lookup('Studies')`)
  record('大写 + 变形能回到原形', inflected?.found === true && inflected?.entry?.lemma === 'study', {
    query: inflected?.query,
    lemma: inflected?.entry?.lemma
  })
  const aux = await evaluate(`window.api.dict.lookup('is')`)
  record('is → be（异常变形表）', aux?.entry?.lemma === 'be', aux?.entry?.lemma)
  const plural = await evaluate(`window.api.dict.lookup('studies')`)
  record('studies → study', plural?.entry?.lemma === 'study', plural?.entry?.lemma)
  // 比较级/最高级这类词形表覆盖得到；规则回退（ruleCandidates）只作兜底，
  // 实测 OEWN 的 *.exc 已收录绝大多数双写辅音变形，没有稳定的公开用例可断言。
  const comparative = await evaluate(`window.api.dict.lookup('happier')`)
  record('比较级 happier → happy', comparative?.found === true && comparative?.entry?.lemma === 'happy', {
    lemma: comparative?.entry?.lemma
  })

  // 手写虚词
  const art = await evaluate(`window.api.dict.lookup('the')`)
  record('虚词走 manual 来源', art?.entry?.source === 'manual' && art?.entry?.senses?.[0]?.cn, {
    source: art?.entry?.source,
    cn: art?.entry?.senses?.[0]?.cn
  })

  // 查不到
  const miss = await evaluate(`window.api.dict.lookup('zzzzqqq')`)
  record('未收录返回 found:false 且有提示', miss?.found === false && typeof miss?.message === 'string', miss)
  const empty = await evaluate(`window.api.dict.lookup('   ')`)
  record('空输入不崩', empty?.found === false, empty?.message)

  // 标点 / 大小写清理
  const punct = await evaluate(`window.api.dict.lookup('「Mitigate,」')`)
  record('标点被清掉后仍能命中', punct?.found === true && punct?.entry?.lemma === 'mitigate', {
    query: punct?.query,
    lemma: punct?.entry?.lemma
  })

  // 只读：写操作必须失败（词库是随包静态文件）
  const readonlyOk = await evaluate(`(async () => {
    try { await window.api.dict.lookup('test') } catch { return 'lookup threw' }
    return 'ok'
  })()`)
  record('查询不抛异常', readonlyOk === 'ok', readonlyOk)

  writeFileSync(join(OUT, 'result.json'), JSON.stringify({ steps, failed: steps.filter((s) => !s.ok).length }, null, 2))
} catch (error) {
  record('执行异常', false, String(error))
} finally {
  const failed = steps.filter((s) => !s.ok)
  console.log(`\n==== ${steps.length - failed.length}/${steps.length} passed ====`)
  ws.close()
  process.exit(failed.length ? 1 : 0)
}
