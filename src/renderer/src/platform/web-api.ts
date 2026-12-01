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
  Bookmark,
  BookmarkInput,
  BookmarkPatch,
  CoverBytes,
  EudicAddResult,
  EudicConfig,
  EudicConfigInput,
  EudicInfo,
  EudicOpenResult,
  EudicVerifyResult,
  InteractionSettings,
  ReadingProgress,
  ReaderStyle,
  TtsConfig
} from '@core/types'
import {
  DEFAULT_INTERACTION,
  DEFAULT_READER_STYLE,
  normalizeAppearance
} from '@core/types'
import { buildMessagesFor } from '@core/ai/prompt'
import { streamChat } from '@core/ai/stream'
import { sanitizeShortcuts } from '@core/shortcuts'
import { deleteBookFiles, readBookBytes, readCover, saveBookBytes, saveCover } from './book-files'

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
 *   - 书单、进度、排版 → localStorage
 *   - AI 回答 → 真接口流式，缓存只在内存里
 *   - 欧路词典 → 浏览器/手机里没有：查词退化成复制单词到剪贴板
 */

// ---------------------------------------------------------------- 小工具

const LS = {
  books: 'ayreader.web.books',
  progress: 'ayreader.web.progress',
  style: 'ayreader.web.style',
  interaction: 'ayreader.web.interaction',
  appearance: 'ayreader.web.appearance',
  pageMaps: 'ayreader.web.page-maps',
  ai: 'ayreader.web.ai',
  tts: 'ayreader.web.tts',
  seeded: 'ayreader.web.seeded',
  coverMime: 'ayreader.web.cover-mime',
  bookmarks: 'ayreader.web.bookmarks',
  shortcuts: 'ayreader.web.shortcuts'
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
  // 书没了，它的书签也不该留成孤儿（桌面版靠外键 CASCADE）
  saveBookmarks(allBookmarks().filter((item) => item.bookId !== id))
  if (book) await deleteBookFiles(id, book.format, book.hasCover)
  forgetCoverMime(id)
}

// ---------------------------------------------------------------- 书签

function allBookmarks(): Bookmark[] {
  return readJson<Bookmark[]>(LS.bookmarks, [])
}

function saveBookmarks(list: Bookmark[]): void {
  writeJson(LS.bookmarks, list)
}

/** 按全书进度升序：就是从前到后的阅读顺序，和桌面版仓储的 ORDER BY 一致 */
function sortBookmarks(list: Bookmark[]): Bookmark[] {
  return [...list].sort((a, b) => a.fraction - b.fraction || a.createdAt - b.createdAt)
}

// ---------------------------------------------------------------- 设置

interface StyleState {
  global: ReaderStyle
  books: Record<string, ReaderStyle>
}

function styleState(): StyleState {
  const state = readJson<StyleState>(LS.style, { global: DEFAULT_READER_STYLE, books: {} })
  return { global: normalizeSavedStyle(state.global), books: state.books ?? {} }
}

/**
 * 浏览器里存过很多版本的排版（缺 pageTurn、缺 spread、更早还缺 aiFontSize）。
 *
 * `{ ...DEFAULT_READER_STYLE, ...saved }` 能补上"没有这个键"的旧数据，
 * 但补不回被写成 null / 未知值的字段，所以在读出来的地方统一收一次口，
 * 和主进程的 sanitizeStyle 保持同一套回退规则（旧数据 → auto）。
 */
function normalizeSavedStyle(saved: Partial<ReaderStyle> | null | undefined): ReaderStyle {
  const merged: ReaderStyle = { ...DEFAULT_READER_STYLE, ...saved }
  if (merged.spread !== 'auto' && merged.spread !== 'single' && merged.spread !== 'double') {
    merged.spread = DEFAULT_READER_STYLE.spread
  }
  return merged
}

