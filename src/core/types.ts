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
    getInteraction(): Promise<InteractionSettings>
    saveInteraction(settings: InteractionSettings): Promise<InteractionSettings>
  }
  dict: {
    getInfo(): Promise<DictInfo>
    /** sourceDir 为空时用默认路径；成功后词典已复制进数据目录 */
    install(sourceDir?: string): Promise<DictInfo>
    lookup(word: string): Promise<DictLookupResult>
    /** 取发音音频（data URL），没有音频时返回 null */
    audio(soundKey: string): Promise<string | null>
    /** 词典自带的样式表（oalecd8e.css），用于在面板里原样排版词条 */
    getStylesheet(): Promise<string>
    onProgress(listener: (progress: DictProgress) => void): () => void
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
  vocab: {
    add(input: VocabInput): Promise<VocabAddResult>
    list(query?: string): Promise<VocabWord[]>
    update(id: string, patch: VocabPatch): Promise<void>
    remove(id: string): Promise<void>
    /** 导出 CSV 到用户选择的位置，返回路径与条数；传 targetPath 则跳过对话框 */
    exportCsv(targetPath?: string): Promise<{ path: string | null; count: number }>
  }
  review: {
    due(limit?: number): Promise<VocabWord[]>
    grade(wordId: string, rating: ReviewRating): Promise<ReviewGradeResult>
    stats(): Promise<ReviewStats>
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
  /** 要解释的内容：词模式下是所在句，段落模式下是整段 */
  text: string
  contextBefore?: string
  contextAfter?: string
  bookTitle?: string
  /** 词模式：光标选中的那个词，AI 要解释它在此处的意思 */
  word?: string
  mode?: 'word' | 'passage'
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

// ---------------------------------------------------------------- 生词本 / 复习

/** 收藏一条生词。term 是我们的"句子"（Ctrl+点击选中的那一句），也可以是手动输入的短语 */
export interface VocabInput {
  term: string
  definition?: string | null
  sentence?: string | null
  contextBefore?: string | null
  contextAfter?: string | null
  bookId?: string | null
  bookTitle?: string | null
  cfi?: string | null
  /** AI 的完整答案（Markdown），复习时展开看 */
  note?: string | null
  source?: 'ai' | 'manual'
}

export interface VocabAddResult {
  id: string
  /** 同一句话重复收藏时为 true，不会新建记录 */
  duplicate: boolean
}

export interface VocabPatch {
  definition?: string | null
  note?: string | null
}

export interface VocabWord {
  id: string
  term: string
  definition: string | null
  sentence: string | null
  bookId: string | null
  bookTitle: string | null
  cfi: string | null
  note: string | null
  source: string
  createdAt: number
  /** 下次复习时间（unix ms），新词为导入时间 */
  dueAt: number
  /** FSRS 状态：0 新 / 1 学习中 / 2 复习 / 3 重学 */
  state: number
  reps: number
}

/** 与 ts-fsrs 的 Rating 对齐：1 Again / 2 Hard / 3 Good / 4 Easy */
export type ReviewRating = 1 | 2 | 3 | 4

export interface ReviewGradeResult {
  wordId: string
  dueAt: number
  state: number
  /** 本次评价后的间隔天数 */
  scheduledDays: number
}

export interface ReviewStats {
  total: number
  /** 今天（含已过期）待复习 */
  dueToday: number
  /** 明天待复习 */
  dueTomorrow: number
  /** 已进入复习阶段（state >= 2）的词数 */
  learned: number
  /** 今天已复习次数 */
  reviewedToday: number
}

// ---------------------------------------------------------------- 划词交互 / 词典

/** 按住哪个键把选区从"词"扩成"整段" */
export type ParagraphModifier = 'Shift' | 'Alt' | 'Control'

export interface InteractionSettings {
  paragraphModifier: ParagraphModifier
}

export const DEFAULT_INTERACTION: InteractionSettings = {
  paragraphModifier: 'Shift'
}

export interface DictInfo {
  installed: boolean
  /** .mdx 字节数，用来显示"已安装" */
  entryBytes: number
  sourcePath: string | null
}

export interface DictEntry {
  headword: string
  /** 已清洗、图片已内联的 HTML 片段 */
  html: string
}

export interface DictLookupResult {
  word: string
  entries: DictEntry[]
  /** 没命中时的近似词 */
  suggestions: string[]
  /** 词形还原后的查询词（running → run），未还原为 null */
  lemmatized: string | null
}

export interface DictProgress {
  stage: 'copying' | 'opening' | 'done'
  file?: string
  percent: number
}

/** 划词的单位：单词 / 一句话 / 整段 */
export type SelectionUnit = 'word' | 'sentence' | 'paragraph'
