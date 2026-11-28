/**
 * core/ 是平台无关层：不 import electron，也不 import node: 内置模块。
 * 这里定义主进程、预加载、渲染进程共用的类型契约。
 */

/** 预加载脚本通过 contextBridge 暴露给渲染进程的全部能力。 */
export interface AppApi {
  app: {
    getVersion(): Promise<string>
    getDataDir(): Promise<string>
  }
  books: {
    list(): Promise<Book[]>
    /** 接收文件字节而非路径：拖拽、文件选择、将来的 iOS 都走同一条路 */
    import(name: string, bytes: Uint8Array): Promise<ImportResult>
    read(id: string): Promise<Uint8Array>
    getCover(id: string): Promise<CoverBytes | null>
    saveMeta(id: string, meta: BookMeta, cover: CoverBytes | null): Promise<void>
    touch(id: string): Promise<void>
    remove(id: string): Promise<void>
  }
  progress: {
    get(bookId: string): Promise<ReadingProgress | null>
    save(bookId: string, cfi: string | null, fraction: number): Promise<void>
  }
  settings: {
    getReaderStyle(): Promise<ReaderStyle>
    saveReaderStyle(style: ReaderStyle): Promise<void>
  }
  ai: {
    /** 永远不返回 Key 本身，只返回"有没有配" */
    getConfig(): Promise<AiConfig>
    saveConfig(input: AiConfigInput): Promise<AiConfig>
    test(): Promise<AiTestResult>
    explain(req: ExplainRequest): Promise<AiExplainStart>
    cancel(requestId: string): Promise<void>
    /** 订阅流式事件，返回取消订阅的函数 */
    onEvent(listener: (requestId: string, event: AiStreamEvent) => void): () => void
  }
}

export interface Book {
  id: string
  title: string
  author: string | null
  language: string | null
  format: string
  fileHash: string
  fileSize: number
  addedAt: number
  lastOpenedAt: number | null
  /** 0..1，来自 reading_progress；没有进度时为 0 */
  percent: number
  hasCover: boolean
}

/** 从 EPUB 里解析出来的元数据（都是可选，解析失败不该阻断导入） */
export interface BookMeta {
  title?: string | null
  author?: string | null
  language?: string | null
  publisher?: string | null
  description?: string | null
}

export interface CoverBytes {
  bytes: Uint8Array
  mime: string
}

export interface ImportResult {
  bookId: string
  /** 同一文件重复导入时返回 true，不新建记录 */
  duplicate: boolean
  title: string
}

export interface ReadingProgress {
  bookId: string
  cfi: string | null
  fraction: number
  updatedAt: number
}

export type ReaderTheme = 'light' | 'sepia' | 'dark'

/** 排版方式：分页（左右翻）或滚动（上下连续） */
export type ReaderFlow = 'paginated' | 'scrolled'

export interface ReaderStyle {
  /** 正文字号，px */
  fontSize: number
  /** 行高倍数 */
  lineHeight: number
  theme: ReaderTheme
  justify: boolean
  flow: ReaderFlow
}

export const DEFAULT_READER_STYLE: ReaderStyle = {
  fontSize: 18,
  lineHeight: 1.7,
  theme: 'light',
  justify: true,
  flow: 'paginated'
}

// ---------------------------------------------------------------- AI

/** 读给界面的配置：Key 只暴露"有没有"，绝不返回明文 */
export interface AiConfig {
  baseUrl: string
  model: string
  hasKey: boolean
  /** true = 允许模型思考（更慢、更贵，但有时更准）；默认 false */
  thinking: boolean
}

/** 保存配置时可以向 apiKey 传新值；留空表示"保持原 Key 不变" */
export interface AiConfigInput {
  baseUrl: string
  model: string
  apiKey?: string
  thinking: boolean
}

export interface AiTestResult {
  ok: boolean
  message: string
}

/** 一次划词解释请求 */
export interface ExplainRequest {
  bookId: string | null
  cfi: string | null
  /** Ctrl+点击选中的那段原文 */
  text: string
  contextBefore?: string
  contextAfter?: string
  bookTitle?: string
}

export interface AiExplainStart {
  /** 命中缓存时为空字符串 */
  requestId: string
  fromCache: boolean
  cachedText?: string
  model: string
}

export type AiStreamEvent =
  | { type: 'reasoning'; delta: string }
  | { type: 'content'; delta: string }
  | {
      type: 'done'
      aborted?: boolean
      latencyMs?: number
      inputTokens?: number
      outputTokens?: number
    }
  | { type: 'error'; message: string }

export const DEFAULT_AI_CONFIG: AiConfig = {
  baseUrl: 'https://api.deepseek.com',
  model: 'deepseek-flash',
  hasKey: false,
  thinking: false
}