/**
 * 浏览器里存过的划词交互数据（旧版本没有 hoverInk，更早叫 paragraphModifier）。
 * 和主进程的 sanitizeInteraction 保持同一套回退：默认开，只有显式 false 才算关。
 */
function normalizeInteraction(input: unknown): InteractionSettings {
  const raw = (input ?? {}) as Partial<InteractionSettings> & { paragraphModifier?: unknown }
  const candidate = raw.sentenceModifier ?? raw.paragraphModifier
  const sentenceModifier: InteractionSettings['sentenceModifier'] =
    candidate === 'Shift' || candidate === 'Alt' || candidate === 'Control'
      ? candidate
      : DEFAULT_INTERACTION.sentenceModifier
  return {
    sentenceModifier,
    paragraphSelection: raw.paragraphSelection !== false,
    hoverInk: raw.hoverInk !== false
  }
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

/** 浏览器/手机只存引擎和音色偏好，实际发声走系统语音；Azure Key 不在这边存 */
function readTtsConfig(): TtsConfig {
  const saved = readJson<Omit<TtsConfig, 'hasAzureKey'>>(LS.tts, {
    engine: 'edge',
    voice: 'en-US-AvaMultilingualNeural',
    rate: 1,
    azureRegion: 'eastasia'
  })
  return {
    engine: saved.engine === 'azure' ? 'azure' : 'edge',
    voice: saved.voice || 'en-US-AvaMultilingualNeural',
    rate: Number.isFinite(saved.rate) ? Math.min(1.3, Math.max(0.7, saved.rate)) : 1,
    azureRegion: saved.azureRegion || 'eastasia',
    hasAzureKey: false
  }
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

// ---------------------------------------------------------------- 欧路词典

/** 浏览器/手机没有欧路：固定当作未找到，让查词自然退到剪贴板 */
const EUDIC_MISSING: EudicInfo = { found: false, exePath: null, protocol: false, source: null }

/** 复制一段文本；剪贴板 API 被拒时退回 textarea + execCommand */
async function copyWordToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    // 非安全上下文（局域网 IP）或权限被拒：走老办法
  }
  try {
    const area = document.createElement('textarea')
    area.value = text
    area.setAttribute('readonly', '')
    area.style.position = 'fixed'
    area.style.opacity = '0'
    document.body.appendChild(area)
    area.select()
    const copied = document.execCommand('copy')
    area.remove()
    return copied
  } catch {
    return false
  }
}

// ---------------------------------------------------------------- 开发态示例数据

let seedPromise: Promise<void> | null = null

