import type { OnlineDictEntry, OnlineDictResult, OnlineDictSense } from '@core/types'

/**
 * 在线查词（本地牛津查不到时的兜底）。
 *
 * 数据源选 Free Dictionary API（dictionaryapi.dev）：无需 Key、无需注册，
 * 数据来自 Wiktionary，CC BY-SA 3.0——可以闭源商用，但**必须署名**，
 * 所以结果里带 source/sourceUrl，界面上要显示出来。
 *
 * 为什么不选有道/必应：那些接口没有公开文档，随时会变，闭源商用还有条款风险。
 *
 * 请求在主进程发（渲染进程受跨域限制）；只提交被查的那一个词，
 * 不带句子、不带书名，这一点会写在设置项的说明里。
 */

const SOURCE = 'Free Dictionary API · Wiktionary'
const SOURCE_URL = 'https://dictionaryapi.dev/'
const ENDPOINT = 'https://api.dictionaryapi.dev/api/v2/entries/en/'

/** 只查英文单词：中文要分词 + 中文词典源，这一版不做 */
const WORD_SHAPE = /^[A-Za-z][A-Za-z'’-]*$/

const CACHE_LIMIT = 50
const cache = new Map<string, OnlineDictResult>()

interface ApiDefinition {
  definition?: string
  example?: string
}
interface ApiMeaning {
  partOfSpeech?: string
  definitions?: ApiDefinition[]
}
interface ApiPhonetic {
  text?: string
  audio?: string
}
interface ApiEntry {
  word?: string
  phonetic?: string
  phonetics?: ApiPhonetic[]
  meanings?: ApiMeaning[]
}

function emptyResult(word: string, error: string | null): OnlineDictResult {
  return { word, entries: [], source: SOURCE, sourceUrl: SOURCE_URL, error }
}

function normalize(word: string, payload: ApiEntry[]): OnlineDictResult {
  const entries: OnlineDictEntry[] = []

  for (const item of payload.slice(0, 2)) {
    const senses: OnlineDictSense[] = []
    for (const meaning of (item.meanings ?? []).slice(0, 5)) {
      const definitions = (meaning.definitions ?? [])
        .filter((definition) => definition.definition?.trim())
        .slice(0, 4)
        .map((definition) => ({
          definition: definition.definition!.trim(),
          example: definition.example?.trim()
        }))
      if (!definitions.length) continue
      senses.push({ partOfSpeech: meaning.partOfSpeech?.trim() || '—', definitions })
    }
    if (!senses.length) continue

    const phonetics = item.phonetics ?? []
    entries.push({
      word: item.word?.trim() || word,
      phonetic: item.phonetic?.trim() || phonetics.find((p) => p.text)?.text?.trim() || null,
      audio: phonetics.find((p) => p.audio)?.audio?.trim() || null,
      senses
    })
  }

  if (!entries.length) return emptyResult(word, '在线词典也没有收录这个词')
  return { word, entries, source: SOURCE, sourceUrl: SOURCE_URL, error: null }
}

export async function lookupOnline(word: string): Promise<OnlineDictResult> {
  const cleaned = word.trim()
  if (!cleaned) return emptyResult(word, '没有要查的词')
  if (!WORD_SHAPE.test(cleaned)) {
    return emptyResult(cleaned, '在线查词目前只支持英文单词')
  }

  const key = cleaned.toLowerCase()
  const hit = cache.get(key)
  if (hit) return hit

  let result: OnlineDictResult
  try {
    const response = await fetch(`${ENDPOINT}${encodeURIComponent(key)}`, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(8000)
    })

    if (response.status === 404) {
      result = emptyResult(cleaned, '在线词典没有收录这个词')
    } else if (!response.ok) {
      result = emptyResult(cleaned, `在线词典服务暂时不可用（HTTP ${response.status}）`)
    } else {
      const payload = (await response.json()) as ApiEntry[] | { title?: string }
      result = Array.isArray(payload)
        ? normalize(cleaned, payload)
        : emptyResult(cleaned, '在线词典返回了看不懂的数据')
    }
  } catch (error) {
    const aborted = error instanceof Error && error.name === 'TimeoutError'
    result = emptyResult(cleaned, aborted ? '在线查词超时，请检查网络' : '连不上在线词典，请检查网络')
  }

  // 失败的不缓存：断了网之后再连上，应该能立刻查出来
  if (!result.error) {
    if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value as string)
    cache.set(key, result)
  }
  return result
}
