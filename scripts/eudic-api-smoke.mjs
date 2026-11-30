// 欧路官方 OpenAPI 冒烟。
//
// 默认只读：只验授权码、列生词本、翻一页词（不写任何东西）。
// 加 --write 才会走完整链路：建临时分组 → 加词 → 写三行笔记 → 查回来 → 删词 → 删分组。
//
// 用法（PowerShell）：
//   $env:EUDIC_TOKEN = 'NIS xxxxx'; node scripts/eudic-api-smoke.mjs
//   $env:EUDIC_TOKEN = 'NIS xxxxx'; node scripts/eudic-api-smoke.mjs --write
//
// 注意：--write 会真的改动你的欧路账号（全部用唯一名字，跑完会删掉）。
import { randomUUID } from 'node:crypto'

const BASE = 'https://api.frdic.com/api/open/v1'
const LANGUAGE = 'en'
const WRITE = process.argv.includes('--write')

const raw = (process.env.EUDIC_TOKEN ?? '').trim()
if (!raw) {
  console.error('缺少 EUDIC_TOKEN。到 https://my.eudic.net/OpenAPI/Authorization 复制授权码。')
  process.exit(2)
}
const token = /^NIS\b/i.test(raw) ? `NIS ${raw.replace(/^NIS\s*/i, '').trim()}` : `NIS ${raw}`

const headers = {
  Authorization: token,
  'User-Agent': 'Mozilla/5.0',
  'Content-Type': 'application/json'
}

const steps = []
const record = (name, ok, detail) => {
  steps.push({ name, ok })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' :: ' + JSON.stringify(detail) : ''}`)
}

async function call(method, path, body) {
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(15_000)
  })
  const text = await response.text().catch(() => '')
  let json = null
  try {
    json = text ? JSON.parse(text) : null
  } catch {
    json = text
  }
  return { status: response.status, body: json, text }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// ---------------------------------------------------------------- 只读

const categories = await call('GET', `/studylist/category?language=${LANGUAGE}`)
record('列出生词本', categories.status === 200, {
  status: categories.status,
  count: Array.isArray(categories.body?.data) ? categories.body.data.length : 0
})

const firstPage = await call(
  'GET',
  `/studylist/words?language=${LANGUAGE}&category_id=0&page=0&page_size=1`
)
record('读取默认生词本第一页', firstPage.status === 200, { status: firstPage.status })

// ---------------------------------------------------------------- 写链路

let tempCategoryId = null
let word = null

if (WRITE) {
  const stamp = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)
  const name = `AYreader 冒烟 ${stamp}`
  // 用 uuid 尾巴保证单词唯一，删起来也不会误伤
  word = `smoke${randomUUID().replace(/-/g, '').slice(0, 10)}`

  const created = await call('POST', '/studylist/category', { language: LANGUAGE, name })
  tempCategoryId = created.body?.data?.id ?? null
  record('建临时分组', created.status === 201 && Boolean(tempCategoryId), {
    status: created.status,
    id: tempCategoryId
  })

  if (tempCategoryId) {
    await sleep(300)
    const added = await call('POST', '/studylist/word', {
      language: LANGUAGE,
      word,
      star: 1,
      context_line: 'This is a smoke test sentence.',
      category_ids: [tempCategoryId]
    })
    record('加词（带语境）', added.status === 201, { status: added.status, word })

    await sleep(300)
    const gotWord = await call('GET', `/studylist/word?language=${LANGUAGE}&word=${word}`)
    record('查回这个词', gotWord.status === 200, {
      status: gotWord.status,
      word: gotWord.body?.word ?? null
    })

    await sleep(300)
    const note = '冒烟示意<br>This is a <b>smoke</b> test sentence.<br>这是一句冒烟测试。'
    const wroteNote = await call('POST', '/studylist/note', { language: LANGUAGE, word, note })
    record('写笔记', wroteNote.status === 201, { status: wroteNote.status })

    await sleep(300)
    const readNote = await call('GET', `/studylist/note?language=${LANGUAGE}&word=${word}`)
    record('读回笔记', readNote.status === 200, {
      status: readNote.status,
      hasNote: Boolean(readNote.body?.data?.note)
    })

    // 官方删除是两阶段：第一次移出分组，第二次从「全部生词」删除
    await sleep(300)
    const del1 = await call('DELETE', '/studylist/words', {
      language: LANGUAGE,
      category_id: tempCategoryId,
      words: [word]
    })
    await sleep(300)
    const del2 = await call('DELETE', '/studylist/words', {
      language: LANGUAGE,
      category_id: tempCategoryId,
      words: [word]
    })
    record('删词（两阶段）', del1.status === 204 && del2.status === 204, {
      first: del1.status,
      second: del2.status
    })

    await sleep(300)
    const delCat = await call('DELETE', '/studylist/category', {
      id: tempCategoryId,
      language: LANGUAGE,
      name
    })
    record('删临时分组', delCat.status === 204, { status: delCat.status })
  }
}

const failed = steps.filter((step) => !step.ok)
console.log(`\n${steps.length - failed.length}/${steps.length} 通过`)
process.exit(failed.length ? 1 : 0)
