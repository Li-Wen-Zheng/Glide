import type {
  AiConfig,
  AiConfigInput,
  AiExplainStart,
  AiStreamEvent,
  AiTestResult,
  AppApi,
  Book,
  BookGroup,
  BookMeta,
  BookPageMap,
  Bookmark,
  BookmarkInput,
  BookmarkPatch,
  CoverBytes,
  DictAudioMode,
  DictAudioResult,
  DictAudioStats,
  DictLookupResult,
  DictStats,
  FreeTranslateConfig,
  ReadingProgress,
  ReadingSessionInput,
  ReaderStyle,
  TranslateSentenceRequest,
  TranslateSentenceResult,
  TtsConfig
} from '@core/types'
import { clamp, toArrayBuffer } from '@core/utils'
import {
  DEFAULT_AI_BASE_URL,
  DEFAULT_AI_MODEL,
  DEFAULT_AI_PROMPTS,
  DEFAULT_AUTO_BACKUP,
  DEFAULT_FREE_TRANSLATE,
  DEFAULT_READER_STYLE,
  DEFAULT_TTS_CACHE_MAX_MB,
  DICT_FONT_SIZE_MAX,
  DICT_FONT_SIZE_MIN,
  normalizeAiConfig,
  normalizeAppearance,
  normalizeFreeTranslateConfig,
  normalizeInteraction
} from '@core/types'
import { buildMessagesFor, normalizeAiPrompts } from '@core/ai/prompt'
import { probeAiConnection, streamChat } from '@core/ai/stream'
import { allocateUniqueFileNames, buildBookExportMarkdown, safeExportFileName } from '@core/export/markdown'
import { aggregateReadingSessions, buildDayHourlyBuckets } from '@core/reading-time'
import { sanitizeShortcuts } from '@core/shortcuts'
import { DEFAULT_REVIEW_ORDER, isReviewOrder } from '@core/srs/queue'
import { deleteBookFiles, readBookBytes, readCover, saveBookBytes, saveCover } from './book-files'

/**
 * 浏览器版 AppApi。
 *
 * 存在的理由：把界面从 Electron 里解放出来，在 Chrome 里改 UI 不用每次
 * 重启桌面应用（`npm run dev:web`）。
 *
 * 业务形状与桌面版完全一致——这正是把能力收敛成 AppApi 一个接口的回报。
 *
 * 数据落在哪：
 *   - 书的字节、封面 → IndexedDB（见 ./book-files.ts）
 *   - 书单、进度、排版 → localStorage
 *   - AI 回答 → 真接口流式，缓存只在内存里
 *   - 本地词库 → 浏览器里没有（WordNet db 不随网页版分发）：查词退化成复制单词到剪贴板
 */

// ---------------------------------------------------------------- 小工具

