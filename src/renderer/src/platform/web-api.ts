import type {
  AiConfig,
  AiConfigInput,
  AiExplainStart,
  AiStreamEvent,
  AiTestResult,
  AppApi,
  Book,
  BookMeta,
  BookPageMap,
  CoverBytes,
  DictInfo,
  DictLookupResult,
  OnlineDictEntry,
  OnlineDictResult,
  OnlineDictSense,
  ReadingProgress,
  ReaderStyle,
  ReviewGradeResult,
  ReviewRating,
  ReviewStats,
  VocabAddResult,
  VocabWord
} from '@core/types'
import { DEFAULT_INTERACTION, DEFAULT_READER_STYLE } from '@core/types'
import { buildMessagesFor } from '@core/ai/prompt'
import { streamChat } from '@core/ai/stream'
import {
  deleteBookFiles,
  readBookBytes,
  readCover,
  saveBookBytes,
  saveCover,
  saveTextExport
} from './book-files'

/**
 * 浏览器版 AppApi。
 *
 * 存在的理由：把界面从 Electron 里解放出来，先在 Windows 的 Chrome 里
 * 用手机尺寸看清楚它长什么样，改 UI 不用等 Mac、也不用每次重启桌面应用。
 *
 * 它同样是 iOS 移植的参考实现：Capacitor 版要把下面这些实现换成原生插件
 * （SQLite / Filesystem / CapacitorHttp），但**业务形状一模一样**——
 * 这正是当年把能力收敛成 AppApi 一个接口的回报。
 *
 * 数据落在哪：
 *   - 书的字节、封面 → Capacitor Filesystem（iOS 上是沙盒里的真实文件，
 *     浏览器预览里插件自己退化成 IndexedDB；见 ./book-files.ts）
 *   - 书单、进度、排版、生词、复习记录 → localStorage
 *   - AI 回答 → 真接口流式，缓存只在内存里
 *   - 词典 → 只有在线词典（dictionaryapi.dev），本地 336MB 的 MDX 不参与
 */

// ---------------------------------------------------------------- 小工具

const LS = {
  books: 'ayreader.web.books',
  progress: 'ayreader.web.progress',
  style: 'ayreader.web.style',
  interaction: 'ayreader.web.interaction',
  onlineDict: 'ayreader.web.online-dict',
  pageMaps: 'ayreader.web.page-maps',
  vocab: 'ayreader.web.vocab',
  logs: 'ayreader.web.review-logs',
  ai: 'ayreader.web.ai',
  seeded: 'ayreader.web.seeded',
  coverMime: 'ayreader.web.cover-mime'
} as const

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : fallback
  } catch {
    return fallback
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch (error) {
    // 配额写满时不该让界面崩掉：预览模式下最多丢一次设置
    console.warn('本地存储写入失败', key, error)
  }
}

/** Uint8Array → 独立 ArrayBuffer。直接塞 Uint8Array 进 Blob 在 TS 严格模式下不认 */
function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return copy.buffer
}

function newId(prefix: string): string {
  const random =
    typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
  return `${prefix}-${random}`
}

async function hashBytes(bytes: Uint8Array): Promise<string> {
  try {
    const digest = await crypto.subtle.digest('SHA-1', toArrayBuffer(bytes))
    return Array.from(new Uint8Array(digest))
      .map((byte) => byte.toString(16).padStart(2, '0'))
      .join('')
  } catch {
    // 非安全上下文（比如用局域网 IP 打开）没有 subtle，退回一个够用的散列
    let hash = 0x811c9dc5
    for (let i = 0; i < bytes.length; i += 1) {
      hash ^= bytes[i]
      hash = Math.imul(hash, 0x01000193) >>> 0
    }
    return `fnv-${hash.toString(16)}-${bytes.length}`
  }
}

function extOf(name: string): string {
  const match = /\.([a-z0-9]+)$/i.exec(name)
  return match ? match[1].toLowerCase() : 'epub'
}

function titleOf(name: string): string {
  return name.replace(/\.[^.]+$/, '').trim() || '未命名'
}

// ---------------------------------------------------------------- 书的字节

function coverMimeMap(): Record<string, string> {
  return readJson<Record<string, string>>(LS.coverMime, {})
}