/**
 * 只在 `npm run dev:web` 时塞一份示例数据。
 *
 * 目的：书库一打开就有内容，改 UI 时不用每次先导一本书。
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
          ? 'iOS 沙盒：书与封面在 Documents，设置存在 localStorage'
          : '浏览器预览：书存在 Filesystem（退化为 IndexedDB），设置存在 localStorage',
      // 浏览器和 iOS 没有系统窗口按钮，标题栏由系统/浏览器自己画
      setTitleBarTone: async () => {},
      // 浏览器 / iOS 没有主进程落盘，诊断日志仍走内存里的 debug-log
      logError: () => {}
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
        // 每本书的样式可能是旧版本写的（缺 pageTurn / spread / aiFontSize），
        // 和全局一样先补默认值，避免界面拿到 undefined 的字段
        const saved = (bookId ? state.books[bookId] : null) ?? state.global
        return normalizeSavedStyle(saved)
      },
      saveReaderStyle: async (style, bookId) => {
        const state = styleState()
        state.global = style
        if (bookId) state.books[bookId] = style
        writeJson(LS.style, state)
      },
      getInteraction: async () => normalizeInteraction(readJson<unknown>(LS.interaction, null)),
      saveInteraction: async (settings) => {
        const clean = normalizeInteraction(settings)
        writeJson(LS.interaction, clean)
        return clean
      },
      // 存储里可能是任何历史版本（{motion} / {openMotion,closeMotion} / {bookMotion}），
      // 统一交给 normalizeAppearance 迁移；缺 theme 的老数据继承当前全局排版主题
      getAppearance: async () =>
        normalizeAppearance(
          readJson<unknown>(LS.appearance, null),
          styleState().global.theme
        ),
      saveAppearance: async (settings) => {
        const clean = normalizeAppearance(settings, styleState().global.theme)
        writeJson(LS.appearance, clean)
        return clean
      },
      getPageMap: async (bookId) => readJson<Record<string, BookPageMap>>(LS.pageMaps, {})[bookId] ?? null,
      savePageMap: async (bookId, map) => {
        const all = readJson<Record<string, BookPageMap>>(LS.pageMaps, {})
        all[bookId] = map
        writeJson(LS.pageMaps, all)
      },
      getShortcuts: async () => sanitizeShortcuts(readJson<unknown>(LS.shortcuts, null)),
      saveShortcuts: async (map) => {
        const clean = sanitizeShortcuts(map)
        writeJson(LS.shortcuts, clean)
        return clean
      }
    },

    eudic: {
      // 浏览器/手机里没有欧路词典：探测固定返回未找到，查词退化成复制单词
      detect: async (): Promise<EudicInfo> => ({ ...EUDIC_MISSING }),
      open: async (word): Promise<EudicOpenResult> => {
        const cleaned = Array.from(word.trim().replace(/\s+/g, ' ')).slice(0, 100).join('')
        if (!cleaned) return { ok: false, method: 'failed', message: '没有要查的词' }
        const copied = await copyWordToClipboard(cleaned)
        return copied
          ? { ok: false, method: 'clipboard', message: '未找到欧路词典，已复制单词' }
          : { ok: false, method: 'failed', message: '未找到欧路词典，也复制不了单词' }
      },
      recite: async (): Promise<EudicOpenResult> => ({
        ok: false,
        method: 'failed',
        message: '当前设备没有欧路词典'
      }),
      // 浏览器/手机没有主进程与安全存储，生词本配置一律当作未授权
      getConfig: async (): Promise<EudicConfig> => ({
        hasToken: false,
        categories: [],
        categoryId: '0',
        star: 2,
        sendContext: true,
        noteMode: 'off',
        hasAi: Boolean(readApiKey())
      }),
      saveConfig: async (_input: EudicConfigInput): Promise<EudicConfig> => ({
        hasToken: false,
        categories: [],
        categoryId: '0',
        star: 2,
        sendContext: true,
        noteMode: 'off',
        hasAi: Boolean(readApiKey())
      }),
      verify: async (): Promise<EudicVerifyResult> => ({
        ok: false,
        message: '浏览器/手机版不支持欧路生词本',
        categories: []
      }),
      addWord: async (): Promise<EudicAddResult> => ({
        ok: false,
        code: 'no_token',
        message: '浏览器/手机版不支持写入欧路生词本'
      })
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

    /**
     * 朗读：浏览器/手机没有主进程代理，拿不到 Edge 的 WebSocket 头，也跨不过
     * Azure 的 CORS，所以这里统一退化成系统语音（WKWebView 里就是 AVSpeechSynthesizer）。
     * Edge / Azure 只在桌面版可用，设置页会据此显示说明。
     */
    tts: {
      getConfig: async () => readTtsConfig(),
      saveConfig: async (input) => {
        const current = readTtsConfig()
        const next = {
          engine: input.engine === 'azure' ? 'azure' : input.engine ?? current.engine,
          voice: input.voice?.trim() || current.voice,
          rate: Number.isFinite(input.rate) ? Math.min(1.3, Math.max(0.7, input.rate as number)) : current.rate,
          azureRegion: input.azureRegion?.trim() || current.azureRegion
        }
        writeJson(LS.tts, next)
        return { ...next, hasAzureKey: false }
      },
      test: async () => ({
        ok: false,
        engine: readTtsConfig().engine,
        message: '浏览器/手机版用系统语音，Edge 和 Azure 只在桌面版可用'
      }),
      prepare: async () => ({ ok: false, hit: false, ms: 0, error: '浏览器/手机版不支持预取' }),
      speak: async (text, unit) => {
        if (!('speechSynthesis' in window)) return { ok: false, error: '系统不支持语音合成' }
        const utterance = new SpeechSynthesisUtterance(text)
        utterance.lang = /[\u4e00-\u9fa5]/.test(text) ? 'zh-CN' : 'en-US'
        utterance.rate = unit === 'word' ? 0.86 : 0.98
        window.speechSynthesis.cancel()
        window.speechSynthesis.speak(utterance)
        return { ok: true, source: 'system', ms: 0 }
      },
      cache: async () => ({ files: 0, bytes: 0 }),
      clearCache: async () => ({ files: 0, bytes: 0 })
    },
    // 备份/恢复是主进程 + 系统对话框能力，浏览器与 iOS 没有（Windows-only）
    backup: {
      create: async () => ({ canceled: true, error: '备份/恢复只在 Windows 桌面版可用' }),
      inspect: async () => ({ canceled: true, error: '备份/恢复只在 Windows 桌面版可用' }),
      restore: async () => ({ ok: false, error: '备份/恢复只在 Windows 桌面版可用' })
    },
    // 高亮/笔记同样只有桌面版；浏览器预览里给空列表 + 明确报错，别假装能用
    highlights: {
      list: async () => [],
      create: async () => {
        throw new Error('高亮 / 笔记只在 Windows 桌面版可用')
      },
      update: async () => {
        throw new Error('高亮 / 笔记只在 Windows 桌面版可用')
      },
      remove: async () => {
        throw new Error('高亮 / 笔记只在 Windows 桌面版可用')
      },
      exportFile: async () => ({ canceled: true, error: '导出只在 Windows 桌面版可用' })
    },
    // 书签是纯本地数据：浏览器预览 / iOS 用 localStorage 也能完整跑通
    bookmarks: {
      list: async (bookId) => sortBookmarks(allBookmarks().filter((item) => item.bookId === bookId)),
      create: async (input: BookmarkInput) => {
        const list = allBookmarks()
        const existing = list.find(
          (item) => item.bookId === input.bookId && item.cfi === input.cfi
        )
        if (existing) return existing
        const now = Date.now()
        const bookmark: Bookmark = {
          id: newId('bm'),
          bookId: input.bookId,
          cfi: input.cfi,
          fraction:
            Number.isFinite(input.fraction) ? Math.min(1, Math.max(0, input.fraction)) : 0,
          chapterIndex: input.chapterIndex,
          chapterLabel: input.chapterLabel,
          excerpt: input.excerpt ?? '',
          note: input.note ?? '',
          color: input.color ?? 'amber',
          createdAt: now,
          updatedAt: now
        }
        saveBookmarks([...list, bookmark])
        return bookmark
      },
      update: async (id: string, patch: BookmarkPatch) => {
        const list = allBookmarks()
        const index = list.findIndex((item) => item.id === id)
        if (index < 0) throw new Error('这条书签已经不存在了')
        // 只覆盖显式传进来的字段：patch 里没给的（比如只改颜色时的 note）保持原值
        const current = list[index]
        const next: Bookmark = {
          ...current,
          note: patch.note ?? current.note,
          color: patch.color ?? current.color,
          cfi: patch.cfi ?? current.cfi,
          fraction: patch.fraction ?? current.fraction,
          chapterIndex: patch.chapterIndex ?? current.chapterIndex,
          chapterLabel: patch.chapterLabel ?? current.chapterLabel,
          updatedAt: Date.now()
        }
        list[index] = next
        saveBookmarks(list)
        return next
      },
      remove: async (id: string) => {
        saveBookmarks(allBookmarks().filter((item) => item.id !== id))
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