const LS = {
  books: 'glide.web.books',
  bookGroups: 'glide.web.book-groups',
  progress: 'glide.web.progress',
  style: 'glide.web.style',
  interaction: 'glide.web.interaction',
  appearance: 'glide.web.appearance',
  pageMaps: 'glide.web.page-maps',
  ai: 'glide.web.ai',
  translate: 'glide.web.translate',
  tts: 'glide.web.tts',
  dictAudio: 'glide.web.dict-audio',
  seeded: 'glide.web.seeded',
  coverMime: 'glide.web.cover-mime',
  bookmarks: 'glide.web.bookmarks',
  shortcuts: 'glide.web.shortcuts',
  readingSessions: 'glide.web.reading-sessions'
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

function allGroups(): BookGroup[] {
  return readJson<BookGroup[]>(LS.bookGroups, [])
}

function saveGroups(list: BookGroup[]): void {
  writeJson(LS.bookGroups, list)
}

function progressMap(): Record<string, ReadingProgress> {
  return readJson<Record<string, ReadingProgress>>(LS.progress, {})
}

/** 书单永远带上进度：主进程版的 list() 是 SQL join，这里手动算一遍 */
function booksWithProgress(): Book[] {
  const progress = progressMap()
  return allBooks()
    .map((book) => ({
      ...book,
      percent: progress[book.id]?.fraction ?? 0,
      sortOrder: book.sortOrder ?? null,
      groupId: book.groupId ?? null
    }))
    .sort((a, b) => (b.lastOpenedAt ?? b.addedAt) - (a.lastOpenedAt ?? a.addedAt))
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
  // 书没了，它的书签与阅读时长也不该留成孤儿（桌面版靠外键 CASCADE）
  saveBookmarks(allBookmarks().filter((item) => item.bookId !== id))
  saveWebSessions(allWebSessions().filter((item) => item.bookId !== id))
  if (book) await deleteBookFiles(id, book.format, book.hasCover)
  forgetCoverMime(id)
}

// ---------------------------------------------------------------- 阅读时长（浏览器预览）

function allWebSessions(): ReadingSessionInput[] {
  return readJson<ReadingSessionInput[]>(LS.readingSessions, [])
}

function saveWebSessions(list: ReadingSessionInput[]): void {
  writeJson(LS.readingSessions, list)
}

function upsertWebSession(input: ReadingSessionInput): void {
  if (!input.sessionId || !input.bookId || input.durationSeconds < 1) return
  const list = allWebSessions()
  const idx = list.findIndex((item) => item.sessionId === input.sessionId)
  if (idx >= 0) {
    const prev = list[idx]
    list[idx] = {
      ...prev,
      endedAt: Math.max(prev.endedAt, input.endedAt),
      durationSeconds: Math.max(prev.durationSeconds, Math.round(input.durationSeconds))
    }
  } else {
    list.push({
      sessionId: input.sessionId,
      bookId: input.bookId,
      startedAt: input.startedAt,
      endedAt: input.endedAt,
      durationSeconds: Math.round(input.durationSeconds)
    })
  }
  saveWebSessions(list)
}

function downloadTextFile(fileName: string, content: string): number {
  const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = fileName
  document.body.appendChild(a)
  a.click()
  a.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 5000)
  return blob.size
}

// ---------------------------------------------------------------- 书签

function allBookmarks(): Bookmark[] {
  return readJson<Array<Bookmark & { scope?: unknown }>>(LS.bookmarks, []).map((item) => ({
    ...item,
    scope: item.scope === 'sentence' ? 'sentence' : 'page'
  }))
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
  if (merged.pageTurn !== 'instant' && merged.pageTurn !== 'slide' && merged.pageTurn !== 'curl') {
    merged.pageTurn = DEFAULT_READER_STYLE.pageTurn
  }
  const dictSize = Number(merged.dictFontSize)
  merged.dictFontSize = Number.isFinite(dictSize)
    ? Math.min(DICT_FONT_SIZE_MAX, Math.max(DICT_FONT_SIZE_MIN, dictSize))
    : DEFAULT_READER_STYLE.dictFontSize
  return merged
}

// ---------------------------------------------------------------- AI（假数据）

const AI_KEY_STORAGE = 'glide.web.ai-key'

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
 * 权衡：桌面版用 Electron 的 safeStorage（系统级加密），浏览器里没有等价物。
 * 这是本地自用 App、Key 不离开本机，所以先明存；真要更安全就得在网页里再做一层加密。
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
    baseUrl: DEFAULT_AI_BASE_URL,
    model: DEFAULT_AI_MODEL,
    thinking: false,
    prompts: DEFAULT_AI_PROMPTS
  })
  const normalized = normalizeAiConfig(saved)
  return {
    ...normalized,
    prompts: normalizeAiPrompts(normalized.prompts),
    hasKey: Boolean(readApiKey())
  }
}