/** 封面只有几万字节，但 mime 得跟着走：存在 localStorage 里，文件名从它推出来 */
function rememberCoverMime(bookId: string, mime: string): void {
  const map = coverMimeMap()
  map[bookId] = mime
  writeJson(LS.coverMime, map)
}

function forgetCoverMime(bookId: string): void {
  const map = coverMimeMap()
  delete map[bookId]
  writeJson(LS.coverMime, map)
}

// ---------------------------------------------------------------- 书库

function allBooks(): Book[] {
  return readJson<Book[]>(LS.books, [])
}

function saveBooks(list: Book[]): void {
  writeJson(LS.books, list)
}

function progressMap(): Record<string, ReadingProgress> {
  return readJson<Record<string, ReadingProgress>>(LS.progress, {})
}

/** 书单永远带上进度：主进程版的 list() 是 SQL join，这里手动算一遍 */
function booksWithProgress(): Book[] {
  const progress = progressMap()
  return allBooks()
    .map((book) => ({ ...book, percent: progress[book.id]?.fraction ?? 0 }))
    .sort((a, b) => b.addedAt - a.addedAt)
}

async function importBook(
  name: string,
  bytes: Uint8Array
): Promise<{ bookId: string; duplicate: boolean; title: string }> {
  const hash = await hashBytes(bytes)
  const existing = allBooks().find((book) => book.fileHash === hash)
  if (existing) return { bookId: existing.id, duplicate: true, title: existing.title }

  const id = newId('book')
  const title = titleOf(name)
  const book: Book = {
    id,
    title,
    author: null,
    language: null,
    format: extOf(name),
    fileHash: hash,
    fileSize: bytes.length,
    addedAt: Date.now(),
    lastOpenedAt: null,
    percent: 0,
    hasCover: false
  }
  saveBooks([book, ...allBooks()])
  await saveBookBytes(id, book.format, bytes)
  return { bookId: id, duplicate: false, title }
}

async function saveMeta(id: string, meta: BookMeta, cover: CoverBytes | null): Promise<void> {
  const list = allBooks()
  const index = list.findIndex((book) => book.id === id)
  if (index < 0) return
  const next: Book = {
    ...list[index],
    title: meta.title?.trim() || list[index].title,
    author: meta.author?.trim() || null,
    language: meta.language?.trim() || null,
    hasCover: Boolean(cover) || list[index].hasCover
  }
  list[index] = next
  saveBooks(list)
  if (cover) {
    await saveCover(id, cover.mime, cover.bytes)
    rememberCoverMime(id, cover.mime)
  }
}

async function removeBook(id: string): Promise<void> {
  const book = allBooks().find((item) => item.id === id)
  saveBooks(allBooks().filter((item) => item.id !== id))
  const progress = progressMap()
  delete progress[id]
  writeJson(LS.progress, progress)
  if (book) await deleteBookFiles(id, book.format, book.hasCover)
  forgetCoverMime(id)
}

// ---------------------------------------------------------------- 设置

interface StyleState {
  global: ReaderStyle
  books: Record<string, ReaderStyle>
}

function styleState(): StyleState {
  const state = readJson<StyleState>(LS.style, { global: DEFAULT_READER_STYLE, books: {} })
  return { global: { ...DEFAULT_READER_STYLE, ...state.global }, books: state.books ?? {} }
}

// ---------------------------------------------------------------- AI（假数据）

const AI_KEY_STORAGE = 'ayreader.web.ai-key'

const aiState = {
  listeners: new Set<(requestId: string, event: AiStreamEvent) => void>(),
  /** 正在跑的请求，用来支持"停止" */
  active: new Map<string, AbortController>(),
  /** 同一个提示词只答一次；和桌面版一样按 模型+模板+全文 做键 */
  cache: new Map<string, string>(),
  seq: 0
}

/**
 * API Key 存在 localStorage。
 *
 * 权衡：桌面版用 Electron 的 safeStorage（系统级加密），浏览器/WebView 里没有等价物。
 * 这是本地自用 App、Key 不离开本机，所以先明存；真要更安全就得上 iOS Keychain 插件。
 */
function readApiKey(): string {
  try {
    return localStorage.getItem(AI_KEY_STORAGE) ?? ''
  } catch {
    return ''
  }
}

function writeApiKey(key: string): void {
  try {
    if (key) localStorage.setItem(AI_KEY_STORAGE, key)
    else localStorage.removeItem(AI_KEY_STORAGE)
  } catch {
    // 配额满或隐私模式：这次会话内仍然能用，只是不持久
  }
}

