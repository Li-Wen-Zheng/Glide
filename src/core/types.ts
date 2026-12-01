/**
 * core/ 是平台无关层：不 import electron，也不 import node: 内置模块。
 * 这里定义主进程、预加载、渲染进程共用的类型契约。
 */

import type { ShortcutMap } from './shortcuts'

/** 从系统文件选择器拿到的一份文件 */
export interface PickedFile {
  name: string
  bytes: Uint8Array
}

/** 预加载脚本通过 contextBridge 暴露给渲染进程的全部能力。 */
export interface AppApi {
  app: {
    getVersion(): Promise<string>
    getDataDir(): Promise<string>
    /**
     * 原生窗口按钮的明暗。
     *
     * Windows 上系统标题栏被藏掉了（见 main/window-chrome.ts），− □ × 三个
     * 符号直接压在页面上：夜间阅读时纸色是深色，深墨符号会隐进背景。
     * 渲染层在主题变化时调用这里换符号色。
     * 浏览器 / iOS 没有系统窗口按钮，实现为空。
     */
    setTitleBarTone(tone: 'light' | 'dark'): Promise<void>
    /**
     * 渲染进程的未捕获错误转发到主进程写盘（electron-log）。
     * 浏览器 / iOS 没有主进程，实现为空；只用于排障，不保证送达。
     */
    logError(message: string): void
  }
  books: {
    list(): Promise<Book[]>
    /** 接收文件字节而非路径：拖拽、文件选择、将来的 iOS 都走同一条路 */
    import(name: string, bytes: Uint8Array): Promise<ImportResult>
    /**
     * 只能由原生壳提供的系统文件选择器（iOS 的「文件」App）。
     *
     * 浏览器里没有这个方法——iOS 上的 <input type="file"> 只给相册和受限类型，
     * 选不到 EPUB，所以导入按钮要先看这个方法在不在，不在才退回 input。
     */
    pick?(): Promise<PickedFile[]>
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
    /**
     * 传 bookId 时优先返回这本书自己的排版；没记录则回落到全局默认。
     * 不传 bookId 返回全局（= 最近一次使用的排版，作为新书默认）。
     */
    getReaderStyle(bookId?: string | null): Promise<ReaderStyle>
    /** 写这本书的排版；同时把全局默认更新成这一份，供新书继承 */
    saveReaderStyle(style: ReaderStyle, bookId?: string | null): Promise<void>
    getInteraction(): Promise<InteractionSettings>
    saveInteraction(settings: InteractionSettings): Promise<InteractionSettings>
    /** 全局界面外观：目前只有开书/合书过场样式（一个样式同时决定开与合） */
    getAppearance(): Promise<AppearanceSettings>
    saveAppearance(settings: AppearanceSettings): Promise<AppearanceSettings>
    /** 全书页数缓存：key 对不上（换了排版/窗口大小）就当没有 */
    getPageMap(bookId: string): Promise<BookPageMap | null>
    savePageMap(bookId: string, map: BookPageMap): Promise<void>
    /** 阅读器快捷键：动作 → 键位（`null` = 用户解绑），见 core/shortcuts.ts */
    getShortcuts(): Promise<ShortcutMap>
    saveShortcuts(map: ShortcutMap): Promise<ShortcutMap>
  }
  /**
   * 外部词典联动。
   *
   * 查词只把选中的单词交给欧路唤起（上下文只给 AI），不读回释义；
   * 加生词本 / 写笔记走欧路官方 OpenAPI（Authorization: NIS <token>）。
   */
  eudic: {
    detect(): Promise<EudicInfo>
    open(word: string): Promise<EudicOpenResult>
    /** 唤起欧路的单词复习页（eudic://recite） */
    recite(): Promise<EudicOpenResult>
    /** 读配置；token 只回「有没有配」，永远不回传明文 */
    getConfig(): Promise<EudicConfig>
    saveConfig(input: EudicConfigInput): Promise<EudicConfig>
    /** 验证授权码（不传则验证已保存的那个） */
    verify(token?: string): Promise<EudicVerifyResult>
    /** 加入生词本；按设置决定是否同时写三行笔记 */
    addWord(word: string, context?: string): Promise<EudicAddResult>
  }
  /**
   * 翻页截图用的屏幕截图。只有 Electron 提供；web / iOS 拿不到，
   * 调用方必须自己退回到纯 CSS 纸页动画。
   */
  reader?: {
    capturePage(rect: CaptureRect): Promise<Uint8Array | null>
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
  /**
   * 朗读。
   *
   * 桌面版走 Edge / Azure 的神经网络音色；浏览器和 iOS 没有自定义 WebSocket 与
   * 主进程代理，退化成系统语音。Key 只进主进程的加密文件，界面永远看不到明文。
   */
  tts: {
    getConfig(): Promise<TtsConfig>
    saveConfig(input: TtsConfigInput): Promise<TtsConfig>
    test(): Promise<TtsTestResult>
    /** 选中/弹菜单时先合成到本地缓存，点「朗读」就不用等 */
    prepare(text: string, unit: SelectionUnit): Promise<TtsPrepareResult>
    speak(text: string, unit: SelectionUnit): Promise<TtsSpeakResult>
    cache(): Promise<TtsCacheInfo>
    clearCache(): Promise<TtsCacheInfo>
  }
  /**
   * 备份 / 恢复（Windows 桌面版）。
   *
   * targetPath / 传路径的重载只给冒烟测试用：正常入口一律走主进程的
   * 系统保存 / 打开对话框，渲染层拿不到任意写盘能力。
   */
  backup: {
    /** 弹保存对话框 → 打包；取消返回 { canceled: true } */
    create(targetPath?: string): Promise<BackupCreateResult>
    /** 弹打开对话框 → 只读 manifest 做预览与兼容性检查；取消返回 { canceled: true } */
    inspect(path?: string): Promise<BackupInspectResult>
    /** 用户二次确认后真正覆盖恢复；失败不动现场数据 */
    restore(path: string): Promise<BackupRestoreOutcome>
  }
  /**
   * 高亮 / 笔记。
   *
   * 锚点存 CFI + quote + prefix/suffix：CFI 负责精确定位，quote 负责校验与
   * 重排后的恢复（章内模糊搜索），prefix/suffix 帮忙在同文多处时选对那一段。
   * 渲染走 CSS Custom Highlight，不改书页 DOM。
   */
  highlights: {
    list(bookId: string): Promise<Highlight[]>
    create(input: HighlightInput): Promise<Highlight>
    /** 编辑笔记 / 改颜色 / 恢复后回写锚点 */
    update(id: string, patch: HighlightPatch): Promise<Highlight>
    remove(id: string): Promise<void>
    /** 导出 JSON / CSV / Markdown；targetPath 只给冒烟测试用 */
    exportFile(
      bookId: string,
      bookTitle: string,
      format: HighlightExportFormat,
      targetPath?: string
    ): Promise<HighlightExportResult>
  }
  /**
   * 书签。
   *
   * 和高亮的区别：书签记的是"读到这里"，一个位置上只有一条，所以只需要
   * 一个位置 CFI（和进度存的同一套）+ 备注 + 颜色，不需要 quote/prefix 校验。
   */
  bookmarks: {
    list(bookId: string): Promise<Bookmark[]>
    create(input: BookmarkInput): Promise<Bookmark>
    /** 改备注 / 换颜色 */
    update(id: string, patch: BookmarkPatch): Promise<Bookmark>
    remove(id: string): Promise<void>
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

/**
 * 翻页动画。两档：
 *   - instant：直接换页，不播动画（默认；最省电，老机器也不卡）
 *   - slide：整屏纸页横向推走，新页在下面就位（平滑）
 * 旧的「仿真」（绕书脊转到 90° 再淡出）已删除：视觉上会「翻到一半就消失」。
 */
export type PageTurnMode = 'instant' | 'slide'

/**
 * 双页显示策略。摊开两页在窄窗口/竖高窗口里会把一页挤成一根细条，
 * 所以默认交给窗口尺寸判断；另外给两个手动档，由用户强制单页或强制双页。
 *   - auto：够宽（>=880px）且偏横时自动摊开，否则单页（默认）
 *   - single：永远单页
 *   - double：够宽（>=880px）就摊开，太窄自动退回单页
 */
export type ReaderSpreadMode = 'auto' | 'single' | 'double'

/** 正文字体：中文/日文字体只用系统自带的，不打包 */
export type ReaderFont = 'serif' | 'sans' | 'kai' | 'fangsong' | 'system'

/** 英文字体：literata 随包内置，其余走系统字体 */
export type LatinFont = 'literata' | 'georgia' | 'palatino' | 'charter' | 'system'

export interface ReaderStyle {
  /** 正文字号，px */
  fontSize: number
  /** 行高倍数 */
  lineHeight: number
  /** 段间距，em。0 表示不覆盖书籍自带的段距 */
  paragraphSpacing: number
  /** 中文/日文字体栈 */
  fontFamily: ReaderFont
  /** 英文（拉丁）字体栈；与 fontFamily 组合成 "拉丁字体, 中文字体" */
  latinFont: LatinFont
  theme: ReaderTheme
  justify: boolean
  flow: ReaderFlow
  /** 翻页动画；旧数据没有这个字段时按 instant 处理（见 sanitizeStyle） */
  pageTurn: PageTurnMode
  /** 一屏一页还是两页；旧数据没有这个字段时按 auto 处理（见 sanitizeStyle） */
  spread: ReaderSpreadMode
  /** 书页左右两侧的翻页键；默认开，旧数据没有这个字段时按开处理 */
  pageButtons: boolean
  /**
   * AI 词义 / 精读弹窗的正文大小，px。与正文字号分开：
   * 弹窗是"看解释"的地方，经常有人把正文调小、解释调大。
   */
  aiFontSize: number
}

/** AI 弹窗正文的字号范围；两端都要夹住，坏数据不能把弹窗撑破 */
export const AI_FONT_SIZE_MIN = 11
export const AI_FONT_SIZE_MAX = 22

export const DEFAULT_READER_STYLE: ReaderStyle = {
  fontSize: 18,
  lineHeight: 1.7,
  paragraphSpacing: 0.6,
  fontFamily: 'serif',
  latinFont: 'literata',
  theme: 'light',
  justify: true,
  flow: 'paginated',
  pageTurn: 'instant',
  spread: 'auto',
  pageButtons: true,
  aiFontSize: 13
}

// ---------------------------------------------------------------- 界面外观

/**
 * 开书 / 合书过场样式。一套样式同时决定开与合：**合书是开书的倒放**
 * （由 reverseClose/buildOpen 实现），所以设置里只需要选一次。
 *
 * 唯一的例外是 paper：它沿用 M9 调好的那条独立合书编舞，不倒放关键帧
 * （纸页落位、封面合上、书脊阴影这些细节倒放会露出替身痕迹）。
 *
 * 当前注册：paper（默认纸页）、ink（墨染）。后续新样式往这里加 id，并在
 * renderer/lib/book-motion.ts 补注册项。注册表在 renderer/lib/book-motion.ts；
 * 这里只维护"有哪些样式"这一份顺序清单（顺序 = 设置页卡片顺序，第一项是默认样式）。
 */
export const BOOK_MOTIONS = ['paper', 'ink', 'dive'] as const

export type BookMotion = (typeof BOOK_MOTIONS)[number]

/**
 * 界面外观设置：开合过场样式 + 全局主题。
 *
 * 主题是全局的（书库、设置、阅读器一起切），和 ReaderStyle.theme 分开：
 * 后者是"这本书的阅读排版"，新书第一次打开时从全局主题继承。
 */
export interface AppearanceSettings {
  motion: BookMotion
  theme: ReaderTheme
  /** 新建笔记的默认显示样式（每条笔记可以在笔记面板里单独覆盖，见 HighlightStyle） */
  noteStyle: HighlightStyle
  /** 新建笔记的默认颜色（六色之一，见 HighlightColor） */
  noteColor: HighlightColor
}

export const DEFAULT_APPEARANCE: AppearanceSettings = {
  motion: 'paper',
  theme: 'light',
  noteStyle: 'underline',
  noteColor: 'amber'
}

/** 三档主题的运行时校验：来自 localStorage / 数据库的值都可能是任意脏数据 */
export function isReaderTheme(value: unknown): value is ReaderTheme {
  return value === 'light' || value === 'sepia' || value === 'dark'
}

export function isBookMotion(value: unknown): value is BookMotion {
  return typeof value === 'string' && (BOOK_MOTIONS as readonly string[]).includes(value)
}

/**
 * 兼容三个版本的外观数据，越新越优先：
 *   1. 当前 `{ motion, theme }`
 *   2. 上一版开合分开 `{ openMotion, closeMotion }`——取 openMotion；缺失时再用 closeMotion
 *   3. 更早开合共用一个值 `{ bookMotion }`
 * 非法 / 已下线的样式（gate、feather、未知值）一律回落到默认纸页，不需要 DB 迁移。
 * 旧版本存过的 `titlebar` 字段直接忽略：标题条固定同纸色（见 main/window-chrome.ts）。
 *
 * 主题是这一轮从 ReaderStyle.theme 提升成全局字段的：老外观数据没有 theme，
 * 用 `legacyTheme`（调用方传 readGlobalStyle().theme）继承，而不是硬切成 light。
 */
export function normalizeAppearance(
  input: unknown,
  legacyTheme: ReaderTheme = 'light'
): AppearanceSettings {
  const raw = (input ?? {}) as {
    motion?: unknown
    openMotion?: unknown
    closeMotion?: unknown
    bookMotion?: unknown
    theme?: unknown
    noteStyle?: unknown
    noteColor?: unknown
  }
  const candidates = [raw.motion, raw.openMotion, raw.closeMotion, raw.bookMotion]
  let motion: BookMotion = DEFAULT_APPEARANCE.motion
  for (const candidate of candidates) {
    if (isBookMotion(candidate)) {
      motion = candidate
      break
    }
  }
  const fallbackTheme: ReaderTheme = isReaderTheme(legacyTheme) ? legacyTheme : 'light'
  return {
    motion,
    theme: isReaderTheme(raw.theme) ? raw.theme : fallbackTheme,
    // 老外观数据没有这两项 → 用默认下划线 + 琥珀色
    noteStyle: isHighlightStyle(raw.noteStyle) ? raw.noteStyle : DEFAULT_APPEARANCE.noteStyle,
    noteColor: isHighlightColor(raw.noteColor) ? raw.noteColor : DEFAULT_APPEARANCE.noteColor
  }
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

// ---------------------------------------------------------------- 划词交互 / 欧路词典

/**
 * 按住哪个键把选区从"词"扩成"整句"。
 * 旧版本这个键选的是整段；取消整段后语义改成整句，字段名一起改，
 * 读取时兼容旧键 paragraphModifier（见 ipc/index.ts 的 sanitizeInteraction）。
 */
export type SelectionModifier = 'Shift' | 'Alt' | 'Control'

export interface InteractionSettings {
  /** 按住它把"词"扩成"整句"（可在设置里换 Shift / Alt / Ctrl） */
  sentenceModifier: SelectionModifier
  /**
   * 是否启用「Ctrl+Shift 选整段」：悬停高亮整段、点左键把整段发给 AI。
   * 默认开；老数据没有这个字段时读成 true（只有显式关掉才失效），
   * 关掉后 Ctrl+Shift 会落回原来的「整句修饰键」行为。
   */
  paragraphSelection: boolean
  /**
   * 不按修饰键、只是把鼠标悬停在词上时，是否也画一层淡淡的底色。
   * 默认开；老数据没有这个字段时读成 true（只有显式关掉才失效）。
   * 关掉后修饰键扩选（整句/整段）的底色不受影响。
   */
  hoverInk: boolean
}

export const DEFAULT_INTERACTION: InteractionSettings = {
  sentenceModifier: 'Shift',
  paragraphSelection: true,
  hoverInk: true
}

/** 本机欧路词典的探测结果；找不到时前端会自动退到剪贴板 */
export interface EudicInfo {
  found: boolean
  exePath: string | null
  /** 系统是否注册了 eudic:// 协议 */
  protocol: boolean
  source: 'exe' | 'protocol' | null
}

export interface EudicOpenResult {
  ok: boolean
  method: 'exe' | 'protocol' | 'clipboard' | 'failed'
  /** 没打开时给用户看的一句话（例如已复制到剪贴板） */
  message?: string
}

/** 欧路生词本分组（id "0" = 默认的「我的生词本」） */
export interface EudicCategory {
  id: string
  language: string
  name: string
}

/**
 * 加词时是否顺便写「我的笔记」：
 *   off       不写
 *   missing   仅在没有笔记时写（默认，避免覆盖用户自己写的内容）
 *   overwrite 覆盖旧笔记（官方行为：图片/语音附件保留）
 */
export type EudicNoteMode = 'off' | 'missing' | 'overwrite'

export interface EudicConfig {
  /** 是否已保存授权码（明文只在主进程） */
  hasToken: boolean
  /** 未验证成功时为空 */
  categories: EudicCategory[]
  categoryId: string
  /** 1..5；0 在欧路里是「删除收藏」的语义，永远不发 */
  star: number
  /** 加入生词本时是否把原句作为 context_line 一并上传（查词永不发送上下文） */
  sendContext: boolean
  noteMode: EudicNoteMode
  /** 是否已配置 AI：没配 AI 就生成不了示意与译文 */
  hasAi: boolean
}

export interface EudicConfigInput {
  /** undefined = 不动原来的授权码；空字符串 = 清除 */
  token?: string
  categoryId?: string
  star?: number
  sendContext?: boolean
  noteMode?: EudicNoteMode
}

export interface EudicVerifyResult {
  ok: boolean
  message: string
  categories: EudicCategory[]
}

export type EudicAddFailCode =
  | 'no_token'
  | 'unauthorized'
  | 'rate_limited'
  | 'network'
  | 'invalid_word'
  | 'server'

export type EudicNoteOutcome =
  | 'written'
  | 'skipped-existing'
  | 'skipped-no-ai'
  | 'failed'
  | 'off'

export interface EudicAddResult {
  ok: boolean
  code?: EudicAddFailCode
  message?: string
  /** 成功时回显分组名，便于 toast 说清加到哪了 */
  categoryName?: string
  /** 笔记这一步的结果；加词成功但笔记失败时 ok 仍为 true */
  note?: EudicNoteOutcome
}

/** 截图用的舞台矩形（CSS 像素，和 getBoundingClientRect 一致） */
export interface CaptureRect {
  x: number
  y: number
  width: number
  height: number
}

/** 全书页数表：只对得上的 key（书 + 排版 + 视口）才用 */
export interface BookPageMap {
  key: string
  /** 每章正文页数，下标与 spine 一致 */
  perSection: number[]
  total: number
}

/** 划词的单位：单词 / 一句话 / 用户自己拖出来的选区 / 整个段落（Ctrl+Shift 手势） */
export type SelectionUnit = 'word' | 'sentence' | 'selection' | 'paragraph'

// ---------------------------------------------------------------- 朗读（TTS）

/**
 * 朗读引擎。
 *
 * - `edge`：复刻 Edge 浏览器「大声朗读」的接口，免 Key、免费，音色就是 Azure Neural；
 *   代价是非官方接口、要联网、微软随时可能改协议。
 * - `azure`：微软官方语音接口，同一批音色；每月 50 万字符免费，超出约 ¥107/百万字符。
 *   要自己申请 Key + 区域，发布给别人时应该用这个。
 */
export type TtsEngine = 'edge' | 'azure'

export interface TtsConfig {
  engine: TtsEngine
  /** 音色短名，例如 en-US-AvaMultilingualNeural；Edge 与 Azure 用同一套名字 */
  voice: string
  /** 用户语速倍率 0.8~1.2；单词/句子还会各自再调整一点 */
  rate: number
  /** Azure 区域，例如 eastasia / eastus */
  azureRegion: string
  /** 只回「有没有配」，永远不回传明文 */
  hasAzureKey: boolean
}

export interface TtsConfigInput {
  engine?: TtsEngine
  voice?: string
  rate?: number
  azureRegion?: string
  /** undefined = 不改；空字符串 = 清除 */
  azureKey?: string
}

/**
 * 一条词边界（逐词高亮用）。
 *
 * 只有 Edge 档能拿到（Azure REST 没有词边界，见 docs/11 D52）。
 * `offsetMs` / `durationMs` 相对**音频开头**，服务端原始单位是 100ns ticks，
 * 主进程已换算成毫秒；`text` 是服务端回传的原文片段，可能把相邻词合成一条
 * （例如 "to St. Louis" / "Nov. 3rd"），渲染层对齐时会拆成多个 Range。
 */
export interface TtsWord {
  offsetMs: number
  durationMs: number
  text: string
}

export interface TtsSpeakResult {
  ok: boolean
  /** cache = 命中本地缓存；network = 现场合成；system = 系统语音兜底（浏览器/iOS） */
  source?: 'cache' | 'network' | 'system'
  /** 从调用到拿到音频的毫秒数（含排队） */
  ms?: number
  /** mp3 的 base64，直接塞进 <audio> 的 data: URL */
  data?: string
  /** 逐词时间轴；null / undefined = 这档引擎没有（Azure），渲染层降级整句 */
  words?: TtsWord[] | null
  /** 这次实际用的引擎：TtsBar 据此显示「逐词」还是「整句」 */
  engine?: TtsEngine
  error?: string
}

export interface TtsPrepareResult {
  ok: boolean
  hit: boolean
  ms: number
  /** 预取到的音频是否带逐词时间轴（渲染层据此决定要不要提前切词） */
  hasWords?: boolean
  error?: string
}

export interface TtsTestResult {
  ok: boolean
  message: string
  engine: TtsEngine
}

export interface TtsCacheInfo {
  files: number
  bytes: number
}

// ---------------------------------------------------------------- 备份 / 恢复

/** 备份清单里的一个文件；path 相对数据目录，POSIX 分隔符 */
export interface BackupFileEntry {
  path: string
  size: number
  sha256: string
}

/** 备份 zip 里的 manifest.json */
export interface BackupManifest {
  kind: 'ayreader-backup'
  /** 生成备份时数据库的 PRAGMA user_version；比当前程序高就拒绝恢复 */
  schemaVersion: number
  appVersion: string
  deviceId: string
  createdAt: string
  files: BackupFileEntry[]
}

export interface BackupPreview {
  path: string
  /** 备份 zip 本身的字节数 */
  bytes: number
  manifest: BackupManifest
  bookCount: number
  coverCount: number
  libraryBytes: number
  /** 给人看的提醒（旧版本自动迁移、来自另一台设备等） */
  warnings: string[]
}

export interface BackupCreateResult {
  canceled: boolean
  path?: string
  bytes?: number
  fileCount?: number
  createdAt?: string
  error?: string
}

export interface BackupInspectResult {
  canceled: boolean
  preview?: BackupPreview
  error?: string
}

export interface BackupRestoreOutcome {
  ok: boolean
  error?: string
  result?: {
    schemaVersion: number
    appVersion: string
    deviceId: string
    createdAt: string
    restoredFiles: number
    /** 恢复前当前数据库的安全快照（绝对路径） */
    safetyBackup: string
    /** 旧版本备份恢复时被自动迁移的版本号；没迁移就没有这个字段 */
    migratedFrom?: number
  }
}

// ---------------------------------------------------------------- 高亮 / 笔记

/** 纯高亮，或"高亮 + 笔记" */
export type HighlightKind = 'highlight' | 'note'

/**
 * 笔记的显示样式：下划线（默认）/ 铺底色 / 波浪线 / 虚线下划线。
 *
 * 为什么只做固定档位：`::highlight()` 的样式只能来自预生成的 CSS 名字，
 * 任意色值/任意样式要往书页 iframe 动态注入样式表，代价大而且三档主题下的
 * 对比度没法保证。四个档位 × 六色 × 五层重叠已经在 style.ts 里预生成。
 */
export const HIGHLIGHT_STYLES = ['underline', 'background', 'wavy', 'dashed'] as const
export type HighlightStyle = (typeof HIGHLIGHT_STYLES)[number]

/** 颜色是固定的几档，方便 CSS 里预置 ::highlight 样式（书签色点共用这套色） */
export const HIGHLIGHT_COLORS = ['amber', 'green', 'blue', 'pink', 'purple', 'gray'] as const
export type HighlightColor = (typeof HIGHLIGHT_COLORS)[number]

/** 来自 DB / localStorage / IPC 的样式值一律过这里收口 */
export function isHighlightStyle(value: unknown): value is HighlightStyle {
  return typeof value === 'string' && (HIGHLIGHT_STYLES as readonly string[]).includes(value)
}

/** 来自 DB / localStorage / IPC 的颜色值一律过这里收口 */
export function isHighlightColor(value: unknown): value is HighlightColor {
  return typeof value === 'string' && (HIGHLIGHT_COLORS as readonly string[]).includes(value)
}

export interface Highlight {
  id: string
  bookId: string
  kind: HighlightKind
  color: HighlightColor
  /** 笔记的显示样式（纯高亮忽略此字段）；老数据迁移后统一是 underline */
  style: HighlightStyle
  /** 起点 / 终点的 EPUB CFI（都是 collapsed range 生成的 point CFI） */
  cfiStart: string
  cfiEnd: string
  /** 归一化后的选中文字；重排后用它校验 CFI 有没有漂 */
  quote: string
  /** 选区前后各一小段正文，同文多处时用来挑对位置 */
  prefix: string
  suffix: string
  note: string
  /** 章节在 spine 里的下标与当时的目录标题（面板按章分组 / 跳转用） */
  chapterIndex: number
  chapterLabel: string
  createdAt: number
  updatedAt: number
}

export interface HighlightInput {
  bookId: string
  kind: HighlightKind
  color: HighlightColor
  /** 不传 = underline（老调用方 / 纯高亮） */
  style?: HighlightStyle
  cfiStart: string
  cfiEnd: string
  quote: string
  prefix: string
  suffix: string
  note?: string
  chapterIndex: number
  chapterLabel: string
}

/** 编辑笔记 / 改颜色 / 恢复锚点后回写 CFI */
export interface HighlightPatch {
  kind?: HighlightKind
  color?: HighlightColor
  style?: HighlightStyle
  note?: string
  cfiStart?: string
  cfiEnd?: string
  chapterIndex?: number
  chapterLabel?: string
}

export type HighlightExportFormat = 'json' | 'csv' | 'markdown'

export interface HighlightExportResult {
  canceled: boolean
  path?: string
  bytes?: number
  error?: string
}

// ---------------------------------------------------------------- 书签

/** 书签只有备注和颜色可以改，颜色沿用高亮那四档（书签点也画成同样的色点） */
export type BookmarkColor = HighlightColor

export interface Bookmark {
  id: string
  bookId: string
  /**
   * 位置 CFI：和阅读进度存的是同一个东西（`relocate` 事件里的 `cfi`），
   * 跳转走 `view.goTo`，重排后由 foliate 自己按 CFI 重新算页。
   */
  cfi: string
  /** 0..1 全书进度：列表排序、显示百分比都用它（比解析 CFI 便宜也更稳） */
  fraction: number
  chapterIndex: number
  chapterLabel: string
  /** 建书签时从那一页开头抓的一小段正文，没有备注时列表里当摘要用 */
  excerpt: string
  note: string
  color: BookmarkColor
  createdAt: number
  updatedAt: number
}

export interface BookmarkInput {
  bookId: string
  cfi: string
  fraction: number
  chapterIndex: number
  chapterLabel: string
  excerpt?: string
  note?: string
  color?: BookmarkColor
}

export interface BookmarkPatch {
  note?: string
  color?: BookmarkColor
  cfi?: string
  fraction?: number
  chapterIndex?: number
  chapterLabel?: string
}