/** 浏览器只存音色和语速偏好，实际发声走系统语音 */
function readTtsConfig(): TtsConfig {
  const saved = readJson<Partial<TtsConfig>>(LS.tts, {
    engine: 'edge',
    voice: 'en-US-AvaMultilingualNeural',
    rate: 1,
    cacheMaxMb: DEFAULT_TTS_CACHE_MAX_MB
  })
  return {
    engine: 'edge',
    voice: saved.voice || 'en-US-AvaMultilingualNeural',
    rate: Number.isFinite(saved.rate) ? clamp(saved.rate as number, 0.7, 1.3) : 1,
    cacheMaxMb:
      typeof saved.cacheMaxMb === 'number' && Number.isFinite(saved.cacheMaxMb) && saved.cacheMaxMb > 0
        ? Math.round(saved.cacheMaxMb)
        : DEFAULT_TTS_CACHE_MAX_MB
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

// ---------------------------------------------------------------- 开发态示例数据

let seedPromise: Promise<void> | null = null

/**
 * 只在 `npm run dev:web` 时塞一份示例数据。
 *
 * 目的：书库一打开就有内容，改 UI 时不用每次先导一本书。
 * 生产构建里不会执行（import.meta.env.DEV 为 false）。
 * 只塞一次：之后你导入真书、删掉示例书，都不会再冒出来。
 */
function ensureSeeded(): Promise<void> {
  if (!seedPromise) seedPromise = seedDemo()
  return seedPromise
}

async function seedDemo(): Promise<void> {
  if (!import.meta.env.DEV) return
  if (readJson<boolean>(LS.seeded, false)) return
  writeJson(LS.seeded, true)
  if (allBooks().length) return

  try {
    const response = await fetch('./demo/glide-sample.epub')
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

export function createWebApi(): AppApi {
  return {
    app: {
      getVersion: async () => '0.6.1 · 浏览器预览',
      getDataDir: async () => '浏览器预览：书存在 IndexedDB，书单与设置存在 localStorage',
      // 浏览器没有系统窗口按钮，标题栏由浏览器自己画
      setTitleBarTone: async () => {},
      // 浏览器没有主进程落盘，诊断日志仍走内存里的 debug-log
      logError: () => {},
      getInfo: async () => ({
        version: '0.6.1 · 浏览器预览',
        electron: '',
        chromium: '',
        node: '',
        platform: 'web',
        dataDir: 'IndexedDB / localStorage',
        logsDir: '内存诊断日志'
      }),
      openDataDir: async () => {},
      openLogsDir: async () => {},
      openExternal: async (url) => {
        if (/^https?:\/\//i.test(url)) window.open(url, '_blank', 'noopener,noreferrer')
      },
      getSystemTheme: async () =>
        window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
      onSystemThemeChange: (listener) => {
        const mq = window.matchMedia?.('(prefers-color-scheme: dark)')
        if (!mq) return () => {}
        const onChange = (event: MediaQueryListEvent): void => {
          listener(event.matches ? 'dark' : 'light')
        }
        mq.addEventListener('change', onChange)
        return () => mq.removeEventListener('change', onChange)
      },
      isFullScreen: async () => Boolean(document.fullscreenElement),
      setFullScreen: async (flag) => {
        try {
          if (flag && !document.fullscreenElement) await document.documentElement.requestFullscreen()
          else if (!flag && document.fullscreenElement) await document.exitFullscreen()
        } catch {
          // 浏览器策略拒绝全屏时忽略
        }
        return Boolean(document.fullscreenElement)
      },
      toggleFullScreen: async () => {
        try {
          if (document.fullscreenElement) await document.exitFullscreen()
          else await document.documentElement.requestFullscreen()
        } catch {
          // 忽略
        }
        return Boolean(document.fullscreenElement)
      },
      onFullScreenChange: (listener) => {
        const onChange = (): void => listener(Boolean(document.fullscreenElement))
        document.addEventListener('fullscreenchange', onChange)
        return () => document.removeEventListener('fullscreenchange', onChange)
      },
      setKeepAwake: () => {},
      setCloseGuard: () => {},
      onNavCommand: () => () => {},
      consumeLaunchIntents: async () => [],
      onLaunchIntent: () => () => {},
      getStorageStats: async () => ({
        dbBytes: 0,
        booksBytes: 0,
        coversBytes: 0,
        coverCacheBytes: 0,
        ttsCacheBytes: 0,
        logsBytes: 0,
        totalBytes: 0
      }),
      clearCache: async () => ({
        dbBytes: 0,
        booksBytes: 0,
        coversBytes: 0,
        coverCacheBytes: 0,
        ttsCacheBytes: 0,
        logsBytes: 0,
        totalBytes: 0
      }),
      checkUpdate: async () => ({
        ok: false,
        currentVersion: '0.6.1',
        error: '检查更新只在桌面版可用'
      }),
      exportDiagnostics: async () => ({
        canceled: true,
        error: '导出诊断日志包只在桌面版可用'
      })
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
      reorder: async (orderedIds) => {
        const orderMap = new Map(orderedIds.map((id, index) => [id, index]))
        const list = allBooks().map((book) =>
          orderMap.has(book.id) ? { ...book, sortOrder: orderMap.get(book.id)! } : book
        )
        saveBooks(list)
      },
      remove: (id) => removeBook(id),
      detail: async (id) => {
        const book = booksWithProgress().find((item) => item.id === id)
        if (!book) return null
        const sessions = allWebSessions().filter((item) => item.bookId === id)
        return {
          book,
          publisher: null,
          description: null,
          highlightCount: 0,
          noteCount: 0,
          stats: aggregateReadingSessions(id, sessions)
        }
      },
      exportMarkdown: async (bookId, options) => {
        const book = booksWithProgress().find((item) => item.id === bookId)
        if (!book) return { canceled: false, error: '书库里没有这本书' }
        if (!options.includeNotes && !options.includeDuration && !options.includeDaily) {
          return { canceled: false, error: '请至少勾选一项导出内容' }
        }
        const stats = aggregateReadingSessions(
          bookId,
          allWebSessions().filter((item) => item.bookId === bookId)
        )
        const md = buildBookExportMarkdown({ book, stats, highlights: [], options })
        const fileName = `${safeExportFileName(book.title)}.md`
        const bytes = downloadTextFile(fileName, md)
        return { canceled: false, path: fileName, bytes }
      },
      exportBatchMarkdown: async (bookIds, options) => {
        if (!options.includeNotes && !options.includeDuration && !options.includeDaily) {
          return { canceled: false, error: '请至少勾选一项导出内容' }
        }
        const books = booksWithProgress().filter((book) => bookIds.includes(book.id))
        if (!books.length) return { canceled: false, error: '请至少选择一本书' }
        const names = allocateUniqueFileNames(books)
        const sessions = allWebSessions()
        const picker = (
          window as unknown as {
            showDirectoryPicker?: (opts?: { mode?: 'readwrite' }) => Promise<{
              name: string
              getFileHandle: (
                name: string,
                opts?: { create?: boolean }
              ) => Promise<{
                createWritable: () => Promise<{
                  write: (data: string) => Promise<void>
                  close: () => Promise<void>
                }>
              }>
            }>
          }
        ).showDirectoryPicker
        const files: Array<{ bookId: string; title: string; path: string; bytes: number }> = []
        if (typeof picker === 'function') {
          try {
            const dirHandle = await picker({ mode: 'readwrite' })
            for (const book of books) {
              const stats = aggregateReadingSessions(
                book.id,
                sessions.filter((item) => item.bookId === book.id)
              )
              const md = buildBookExportMarkdown({ book, stats, highlights: [], options })
              const fileName = names.get(book.id) ?? `${safeExportFileName(book.title)}.md`
              const handle = await dirHandle.getFileHandle(fileName, { create: true })
              const writable = await handle.createWritable()
              await writable.write(md)
              await writable.close()
              files.push({
                bookId: book.id,
                title: book.title,
                path: `${dirHandle.name}/${fileName}`,
                bytes: new TextEncoder().encode(md).byteLength
              })
            }
            return { canceled: false, dir: dirHandle.name, files }
          } catch (error) {
            if (error instanceof DOMException && error.name === 'AbortError') {
              return { canceled: true }
            }
          }
        }
        for (const book of books) {
          const stats = aggregateReadingSessions(
            book.id,
            sessions.filter((item) => item.bookId === book.id)
          )
          const md = buildBookExportMarkdown({ book, stats, highlights: [], options })
          const fileName = names.get(book.id) ?? `${safeExportFileName(book.title)}.md`
          const bytes = downloadTextFile(fileName, md)
          files.push({ bookId: book.id, title: book.title, path: fileName, bytes })
        }
        return { canceled: false, dir: '浏览器下载目录', files }
      },
      groups: async () =>
        allGroups().sort((a, b) => (a.sortOrder ?? 1e9) - (b.sortOrder ?? 1e9) || a.createdAt - b.createdAt),
      createGroup: async (name, bookIds = []) => {
        const cleanName = name.trim()
        if (!cleanName) throw new Error('分组名称不能为空')
        const group: BookGroup = {
          id: newId('grp'),
          name: cleanName.slice(0, 60),
          sortOrder: null,
          createdAt: Date.now()
        }
        saveGroups([...allGroups(), group])
        if (bookIds.length > 0) {
          const targetSet = new Set(bookIds)
          saveBooks(allBooks().map((b) => (targetSet.has(b.id) ? { ...b, groupId: group.id } : b)))
        }
        return group
      },
      renameGroup: async (groupId, name) => {
        const cleanName = name.trim()
        if (!cleanName) throw new Error('分组名称不能为空')
        const groups = allGroups()
        const idx = groups.findIndex((g) => g.id === groupId)
        if (idx < 0) throw new Error('这个分组已经不存在了')
        const updated = { ...groups[idx], name: cleanName.slice(0, 60) }
        groups[idx] = updated
        saveGroups(groups)
        return updated
      },
      deleteGroup: async (groupId) => {
        saveGroups(allGroups().filter((g) => g.id !== groupId))
        saveBooks(allBooks().map((b) => (b.groupId === groupId ? { ...b, groupId: null } : b)))
      },
      setGroup: async (bookIds, groupId) => {
        const targetSet = new Set(bookIds)
        saveBooks(allBooks().map((b) => (targetSet.has(b.id) ? { ...b, groupId } : b)))
      }
    },

    readingTime: {
      record: async (input) => upsertWebSession(input),
      flush: (input) => upsertWebSession(input),
      getBookStats: async (bookId) =>
        aggregateReadingSessions(
          bookId,
          allWebSessions().filter((item) => item.bookId === bookId)
        ),
      getDayHours: async (bookId, day) =>
        buildDayHourlyBuckets(
          allWebSessions().filter((item) => item.bookId === bookId),
          day
        )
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

    dict: {
      // 浏览器没有本地词库文件（node:sqlite 只有主进程能用）：
      // 固定返回不可用，划词菜单据此隐藏「查词（本地）」，不显示一个点了没反应的按钮
      lookup: async (word): Promise<DictLookupResult> => ({
        available: false,
        found: false,
        query: word,
        message: '浏览器版没有本地词库'
      }),
      stats: async (): Promise<DictStats> => ({
        available: false,
        version: null,
        entries: 0,
        forms: 0,
        error: '浏览器版没有本地词库'
      }),
      // 浏览器没有词包：固定不可用，界面按发音模式回退系统语音
      audio: async (word: string): Promise<DictAudioResult> => ({
        ok: false,
        word,
        error: '浏览器版没有离线词包'
      }),
      audioStats: async (): Promise<DictAudioStats> => ({
        available: false,
        version: null,
        words: 0,
        bytes: 0,
        error: '浏览器版没有离线词包'
      }),
      audioLicense: async (): Promise<string> => '',
      getAudioPref: async (): Promise<DictAudioMode> => {
        const saved = readJson<DictAudioMode>(LS.dictAudio, 'pack-first')
        return saved === 'pack-only' || saved === 'tts-only' ? saved : 'pack-first'
      },
      setAudioPref: async (mode: DictAudioMode): Promise<DictAudioMode> => {
        const next: DictAudioMode =
          mode === 'pack-only' || mode === 'tts-only' ? mode : 'pack-first'
        writeJson(LS.dictAudio, next)
        return next
      }
    },
    // 浏览器 没有主进程的 SQLite：复习一律不可用。
    // 界面先用 stats().available 判断是否显示「复习」入口与划词菜单项，
    // 这里再提供一套空实现，保证任何路径都不会假装写进去了。
    review: {
      create: async () => ({ created: false, card: null }),
      updateContext: async () => null,
      queue: async () => ({
        main: [],
        sentence: [],
        spilledMain: 0,
        spilledSentence: 0,
        budgetMinutes: 15,
        order: DEFAULT_REVIEW_ORDER
      }),
      setOrder: async (order) => (isReviewOrder(order) ? order : DEFAULT_REVIEW_ORDER),
      grade: async () => ({ ok: false, message: '复习只在桌面版可用' }),
      undo: async () => ({ ok: false, message: '复习只在桌面版可用' }),
      master: async () => {},
      masterBatch: async () => ({ ok: false, count: 0, message: '复习只在桌面版可用' }),
      updateCard: async () => ({ ok: false, message: '复习只在桌面版可用' }),
      generateTranslation: async () => ({ ok: false, translation: '', message: '复习只在桌面版可用' }),
      removeCards: async () => ({ ok: false, count: 0, message: '复习只在桌面版可用' }),
      removeGroup: async () => ({ ok: false, count: 0, message: '复习只在桌面版可用' }),
      resetProgress: async () => ({ ok: false, count: 0, message: '复习只在桌面版可用' }),
      stats: async () => ({
        available: false,
        dueMain: 0,
        dueSentence: 0,
        total: 0,
        mastered: 0,
        untouched: 0,
        todayNew: 0,
        todayReviewed: 0,
        todayReadingSeconds: 0
      }),
      // 浏览器版没有复习库：「再遇见」调用方拿到空结果即可，不抛错、不新增请求
      encounter: async () => ({ added: 0, lemmas: [] }),
      // 「全部卡片」需要主进程的 SQLite 才能分组；浏览器版给空结果，入口本来也不显示
      catalog: async () => ({
        total: 0,
        dueTotal: 0,
        masteredTotal: 0,
        groups: [],
        cards: [],
        hasMore: false
      }),
      groupQueue: async () => ({
        items: [],
        counts: { all: 0, due: 0, reviewedToday: 0, active: 0, mastered: 0 }
      }),
      exportCards: async () => ({ canceled: true, error: '导出只在 Windows 桌面版可用' })
    },

    ai: {
      getConfig: async () => readAiConfig(),
      saveConfig: async (input: AiConfigInput) => {
        const prev = readAiConfig()
        const prompts = input.prompts
          ? normalizeAiPrompts({ ...prev.prompts, ...input.prompts })
          : prev.prompts
        writeJson(LS.ai, {
          baseUrl: input.baseUrl.trim() || DEFAULT_AI_BASE_URL,
          model: input.model.trim() || DEFAULT_AI_MODEL,
          thinking: Boolean(input.thinking),
          prompts
        } satisfies Omit<AiConfig, 'hasKey'>)
        if (input.apiKey !== undefined) writeApiKey(input.apiKey.trim())
        return readAiConfig()
      },
      test: async (): Promise<AiTestResult> => {
        const apiKey = readApiKey()
        if (!apiKey) return { ok: false, message: '还没有配置 API Key' }
        return probeAiConnection({ config: readAiConfig(), apiKey })
      },
      explain: async (req) => {
        const config = readAiConfig()
        // 提示词模板来自 core/，与桌面版完全同一份，两端回答结构才不会分叉
        const { messages, templateId } = buildMessagesFor(req, config.prompts)

        // 缓存键 = 模型 + 模板版本 + 思考开关 + 完整对话内容
        const promptHash = hashKey(
          [
            config.model,
            templateId,
            String(config.thinking),
            ...messages.map((message) => message.content)
          ].join('\u0000')
        )
        const cached = aiState.cache.get(promptHash)
        if (cached) {
          return { requestId: '', fromCache: true, cachedText: cached, model: config.model }
        }
        if (req.cacheOnly) {
          return { requestId: '', fromCache: false, model: config.model }
        }
        const apiKey = readApiKey()
        if (!apiKey) throw new Error('还没有配置 API Key，请先在「设置」里填写')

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

    translate: {
      getConfig: async (): Promise<FreeTranslateConfig> =>
        normalizeFreeTranslateConfig(readJson(LS.translate, DEFAULT_FREE_TRANSLATE)),
      saveConfig: async (input: Partial<FreeTranslateConfig>): Promise<FreeTranslateConfig> => {
        const current = normalizeFreeTranslateConfig(readJson(LS.translate, DEFAULT_FREE_TRANSLATE))
        const next = normalizeFreeTranslateConfig({ ...current, ...input })
        writeJson(LS.translate, next)
        return next
      },
      test: async (): Promise<AiTestResult> => ({
        ok: false,
        message: '免费句子翻译仅在 Windows 桌面版直连可用（浏览器预览受跨域限制）'
      }),
      sentence: async (_req: TranslateSentenceRequest): Promise<TranslateSentenceResult> => ({
        ok: false,
        translation: '',
        provider: 'bing',
        providerLabel: '微软必应翻译（国内）',
        fromCache: false,
        message: '免费句子翻译仅在桌面版直连可用（浏览器受跨域限制，可配置下方可选 AI 服务）'
      })
    },

    /**
     * 朗读：浏览器没有主进程代理，拿不到 Edge 的 WebSocket 协议头，
     * 统一退化成系统语音；Edge 音色只在桌面版可用，设置页会据此显示说明。
     */
    tts: {
      getConfig: async () => readTtsConfig(),
      saveConfig: async (input) => {
        const current = readTtsConfig()
        const next: TtsConfig = {
          engine: 'edge',
          voice: input.voice?.trim() || current.voice,
          rate: Number.isFinite(input.rate) ? clamp(input.rate as number, 0.7, 1.3) : current.rate,
          cacheMaxMb:
            typeof input.cacheMaxMb === 'number' && Number.isFinite(input.cacheMaxMb) && input.cacheMaxMb > 0
              ? Math.round(input.cacheMaxMb)
              : current.cacheMaxMb
        }
        writeJson(LS.tts, next)
        return next
      },
      test: async () => ({
        ok: false,
        engine: readTtsConfig().engine,
        message: '浏览器版用系统语音，Edge 神经网络音色只在桌面版可用'
      }),
      prepare: async () => ({ ok: false, hit: false, ms: 0, error: '浏览器版不支持预取' }),
      preview: async () => ({ ok: false, message: '试听只在桌面版可用' }),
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
    // 备份/恢复是主进程 + 系统对话框能力，浏览器 没有（Windows-only）
    backup: {
      create: async () => ({ canceled: true, error: '备份/恢复只在 Windows 桌面版可用' }),
      inspect: async () => ({ canceled: true, error: '备份/恢复只在 Windows 桌面版可用' }),
      restore: async () => ({ ok: false, error: '备份/恢复只在 Windows 桌面版可用' }),
      getAutoConfig: async () => ({ ...DEFAULT_AUTO_BACKUP }),
      saveAutoConfig: async () => ({ ...DEFAULT_AUTO_BACKUP }),
      pickAutoDir: async () => ({ canceled: true }),
      openAutoDir: async () => {},
      runAutoNow: async () => ({ ok: false, error: '自动备份只在 Windows 桌面版可用' })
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
    // 书签是纯本地数据：浏览器预览用 localStorage 也能完整跑通
    bookmarks: {
      list: async (bookId) => sortBookmarks(allBookmarks().filter((item) => item.bookId === bookId)),
      create: async (input: BookmarkInput) => {
        const list = allBookmarks()
        const scope = input.scope === 'sentence' ? 'sentence' : 'page'
        const existing = list.find(
          (item) => item.bookId === input.bookId && item.cfi === input.cfi && item.scope === scope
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
          scope,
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
          scope: patch.scope ?? current.scope,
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
    },
    // 独立伴读窗口依赖 Electron 多窗口能力；浏览器预览安全降级为不支持
    companion: {
      isSupported: () => false,
      open: async () => ({
        open: false,
        dockSide: null,
        pinnedToScreen: false,
        bounds: null,
        reattachHint: false,
        placement: 'embedded' as const
      }),
      sync: async () => {},
      close: async () => {},
      setDockSide: async () => ({
        open: false,
        dockSide: null,
        pinnedToScreen: false,
        bounds: null,
        reattachHint: false
      }),
      setPinnedToScreen: async () => ({
        open: false,
        dockSide: null,
        pinnedToScreen: false,
        bounds: null,
        reattachHint: false
      }),
      startDragOut: async () => {},
      stepDragOut: () => {},
      endDragOut: async () => ({
        open: false,
        dockSide: null,
        pinnedToScreen: false,
        bounds: null,
        reattachHint: false
      }),
      startWindowDrag: async () => {},
      stepWindowDrag: () => {},
      endWindowDrag: async () => ({
        open: false,
        dockSide: null,
        pinnedToScreen: false,
        bounds: null,
        reattachHint: false
      }),
      startWindowResize: async () => {},
      stepWindowResize: () => {},
      endWindowResize: async () => ({
        open: false,
        dockSide: null,
        pinnedToScreen: false,
        bounds: null,
        reattachHint: false
      }),
      dispatchAction: () => {},
      sendCommand: () => {},
      getSnapshot: async () => ({
        payload: null,
        state: {
          open: false,
          dockSide: null,
          pinnedToScreen: false,
          bounds: null,
          reattachHint: false
        }
      }),
      onStateChange: () => () => {},
      onPayloadChange: () => () => {},
      onCommand: () => () => {},
      onAction: () => () => {}
    }
  }
}