function readAiConfig(): AiConfig {
  const saved = readJson<Omit<AiConfig, 'hasKey'>>(LS.ai, {
    baseUrl: 'https://api.deepseek.com',
    model: 'deepseek-flash',
    thinking: false
  })
  return { ...saved, hasKey: Boolean(readApiKey()) }
}

function emit(id: string, event: AiStreamEvent): void {
  for (const listener of aiState.listeners) listener(id, event)
}

/** 缓存键用的短散列（FNV-1a）。不需要抗碰撞，只要同一段话稳定得到同一个值 */
function hashKey(text: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16)
}

const AI_TIMEOUT_MS = 180_000

// ---------------------------------------------------------------- 生词与复习

function allWords(): VocabWord[] {
  return readJson<VocabWord[]>(LS.vocab, [])
}

function saveWords(list: VocabWord[]): void {
  writeJson(LS.vocab, list)
}

interface ReviewLog {
  wordId: string
  rating: number
  reviewedAt: number
}

function startOfDay(offsetDays = 0): number {
  const date = new Date()
  date.setHours(0, 0, 0, 0)
  return date.getTime() + offsetDays * 86_400_000
}

/** 简化版排期：够让复习页动起来，不追求和 FSRS 数值一致 */
const RATING_DELAY_MS: Record<ReviewRating, number> = {
  1: 10 * 60_000,
  2: 86_400_000,
  3: 3 * 86_400_000,
  4: 7 * 86_400_000
}

// ---------------------------------------------------------------- 在线词典

const ONLINE_SOURCE = 'Free Dictionary API · Wiktionary'
const ONLINE_SOURCE_URL = 'https://dictionaryapi.dev/'
const ONLINE_ENDPOINT = 'https://api.dictionaryapi.dev/api/v2/entries/en/'
const WORD_SHAPE = /^[A-Za-z][A-Za-z'’-]*$/

const onlineCache = new Map<string, OnlineDictResult>()

interface ApiEntry {
  word?: string
  phonetic?: string
  phonetics?: Array<{ text?: string; audio?: string }>
  meanings?: Array<{
    partOfSpeech?: string
    definitions?: Array<{ definition?: string; example?: string }>
  }>
}

function emptyOnline(word: string, error: string | null): OnlineDictResult {
  return { word, entries: [], source: ONLINE_SOURCE, sourceUrl: ONLINE_SOURCE_URL, error }
}

function normalizeOnline(word: string, payload: ApiEntry[]): OnlineDictResult {
  const entries: OnlineDictEntry[] = []
  for (const item of payload.slice(0, 2)) {
    const senses: OnlineDictSense[] = []
    for (const meaning of (item.meanings ?? []).slice(0, 5)) {
      const definitions = (meaning.definitions ?? [])
        .filter((entry) => entry.definition?.trim())
        .slice(0, 4)
        .map((entry) => ({ definition: entry.definition!.trim(), example: entry.example?.trim() }))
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
  if (!entries.length) return emptyOnline(word, '在线词典也没有收录这个词')
  return { word, entries, source: ONLINE_SOURCE, sourceUrl: ONLINE_SOURCE_URL, error: null }
}

async function lookupOnline(word: string): Promise<OnlineDictResult> {
  const cleaned = word.trim()
  if (!cleaned) return emptyOnline(word, '没有要查的词')
  if (!WORD_SHAPE.test(cleaned)) return emptyOnline(cleaned, '在线查词目前只支持英文单词')

  const key = cleaned.toLowerCase()
  const hit = onlineCache.get(key)
  if (hit) return hit

  let result: OnlineDictResult
  try {
    const response = await fetch(`${ONLINE_ENDPOINT}${encodeURIComponent(key)}`, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(8000)
    })
    if (response.status === 404) result = emptyOnline(cleaned, '在线词典没有收录这个词')
    else if (!response.ok) result = emptyOnline(cleaned, `在线词典服务暂时不可用（HTTP ${response.status}）`)
    else {
      const payload = (await response.json()) as ApiEntry[] | { title?: string }
      result = Array.isArray(payload)
        ? normalizeOnline(cleaned, payload)
        : emptyOnline(cleaned, '在线词典返回了看不懂的数据')
    }
  } catch (error) {
    const aborted = error instanceof Error && error.name === 'TimeoutError'
    result = emptyOnline(cleaned, aborted ? '在线查词超时，请检查网络' : '连不上在线词典，请检查网络')
  }

  if (!result.error) {
    if (onlineCache.size >= 50) onlineCache.delete(onlineCache.keys().next().value as string)
    onlineCache.set(key, result)
  }
  return result
}

// ---------------------------------------------------------------- 开发态示例数据

let seedPromise: Promise<void> | null = null

/**
 * 只在 `npm run dev:web` 时塞一份示例数据。
 *
 * 目的：书库、生词本、复习页一打开就有内容，改 UI 时不用每次先导一本书再收藏几个词。
 * 生产构建和 Capacitor 包里不会执行（import.meta.env.DEV 为 false）。
 * 只塞一次：之后你导入真书、删掉示例书，都不会再冒出来。
 */
function ensureSeeded(): Promise<void> {
  if (!seedPromise) seedPromise = seedDemo()
  return seedPromise
}

/**
 * 是否跑在 Capacitor 的原生壳里。
 * 不 import @capacitor/core：原生构建时 Capacitor 会把运行时注入成 window.Capacitor，
 * 这里读一个字段就够了，省得往网页包里塞一个只在原生用的依赖。
 */
export function isNativeShell(): boolean {
  const capacitor = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } })
    .Capacitor
  return Boolean(capacitor?.isNativePlatform?.())
}

async function seedDemo(): Promise<void> {
  // 开发态、或手机上的自用壳，都值得先有一本书垫底
  if (!import.meta.env.DEV && !isNativeShell()) return
  if (readJson<boolean>(LS.seeded, false)) return
  writeJson(LS.seeded, true)
  if (allBooks().length) return

  try {
    const response = await fetch('./demo/ayreader-sample.epub')
    if (!response.ok) return
    const bytes = new Uint8Array(await response.arrayBuffer())
    // 书名用示例书自己的元数据，免得书库写一个名字、阅读器里又是另一个
    const result = await importBook('The Quiet Harbor.epub', bytes)

    // 种子数据跳过了 foliate 的元数据解析，作者手工补上，书卡才不会显示"未知作者"
    const list = allBooks()
    const index = list.findIndex((book) => book.id === result.bookId)
    if (index >= 0) {
      list[index] = { ...list[index], author: 'Lin Yu', language: 'en' }
      saveBooks(list)
    }

    // 给一点进度，书卡上的"读至 xx%"和底部进度条才有东西可看
    writeJson(LS.progress, {
      [result.bookId]: {
        bookId: result.bookId,
        cfi: null,
        fraction: 0.18,
        updatedAt: Date.now()
      } satisfies ReadingProgress
    })

    const now = Date.now()
    const demoWords: VocabWord[] = [
      {
        id: newId('word'),
        term: 'threshold',
        definition: '门槛；阈限；临界点',
        sentence: 'She paused on the threshold, unwilling to step inside.',
        bookId: result.bookId,
        bookTitle: 'The Quiet Harbor',
        cfi: null,
        note: '这里取的是"门口"的字面义，后半句才把语气带到心理层面。',
        source: 'ai',
        createdAt: now - 86_400_000,
        dueAt: now - 60_000,
        state: 1,
        reps: 1
      },
      {
        id: newId('word'),
        term: 'reluctant',
        definition: '不情愿的；勉强的',
        sentence: 'He was reluctant to admit that the letter had changed him.',
        bookId: result.bookId,
        bookTitle: 'The Quiet Harbor',
        cfi: null,
        note: null,
        source: 'ai',
        createdAt: now - 3 * 86_400_000,
        dueAt: now + 3_600_000,
        state: 1,
        reps: 2
      },
      {
        id: newId('word'),
        term: 'linger',
        definition: '逗留；徘徊；（气味、感觉）久久不散',
        sentence: 'The smell of rain lingered in the hallway.',
        bookId: result.bookId,
        bookTitle: 'The Quiet Harbor',
        cfi: null,
        note: null,
        source: 'manual',
        createdAt: now - 9 * 86_400_000,
        dueAt: now + 3 * 86_400_000,
        state: 2,
        reps: 4
      }
    ]
    saveWords(demoWords)
  } catch (error) {
    console.warn('示例数据没能装进来', error)
  }
}

// ---------------------------------------------------------------- 组装

export interface WebApiOptions {
  /** 'native' 只影响显示给用户的环境信息，存储策略两边一样 */
  shell?: 'web' | 'native'
}

export function createWebApi(options: WebApiOptions = {}): AppApi {
  const shell = options.shell ?? 'web'
  return {
    app: {
      getVersion: async () => (shell === 'native' ? '0.1.0 · iOS' : '0.1.0 · 浏览器预览'),
      getDataDir: async () =>
        shell === 'native'
          ? 'iOS 沙盒：书与封面在 Documents，设置与生词在 localStorage'
          : '浏览器预览：书存在 Filesystem（退化为 IndexedDB），设置存在 localStorage'
    },

    books: {
      list: async () => {
        // 第一次调用时把示例书装进去，界面一打开就有内容
        await ensureSeeded()
        return booksWithProgress()
      },
      import: (name, bytes) => importBook(name, bytes),
      read: async (id) => {
        const book = allBooks().find((item) => item.id === id)
        if (!book) throw new Error('书库里没有这本书')
        const bytes = await readBookBytes(id, book.format)
        if (!bytes) throw new Error('这本书的文件不在了（清过应用数据？请重新导入）')
        return bytes
      },
      getCover: async (id) => {
        const mime = coverMimeMap()[id]
        if (!mime) return null
        const bytes = await readCover(id, mime)
        return bytes ? { bytes, mime } : null
      },
      saveMeta: (id, meta, cover) => saveMeta(id, meta, cover),
      touch: async (id) => {
        const list = allBooks()
        const book = list.find((item) => item.id === id)
        if (book) book.lastOpenedAt = Date.now()
        saveBooks(list)
      },
      remove: (id) => removeBook(id)
    },

    progress: {
      get: async (bookId) => progressMap()[bookId] ?? null,
      save: async (bookId, cfi, fraction) => {
        const map = progressMap()
        map[bookId] = { bookId, cfi, fraction, updatedAt: Date.now() }
        writeJson(LS.progress, map)
      }
    },

    settings: {
      getReaderStyle: async (bookId) => {
        const state = styleState()
        return (bookId ? state.books[bookId] : null) ?? state.global
      },
      saveReaderStyle: async (style, bookId) => {
        const state = styleState()
        state.global = style
        if (bookId) state.books[bookId] = style
        writeJson(LS.style, state)
      },
      getInteraction: async () => ({
        ...DEFAULT_INTERACTION,
        ...readJson<Partial<typeof DEFAULT_INTERACTION>>(LS.interaction, {})
      }),
      saveInteraction: async (settings) => {
        writeJson(LS.interaction, settings)
        return settings
      },
      getOnlineDict: async () => readJson<boolean>(LS.onlineDict, true),
      saveOnlineDict: async (enabled) => {
        writeJson(LS.onlineDict, enabled)
        return enabled
      },
      getPageMap: async (bookId) => readJson<Record<string, BookPageMap>>(LS.pageMaps, {})[bookId] ?? null,
      savePageMap: async (bookId, map) => {
        const all = readJson<Record<string, BookPageMap>>(LS.pageMaps, {})
        all[bookId] = map
        writeJson(LS.pageMaps, all)
      }
    },

    dict: {
      // 浏览器里没有本地 MDX 词典：装不了，也不会假装装好了
      getInfo: async (): Promise<DictInfo> => ({ installed: false, entryBytes: 0, sourcePath: null }),
      install: async (): Promise<DictInfo> => ({ installed: false, entryBytes: 0, sourcePath: null }),
      lookup: async (word): Promise<DictLookupResult> => ({
        word,
        entries: [],
        suggestions: [],
        lemmatized: null
      }),
      lookupOnline: (word) => lookupOnline(word),
      audio: async () => null,
      getStylesheet: async () => '',
      onProgress: () => () => {}
    },

    ai: {
      getConfig: async () => readAiConfig(),
      saveConfig: async (input: AiConfigInput) => {
        writeJson(LS.ai, {
          baseUrl: input.baseUrl.trim() || 'https://api.deepseek.com',
          model: input.model.trim() || 'deepseek-flash',
          thinking: Boolean(input.thinking)
        } satisfies Omit<AiConfig, 'hasKey'>)
        if (input.apiKey !== undefined) writeApiKey(input.apiKey.trim())
        return readAiConfig()
      },
      test: async (): Promise<AiTestResult> => {
        const apiKey = readApiKey()
        if (!apiKey) return { ok: false, message: '还没有配置 API Key' }
        const config = readAiConfig()
        try {
          const response = await fetch(`${config.baseUrl.replace(/\/+$/, '')}/models`, {
            headers: { Authorization: `Bearer ${apiKey}` },
            signal: AbortSignal.timeout(15_000)
          })
          if (!response.ok) {
            const body = await response.text()
            return { ok: false, message: `接口返回 HTTP ${response.status}：${body.slice(0, 200)}` }
          }
          const data = (await response.json()) as { data?: Array<{ id?: string }> }
          const models = (data.data ?? []).map((m) => m.id).filter((id): id is string => !!id)
          if (models.length && !models.includes(config.model)) {
            return {
              ok: true,
              message: `连接正常，但模型列表里没有 ${config.model}（可用：${models.join('、')}）`
            }
          }
          return { ok: true, message: `连接正常（${models.join('、') || '未返回模型列表'}）` }
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          return { ok: false, message: `连接失败：${message}` }
        }
      },
      explain: async (req) => {
        const apiKey = readApiKey()
        if (!apiKey) throw new Error('还没有配置 API Key，请先在「设置」里填写')
        const config = readAiConfig()
        // 提示词模板来自 core/，与桌面版完全同一份，两端回答结构才不会分叉
        const { messages, templateId } = buildMessagesFor(req)

        // 缓存键 = 模型 + 模板版本 + 完整对话内容
        const promptHash = hashKey(
          [config.model, templateId, ...messages.map((message) => message.content)].join('\u0000')
        )
        const cached = aiState.cache.get(promptHash)
        if (cached) {
          return { requestId: '', fromCache: true, cachedText: cached, model: config.model }
        }

        const requestId = `web-${++aiState.seq}`
        const controller = new AbortController()
        const timeout = window.setTimeout(() => controller.abort(), AI_TIMEOUT_MS)
        aiState.active.set(requestId, controller)

        // 立刻返回 requestId：面板要在拿到它之后才订阅事件，流在下一个宏任务才开始
        void (async () => {
          const startedAt = Date.now()
          try {
            const result = await streamChat({
              config: { baseUrl: config.baseUrl, model: config.model, thinking: config.thinking },
              apiKey,
              messages,
              signal: controller.signal,
              onReasoning: (delta) => emit(requestId, { type: 'reasoning', delta }),
              onContent: (delta) => emit(requestId, { type: 'content', delta })
            })
            if (result.content.trim()) {
              if (aiState.cache.size >= 60) {
                aiState.cache.delete(aiState.cache.keys().next().value as string)
              }
              aiState.cache.set(promptHash, result.content)
            }
            emit(requestId, {
              type: 'done',
              latencyMs: Date.now() - startedAt,
              inputTokens: result.inputTokens,
              outputTokens: result.outputTokens
            })
          } catch (error) {
            if (controller.signal.aborted) {
              emit(requestId, { type: 'done', aborted: true, latencyMs: Date.now() - startedAt })
            } else {
              emit(requestId, {
                type: 'error',
                message: error instanceof Error ? error.message : String(error)
              })
            }
          } finally {
            window.clearTimeout(timeout)
            aiState.active.delete(requestId)
          }
        })()

        return { requestId, fromCache: false, model: config.model } satisfies AiExplainStart
      },
      cancel: async (requestId) => {
        aiState.active.get(requestId)?.abort()
      },
      onEvent: (listener) => {
        aiState.listeners.add(listener)
        return () => aiState.listeners.delete(listener)
      }
    },

    vocab: {
      add: async (input): Promise<VocabAddResult> => {
        const term = input.term.trim()
        if (!term) throw new Error('词条不能为空')
        const words = allWords()
        const existing = words.find((word) => word.term.toLowerCase() === term.toLowerCase())
        if (existing) return { id: existing.id, duplicate: true }

        const now = Date.now()
        const word: VocabWord = {
          id: newId('word'),
          term,
          definition: input.definition ?? null,
          sentence: input.sentence ?? null,
          bookId: input.bookId ?? null,
          bookTitle: input.bookTitle ?? null,
          cfi: input.cfi ?? null,
          note: input.note ?? null,
          source: input.source ?? 'ai',
          createdAt: now,
          dueAt: now,
          state: 0,
          reps: 0
        }
        saveWords([word, ...words])
        return { id: word.id, duplicate: false }
      },
      list: async (query) => {
        await ensureSeeded()
        const keyword = query?.trim().toLowerCase()
        const words = allWords().sort((a, b) => b.createdAt - a.createdAt)
        if (!keyword) return words
        return words.filter(
          (word) =>
            word.term.toLowerCase().includes(keyword) ||
            (word.definition ?? '').toLowerCase().includes(keyword)
        )
      },
      update: async (id, patch) => {
        const words = allWords()
        const index = words.findIndex((word) => word.id === id)
        if (index < 0) return
        words[index] = { ...words[index], ...patch }
        saveWords(words)
      },
      remove: async (id) => {
        saveWords(allWords().filter((word) => word.id !== id))
      },
      exportCsv: async () => {
        const words = allWords()
        const escape = (value: string): string => `"${value.replace(/"/g, '""')}"`
        const header = ['词条', '释义', '原句', '书名', '笔记', '加入时间'].join(',')
        const rows = words.map((word) =>
          [
            word.term,
            word.definition ?? '',
            word.sentence ?? '',
            word.bookTitle ?? '',
            word.note ?? '',
            new Date(word.createdAt).toISOString()
          ]
            .map(escape)
            .join(',')
        )
        // BOM 是给 Excel 看的，不加会中文乱码
        const csv = `\ufeff${[header, ...rows].join('\r\n')}`
        const fileName = `生词本-${new Date().toISOString().slice(0, 10)}.csv`

        // 真正落盘的一份：手机上会出现在「文件」App 的 AYreader/exports 里
        const path = await saveTextExport(fileName, csv)

        // 浏览器预览里再加一次下载，否则看不到"导出成功"的实际产物
        if (!isNativeShell()) {
          const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }))
          const link = document.createElement('a')
          link.href = url
          link.download = fileName
          link.click()
          URL.revokeObjectURL(url)
        }

        // 返回的是真实存放位置（相对 Documents），不是给人看的文案：
        // 桌面版这个字段同样是真实路径，两端语义要保持一致
        return { path, count: words.length }
      }
    },

    review: {
      due: async (limit = 50) => {
        await ensureSeeded()
        const now = Date.now()
        return allWords()
          .filter((word) => word.dueAt <= now)
          .sort((a, b) => a.dueAt - b.dueAt)
          .slice(0, limit)
      },
      grade: async (wordId, rating): Promise<ReviewGradeResult> => {
        const words = allWords()
        const index = words.findIndex((word) => word.id === wordId)
        if (index < 0) throw new Error('这个词不在生词本里')
        const word = words[index]
        const now = Date.now()
        const dueAt = now + RATING_DELAY_MS[rating]
        const reps = word.reps + 1
        const state = reps >= 2 ? 2 : 1
        words[index] = { ...word, dueAt, state, reps }
        saveWords(words)

        const logs = readJson<ReviewLog[]>(LS.logs, [])
        logs.push({ wordId, rating, reviewedAt: now })
        writeJson(LS.logs, logs)

        return {
          wordId,
          dueAt,
          state,
          scheduledDays: Math.max(0, Math.round((dueAt - now) / 86_400_000))
        }
      },
      stats: async (): Promise<ReviewStats> => {
        await ensureSeeded()
        const words = allWords()
        const todayEnd = startOfDay(1)
        const tomorrowEnd = startOfDay(2)
        const logs = readJson<ReviewLog[]>(LS.logs, [])
        return {
          total: words.length,
          dueToday: words.filter((word) => word.dueAt < todayEnd).length,
          dueTomorrow: words.filter((word) => word.dueAt >= todayEnd && word.dueAt < tomorrowEnd).length,
          learned: words.filter((word) => word.state >= 2).length,
          reviewedToday: logs.filter((log) => log.reviewedAt >= startOfDay()).length
        }
      }
    }
  }
}

/**
 * 只有浏览器环境才需要装；Electron 里 window.api 已经由 preload 注入。
 * 返回 true 表示"这次装上了假实现"。
 */
export function installWebApi(): boolean {
  if (window.api) return false
  window.api = createWebApi()
  return true
}
