/**
 * core/ 是平台无关层：不 import electron，也不 import node: 内置模块。
 * 这里定义主进程、预加载、渲染进程共用的类型契约。
 */

import type { ShortcutMap } from './shortcuts'
import type { ReviewOrder } from './srs/queue'
import type { CompanionDockSide, CompanionResizeDir, ScreenRect } from './companion'
import type { PanelHistoryNavInfo } from './panel-history'

export type { ReviewOrder } from './srs/queue'
export type { CompanionDockSide, CompanionResizeDir, ScreenRect } from './companion'
export type { PanelHistoryNavInfo } from './panel-history'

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
     * 浏览器预览没有系统窗口按钮，实现为空。
     */
    setTitleBarTone(tone: 'light' | 'dark'): Promise<void>
    /**
     * 渲染进程的未捕获错误转发到主进程写盘（electron-log）。
     * 浏览器预览没有主进程，实现为空；只用于排障，不保证送达。
     */
    logError(message: string): void
    /** 版本与运行环境摘要（「关于」页展示） */
    getInfo(): Promise<AppInfo>
    /** 用系统资源管理器打开数据目录 / 日志目录 */
    openDataDir(): Promise<void>
    openLogsDir(): Promise<void>
    /** 用系统浏览器打开外部 https/http 链接 */
    openExternal(url: string): Promise<void>
    /** 获取与监听操作系统深浅色（用于「跟随系统深浅色」主题） */
    getSystemTheme(): Promise<SystemTheme>
    onSystemThemeChange(listener: (theme: SystemTheme) => void): () => void
    /** F11 沉浸全屏控制与状态订阅 */
    isFullScreen(): Promise<boolean>
    setFullScreen(flag: boolean): Promise<boolean>
    toggleFullScreen(): Promise<boolean>
    onFullScreenChange(listener: (fullScreen: boolean) => void): () => void
    /** 朗读期间防息屏/防休眠开关（Electron powerSaveBlocker） */
    setKeepAwake(active: boolean): void
    /** 告诉主进程当前是否有未保存编辑或进行中的导入任务，关闭窗口前弹出确认 */
    setCloseGuard(reason: string | null): void
    /** 订阅主进程转发的鼠标前进/后退侧键命令（Windows app-command） */
    onNavCommand(listener: (dir: 'back' | 'forward') => void): () => void
    /** 启动参数 / 文件关联 / Windows Jump List 待处理意图 */
    consumeLaunchIntents(): Promise<LaunchIntent[]>
    onLaunchIntent(listener: (intent: LaunchIntent) => void): () => void
    /** 本地磁盘存储与可重建缓存占用统计、清理 */
    getStorageStats(): Promise<AppStorageStats>
    clearCache(target: AppCacheTarget): Promise<AppStorageStats>
    /** 手动检查 GitHub Releases 最新版本 */
    checkUpdate(): Promise<AppUpdateCheckResult>
    /** 导出脱敏诊断日志包（含 main.log 与环境信息，绝不含 API Key 与书文件） */
    exportDiagnostics(): Promise<DiagnosticsExportResult>
  }
  books: {
    list(): Promise<Book[]>
    /** 接收文件字节而非路径：拖拽和文件选择框都走同一条路 */
    import(name: string, bytes: Uint8Array): Promise<ImportResult>
    read(id: string): Promise<Uint8Array>
    getCover(id: string): Promise<CoverBytes | null>
    saveMeta(id: string, meta: BookMeta, cover: CoverBytes | null): Promise<void>
    touch(id: string): Promise<void>
    reorder(orderedIds: string[]): Promise<void>
    remove(id: string): Promise<void>
    /** 书籍详情：元数据 + 高亮/笔记计数 + 阅读时长累计与按天明细 */
    detail(id: string): Promise<BookDetailInfo | null>
    /** 单本导出为 Markdown（弹出系统保存对话框；targetPath 只给冒烟测试用） */
    exportMarkdown(
      bookId: string,
      options: BookExportOptions,
      targetPath?: string
    ): Promise<BookExportSingleResult>
    /** 批量导出多本为 Markdown（弹出系统文件夹选择对话框，每本一个文件；targetDir 只给冒烟测试用） */
    exportBatchMarkdown(
      bookIds: string[],
      options: BookExportOptions,
      targetDir?: string
    ): Promise<BookExportBatchResult>
    /** 列出所有书架分组 */
    groups(): Promise<BookGroup[]>
    /** 新建分组，可选同时把指定书籍移入 */
    createGroup(name: string, bookIds?: string[]): Promise<BookGroup>
    /** 重命名分组 */
    renameGroup(groupId: string, name: string): Promise<BookGroup>
    /** 解散分组（只清除关联，绝不删除里面的书） */
    deleteGroup(groupId: string): Promise<void>
    /** 把一批书移入指定分组（groupId 为 null 表示移出分组） */
    setGroup(bookIds: string[], groupId: string | null): Promise<void>
    /** 预置书后台补种完成通知（冷启动时首屏先绘，补种完毕后触发刷新） */
    onSeeded?(listener: () => void): () => void
  }
  /** 阅读时长：分段记录（跨零点整段算开始那天）与按书查询 */
  readingTime: {
    record(input: ReadingSessionInput): Promise<void>
    /** 窗口卸载/关闭前的非阻塞补写（主进程走 ipcMain.on） */
    flush(input: ReadingSessionInput): void
    getBookStats(bookId: string): Promise<BookReadingStats>
    /** 某天按小时分桶的阅读秒数（24 项，0 点在前；跨零点溢出并入 23 点那一格） */
    getDayHours(bookId: string, day: string): Promise<number[]>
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
   * 本地词库与离线发音词包（D88 起查词只走这一条通道，欧路整合已删）。
   *
   * 词库：`resources/dict/dict_v*.db`，只读查询；词包：`resources/dict-audio/*.db`，
   * 按词取预生成音频。两者都缺（浏览器预览 / 未随包）时返回 available: false。
   */
  dict: {
    /** 查本地词库（resources/dict/dict_v*.db）；浏览器版返回 available: false */
    lookup(word: string): Promise<DictLookupResult>
    /** 词库元信息：是否可用、版本、词条数。界面据此决定要不要显示「查词（本地）」 */
    stats(): Promise<DictStats>
    /** 离线词包发音（resources/dict-audio/dict_audio_v*.db）；浏览器/缺包返回 ok: false */
    audio(word: string): Promise<DictAudioResult>
    /** 词包元信息：版本、词数、体积、音色；缺包返回 available: false */
    audioStats(): Promise<DictAudioStats>
    /** 词包 LICENSE 全文（设置页展示） */
    audioLicense(): Promise<string>
    /** 发音模式：包优先 / 仅包 / 仅 TTS */
    getAudioPref(): Promise<DictAudioMode>
    setAudioPref(mode: DictAudioMode): Promise<DictAudioMode>
  },
  /**
   * 翻页截图用的屏幕截图。只有 Electron 提供；web 拿不到，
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
   * 免费句子翻译（中国境内直连，免 Key）。
   * 默认开启：安装后无需填写 AI API Key，按住快捷键+鼠标左键即可一键翻译整句。
   */
  translate: {
    getConfig(): Promise<FreeTranslateConfig>
    saveConfig(input: Partial<FreeTranslateConfig>): Promise<FreeTranslateConfig>
    test(): Promise<AiTestResult>
    sentence(req: TranslateSentenceRequest): Promise<TranslateSentenceResult>
  }
  /**
   * 朗读。
   *
   * 桌面版走 Edge 神经网络音色；浏览器没有自定义 WebSocket 与
   * 主进程代理，退化成系统语音。
   */
  tts: {
    getConfig(): Promise<TtsConfig>
    saveConfig(input: TtsConfigInput): Promise<TtsConfig>
    test(): Promise<TtsTestResult>
    /** 选中/弹菜单时先合成到本地缓存，点「朗读」就不用等 */
    prepare(text: string, unit: SelectionUnit): Promise<TtsPrepareResult>
    speak(text: string, unit: SelectionUnit): Promise<TtsSpeakResult>
    /** 设置页「试听」：用当前引擎 + 指定音色读一句样例，不进缓存、不改配置 */
    preview(voice?: string): Promise<TtsPreviewResult>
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
    /** 自动定期备份与提醒配置 */
    getAutoConfig(): Promise<AutoBackupConfig>
    saveAutoConfig(patch: Partial<AutoBackupConfig>): Promise<AutoBackupConfig>
    pickAutoDir(): Promise<{ canceled: boolean; dir?: string }>
    openAutoDir(): Promise<void>
    runAutoNow(): Promise<AutoBackupRunResult>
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
  /**
   * 复习系统（docs/15 P0–P5）。
   *
   * 建卡是用户的主动选择（划词菜单「加入复习」），复习是阅读的回声。
   * 评分映射在 core/srs/grade.ts，FSRS 调度在主进程（core/srs/schedule.ts 封装 ts-fsrs）。
   */
  review: {
    /** 建卡；同书同词已收过时 created=false 并给 existingId（§8.1） */
    create(input: CardCreateInput): Promise<CardCreateResult>
    /** 同书同词重复加入：更新语境，保留 cards_srs 进度（§8.1） */
    updateContext(cardId: string, patch: CardContextPatch): Promise<ReviewCard | null>
    /** 今日队列：主队列按预算截断，精读队列独立（§8.2） */
    queue(budgetMinutes?: number): Promise<ReviewQueueSnapshot>
    /** 切换并保存复习队列的出词顺序（加入时间 / 随机 / 字母表 / 到期优先） */
    setOrder(order: ReviewOrder): Promise<ReviewOrder>
    /** 评分一次（主队列 1..3 / 句子卡 1..2），内部走 resolveGrade → FSRS/阶梯 */
    grade(input: ReviewGradeInput): Promise<ReviewGradeResult>
    /** 撤销上一张评分（§6 ←） */
    undo(cardId: string): Promise<ReviewGradeResult>
    /** 手动毕业（§8.3「已掌握」按钮，必须有） */
    master(cardId: string, mastered: boolean): Promise<void>
    /** 批量标记已掌握 / 恢复复习 */
    masterBatch(cardIds: string[], mastered: boolean): Promise<CardBatchResult>
    /** 编辑卡片内容（词条 / 句中释义 / 原句 / 整句翻译），保留复习进度 */
    updateCard(cardId: string, patch: CardEditInput): Promise<CardEditResult>
    /** 为缺少整句翻译的卡片自动调用 API 大模型生成并落库 */
    generateTranslation(cardId: string, context?: string): Promise<CardTranslationResult>
    /** 删除卡片（支持单张或批量，级联清理调度与复习流水） */
    removeCards(cardIds: string[]): Promise<CardBatchResult>
    /** 删除指定分组下符合当前筛选条件的全部卡片 */
    removeGroup(query: CardGroupRemoveInput): Promise<CardBatchResult>
    /** 重置卡片复习进度（回到新卡状态，保留卡片内容） */
    resetProgress(cardIds: string[]): Promise<CardBatchResult>
    stats(): Promise<ReviewStats>
    /** §8.4 再遇见加成：翻到含该词/词组的句子 → stability × 1.1（每卡每天最多一次）；返回本次加成数与命中的在学词形（含多词词组） */
    encounter(lemmas: string[], pageText?: string): Promise<EncounterResult>
    /** 「全部卡片」总览：按书 / 加入日期 / 到期日期分组，可搜索与筛选 */
    catalog(query: CardCatalogQuery): Promise<CardCatalogResult>
    /** 从「全部卡片」某个分组或搜索结果拉取完整复习队列 */
    groupQueue(query: CardGroupSessionQuery): Promise<CardGroupSessionResult>
    /** 独立导出复习卡片（CSV / TSV / Markdown） */
    exportCards(input: ReviewExportInput, targetPath?: string): Promise<ReviewExportResult>
  }
  /**
   * 伴读独立窗口（桌面版）：查词 / AI 翻译 / 普通机翻共用一个外部独立小窗，
   * 支持拖出主窗口外、磁吸到主窗口左右边缘（跟随主窗移动/缩放）、固定到屏幕置顶，
   * 以及从窗内拖出 / 从外窗拖回无缝切换。
   */
  companion: {
    /** 当前运行壳是否支持独立伴读窗（Electron 为 true，浏览器预览为 false） */
    isSupported(): boolean
    /** 打开（或更新）独立伴读窗，传入当前面板载荷与可选起始位置 */
    open(payload: CompanionPayload, options?: CompanionOpenOptions): Promise<CompanionWindowState>
    /** 仅更新独立伴读窗中正在展示的内容（窗口未打开时忽略） */
    sync(payload: CompanionPayload): Promise<void>
    /** 关闭并隐藏独立伴读窗 */
    close(): Promise<void>
    /** 切换吸附到主窗口左/右边缘或解除吸附 */
    setDockSide(side: CompanionDockSide): Promise<CompanionWindowState>
    /** 切换固定到屏幕（始终置顶，不随主窗口移动但可自由拖动） */
    setPinnedToScreen(pinned: boolean): Promise<CompanionWindowState>
    /** 主窗口内按住顶栏拖出边界时，启动实时撕出跟踪 */
    startDragOut(
      payload: CompanionPayload,
      anchor: { offsetX: number; offsetY: number; width: number; height: number }
    ): Promise<void>
    /** 拖出主窗口边界期间的每帧坐标同步（主进程按系统 DIP 光标坐标移动外窗） */
    stepDragOut(): void
    /** 结束拖出：commit=true 确认独立在外窗，false 取消并隐藏外窗 */
    endDragOut(commit: boolean): Promise<CompanionWindowState>
    /** 外窗顶栏自定义拖拽开始/跟手/结束 */
    startWindowDrag(): Promise<void>
    stepWindowDrag(): void
    endWindowDrag(): Promise<CompanionWindowState>
    /** 外窗四边八角缩放开始/跟手/结束 */
    startWindowResize(dir: CompanionResizeDir): Promise<void>
    stepWindowResize(): void
    endWindowResize(): Promise<CompanionWindowState>
    /** 外窗向主阅读器回传用户操作（关闭、收回、改字号、加入复习、跳转等） */
    dispatchAction(action: CompanionAction): void
    /** 外窗就绪后拉取当前最新载荷与窗口状态 */
    getSnapshot(): Promise<{ payload: CompanionPayload | null; state: CompanionWindowState }>
    /** 订阅主进程广播的伴读窗状态变化（主窗与外窗都可订阅） */
    onStateChange(listener: (state: CompanionWindowState) => void): () => void
    /** 外窗订阅主窗口推送的最新展示载荷 */
    onPayloadChange(listener: (payload: CompanionPayload | null) => void): () => void
    /** 主窗口向独立伴读窗发送快捷指令（如全局单词/整句发音快捷键透传） */
    sendCommand(command: CompanionCommand): void
    /** 外窗订阅主窗口发来的快捷指令 */
    onCommand(listener: (command: CompanionCommand) => void): () => void
    /** 主窗口订阅外窗发来的交互动作 */
    onAction(listener: (action: CompanionAction) => void): () => void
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
  /** 书架自定义排序序号；未手动排过序时为 null */
  sortOrder?: number | null
  /** 所属书架分组 id；未分组时为 null */
  groupId?: string | null
}

export interface BookGroup {
  id: string
  name: string
  /** 自定义分组顺序；未排序时为 null */
  sortOrder: number | null
  createdAt: number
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
 * 翻页动画。三档：
 *   - instant：直接换页，不播动画
 *   - slide：整屏纸页横向推走，新页在下面就位（平滑）
 *   - curl：真纸面弯曲变形翻页，支持拖拽跟手与点击触发，带正反纸面与阴影（默认）
 */
export type PageTurnMode = 'instant' | 'slide' | 'curl'

/**
 * 双页显示策略。摊开两页在窄窗口/竖高窗口里会把一页挤成一根细条，
 * 所以默认交给窗口尺寸判断；另外给两个手动档，由用户强制单页或强制双页。
 *   - auto：够宽（>=880px）且偏横时自动摊开，否则单页（默认）
 *   - single：永远单页
 *   - double：够宽（>=980px）就摊开，太窄自动退回单页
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
  /** 查词弹窗的基准字号，px，每本书独立保存 */
  dictFontSize: number
}

/** AI 弹窗正文的字号范围；两端都要夹住，坏数据不能把弹窗撑破 */
export const AI_FONT_SIZE_MIN = 11
export const AI_FONT_SIZE_MAX = 22

/** 查词弹窗的字号范围 */
export const DICT_FONT_SIZE_MIN = 11
export const DICT_FONT_SIZE_MAX = 22

export const DEFAULT_READER_STYLE: ReaderStyle = {
  fontSize: 18,
  lineHeight: 1.7,
  paragraphSpacing: 0.6,
  fontFamily: 'serif',
  latinFont: 'literata',
  theme: 'light',
  justify: true,
  flow: 'paginated',
  pageTurn: 'curl',
  spread: 'auto',
  pageButtons: true,
  aiFontSize: 13,
  dictFontSize: 14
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
 * 复习进入新卡片时的默认自动朗读方式（三档调节）：
 * - 'sentence'：默认朗读原句（无原句的纯裸词卡回落朗读单词）
 * - 'word'：默认朗读单词 / 词组
 * - 'off'：关闭自动朗读，仅在按键或点击喇叭按钮时播放
 */
export const REVIEW_AUTO_PLAY_MODES = ['sentence', 'word', 'off'] as const
export type ReviewAutoPlayMode = (typeof REVIEW_AUTO_PLAY_MODES)[number]

export function isReviewAutoPlayMode(value: unknown): value is ReviewAutoPlayMode {
  return value === 'sentence' || value === 'word' || value === 'off'
}

/**
 * 界面外观设置：开合过场样式 + 全局主题。
 *
 * 主题是全局的（书库、设置、阅读器一起切），和 ReaderStyle.theme 分开：
 * 后者是"这本书的阅读排版"，新书第一次打开时从全局主题继承。
 */
export interface AppearanceSettings {
  motion: BookMotion
  theme: ReaderTheme
  /** 主题是否跟随操作系统深浅色（开启后系统深色自动切夜间、浅色切纸白） */
  followSystemTheme: boolean
  /** 启动时自动恢复上次关闭前正在阅读的那本书（默认开启；回书库后再关闭则停在书库） */
  reopenLastBook: boolean
  /** 新建笔记的默认显示样式（每条笔记可以在笔记面板里单独覆盖，见 HighlightStyle） */
  noteStyle: HighlightStyle
  /** 新建笔记的默认颜色（六色之一，见 HighlightColor） */
  noteColor: HighlightColor
  /** 查词卡片鼠标悬停时的 3D 悬浮倾斜效果（默认关闭） */
  dictCardTilt: boolean
  /** 书库卡片鼠标悬停时的上浮与扫光效果（默认打开） */
  libraryCardFloat: boolean
  /** 阅读中查词弹出释义卡片后自动播放单词音频（默认打开） */
  dictAutoPlay: boolean
  /** 复习进入新卡片时的默认自动朗读方式：sentence（默认读原句）/ word（读单词）/ off（关闭） */
  reviewAutoPlay: ReviewAutoPlayMode
  /**
   * 大屏右侧固定分栏（Pin）：把查词 / AI / 笔记固定到右侧一栏，连续翻页或
   * 点词时原地刷新右侧内容，不遮挡正文。
   * 默认关闭；窗口不够宽（< 1200px）时即使打开也退回原来的浮层。
   */
  pinPanels: boolean
}

export const DEFAULT_APPEARANCE: AppearanceSettings = {
  motion: 'paper',
  theme: 'light',
  followSystemTheme: false,
  reopenLastBook: true,
  noteStyle: 'underline',
  noteColor: 'amber',
  dictCardTilt: false,
  libraryCardFloat: true,
  dictAutoPlay: true,
  reviewAutoPlay: 'sentence',
  pinPanels: false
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
    followSystemTheme?: unknown
    reopenLastBook?: unknown
    noteStyle?: unknown
    noteColor?: unknown
    dictCardTilt?: unknown
    libraryCardFloat?: unknown
    dictAutoPlay?: unknown
    reviewAutoPlay?: unknown
    reviewAutoPlayWord?: unknown
    pinPanels?: unknown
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
  const reviewAutoPlay: ReviewAutoPlayMode = isReviewAutoPlayMode(raw.reviewAutoPlay)
    ? raw.reviewAutoPlay
    : raw.reviewAutoPlayWord === false
      ? 'off'
      : DEFAULT_APPEARANCE.reviewAutoPlay
  return {
    motion,
    theme: isReaderTheme(raw.theme) ? raw.theme : fallbackTheme,
    followSystemTheme: raw.followSystemTheme === true,
    reopenLastBook: raw.reopenLastBook !== false,
    // 老外观数据没有这两项 → 用默认下划线 + 琥珀色
    noteStyle: isHighlightStyle(raw.noteStyle) ? raw.noteStyle : DEFAULT_APPEARANCE.noteStyle,
    noteColor: isHighlightColor(raw.noteColor) ? raw.noteColor : DEFAULT_APPEARANCE.noteColor,
    dictCardTilt: raw.dictCardTilt === true,
    libraryCardFloat: raw.libraryCardFloat !== false,
    dictAutoPlay: raw.dictAutoPlay !== false,
    reviewAutoPlay,
    // 老外观数据没有 pinPanels → 默认关（大屏分栏是显式选择，不自动替用户开）
    pinPanels: raw.pinPanels === true
  }
}

// ---------------------------------------------------------------- AI

/** 支持在设置里自定义的 AI 精读系统提示词类型 */
export type AiPromptKind = 'explain' | 'word' | 'backbone'

/**
 * 用户自定义系统提示词覆盖表。
 * 空字符串表示「使用内置默认模板」——这样未来升级默认模板时未自定义的用户会自动获得新版。
 */
export interface AiPromptOverrides {
  /** 整句 / 段落精读 */
  explain: string
  /** 单词语境解释 */
  word: string
  /** 拆分句子主干 */
  backbone: string
}

export const DEFAULT_AI_PROMPTS: AiPromptOverrides = {
  explain: '',
  word: '',
  backbone: ''
}

/** 读给界面的配置：Key 只暴露"有没有"，绝不返回明文 */
export interface AiConfig {
  baseUrl: string
  model: string
  hasKey: boolean
  /** true = 允许模型思考（更慢、更贵，但有时更准）；默认 false */
  thinking: boolean
  /** 用户自定义的 AI 精读提示词（各项为空字符串表示使用内置默认） */
  prompts: AiPromptOverrides
}

/** 保存配置时可以向 apiKey 传新值；留空表示"保持原 Key 不变"；prompts 不传则保持现有提示词不变 */
export interface AiConfigInput {
  baseUrl: string
  model: string
  apiKey?: string
  thinking: boolean
  prompts?: Partial<AiPromptOverrides>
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
  /** 仅探测本地缓存：命中直接返回，未命中不发起网络请求也不报缺 Key */
  cacheOnly?: boolean
  /**
   * 追问（1–2 轮）：在同一张解释卡片里接着问，带上此前的问答历史，
   * 模型才知道「它 / 这个时态 / 换成那个词」指的是什么。不传 = 首次解释。
   */
  followUp?: {
    history: Array<{ role: 'user' | 'assistant'; content: string }>
    question: string
  }
  /** 快捷指令：backbone = 只拆句子主干（主谓宾 + 修饰关系），不再整段翻译 */
  instruction?: 'backbone'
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

/**
 * 默认服务商：腾讯云 TokenHub 的 OpenAI 兼容「通用」网关——
 * 一个 Key、一个地址可调混元系与多家第三方模型，换模型只改 model 参数。
 * 按量计费（在线推理）就是下面这个地址；Token Plan 订阅（sk-tp- 开头的 Key）
 * 用 https://tokenhub.tencentmaas.com/plan/v3，协议一致。
 * 注意：api.hunyuan.cloud.tencent.com 是混元直连，认混元控制台的 Key，
 * TokenHub 的 Key 在那边会 401（两套密钥体系，实测踩过）。
 */
export const DEFAULT_AI_BASE_URL = 'https://tokenhub.tencentmaas.com/v1'
export const DEFAULT_AI_MODEL = 'hy4-flash'

/**
 * 历史默认值当"没配置过"处理：换默认服务商时自动跟着升级，
 * 用户显式填过的值（和历史默认不一样的）原样保留。主进程设置表和 WebView
 * localStorage 两条存取路径都走这里，行为一致。目前认两组：
 *   - DeepSeek 时期：api.deepseek.com + deepseek-flash
 *   - 短命的错误默认：api.hunyuan.cloud.tencent.com/v1 + hy4-flash
 *     （混元直连端点配 TokenHub 的 Key 会 401，这组默认只活了不到一天）
 */
export function normalizeAiConfig(
  saved: Omit<AiConfig, 'hasKey' | 'prompts'> & { prompts?: Partial<AiPromptOverrides> | null }
): Omit<AiConfig, 'hasKey'> {
  const legacyDefaults = [
    { baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash' },
    { baseUrl: 'https://api.hunyuan.cloud.tencent.com/v1', model: 'hy4-flash' }
  ]
  const isLegacyDefault = legacyDefaults.some(
    (legacy) => saved.baseUrl === legacy.baseUrl && saved.model === legacy.model
  )
  const rawPrompts = saved.prompts ?? {}
  const prompts: AiPromptOverrides = {
    explain: typeof rawPrompts.explain === 'string' ? rawPrompts.explain : '',
    word: typeof rawPrompts.word === 'string' ? rawPrompts.word : '',
    backbone: typeof rawPrompts.backbone === 'string' ? rawPrompts.backbone : ''
  }
  return isLegacyDefault
    ? { ...saved, baseUrl: DEFAULT_AI_BASE_URL, model: DEFAULT_AI_MODEL, prompts }
    : { ...saved, prompts }
}

// ---------------------------------------------------------------- 免费句子翻译（免 Key · 国内直连）

export const FREE_TRANSLATE_PROVIDERS = ['auto', 'bing', 'youdao'] as const
export type FreeTranslateProvider = (typeof FREE_TRANSLATE_PROVIDERS)[number]

export function isFreeTranslateProvider(value: unknown): value is FreeTranslateProvider {
  return (
    typeof value === 'string' && (FREE_TRANSLATE_PROVIDERS as readonly string[]).includes(value)
  )
}

export interface FreeTranslateConfig {
  /** 是否启用免 Key 免费句子翻译（默认开启） */
  enabled: boolean
  /** 优先翻译引擎：auto = 微软必应（国内）优先、有道兜底；bing = 微软必应（国内）；youdao = 网易有道 */
  provider: FreeTranslateProvider
  /**
   * 当用户同时配置了可选 AI API Key 时，按住整句快捷键+左键是否仍优先走免费句子翻译：
   *   - false（默认）：未配 AI Key 时走免费翻译；已配 AI Key 时走 AI 精读
   *   - true：始终优先走免费句子翻译
   */
  preferOverAi: boolean
}

export const DEFAULT_FREE_TRANSLATE: FreeTranslateConfig = {
  enabled: true,
  provider: 'auto',
  preferOverAi: false
}

export function normalizeFreeTranslateConfig(input: unknown): FreeTranslateConfig {
  const raw = (input ?? {}) as Partial<FreeTranslateConfig>
  return {
    enabled: raw.enabled !== false,
    provider: isFreeTranslateProvider(raw.provider) ? raw.provider : DEFAULT_FREE_TRANSLATE.provider,
    preferOverAi: raw.preferOverAi === true
  }
}

export interface TranslateSentenceRequest {
  text: string
  bookId?: string | null
  cfi?: string | null
  /** 跳过本地缓存，强制重新请求 */
  bypassCache?: boolean
}

export interface TranslateSentenceResult {
  ok: boolean
  translation: string
  provider: 'bing' | 'youdao'
  providerLabel: string
  fromCache: boolean
  latencyMs?: number
  message?: string
}

// ---------------------------------------------------------------- 划词交互

/**
 * 按住哪个键把选区从"词"扩成"整句"。
 * 旧版本这个键选的是整段；取消整段后语义改成整句，字段名一起改，
 * 读取时兼容旧键 paragraphModifier（见 ipc/index.ts 的 sanitizeInteraction）。
 */
export type SelectionModifier = 'Shift' | 'Alt' | 'Control'

export const HOVER_EFFECTS = ['ink', 'bold', 'spotlight'] as const
export type HoverEffect = (typeof HOVER_EFFECTS)[number]

export const HOVER_BOLD_COLORS = ['amber', 'contrast', 'vermilion'] as const
export type HoverBoldColor = (typeof HOVER_BOLD_COLORS)[number]

export const WORD_HIT_MODES = ['relaxed', 'strict'] as const
export type WordHitMode = (typeof WORD_HIT_MODES)[number]

export function isHoverEffect(value: unknown): value is HoverEffect {
  return typeof value === 'string' && (HOVER_EFFECTS as readonly string[]).includes(value)
}

export function isHoverBoldColor(value: unknown): value is HoverBoldColor {
  return typeof value === 'string' && (HOVER_BOLD_COLORS as readonly string[]).includes(value)
}

export function isWordHitMode(value: unknown): value is WordHitMode {
  return typeof value === 'string' && (WORD_HIT_MODES as readonly string[]).includes(value)
}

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
   * 不按修饰键、只是把鼠标悬停在词上时，是否显示悬停词效果。
   * 默认开；老数据没有这个字段时读成 true（只有显式关掉才失效）。
   * 关掉后修饰键扩选（整句/整段）的底色不受影响。
   */
  hoverInk: boolean
  /** 鼠标悬停单词的视觉效果：荧光底色 / 字体加粗变色 / 柔光聚光灯 */
  hoverEffect: HoverEffect
  /** 「字体加粗变色」时的配色方案：暖琥珀 / 高对比（默认） / 朱红批注 */
  hoverBoldColor: HoverBoldColor
  /** 悬停与点击时的取词判定：relaxed 宽松（保留容差与邻近吸附） / strict 精准（必须落在单词字母上） */
  wordHitMode: WordHitMode
  /**
   * 按住修饰键（默认 Alt）悬停单词时，在词上方浮出一条单行微型释义
   * （词头 + 当句最贴合的一条中文），松手或移开即走，连划词菜单都不弹。
   * 默认开；老数据没有这个字段时读成 true（只有显式关掉才失效）。
   * 和 hoverInk 分开：气泡是「不进菜单的轻量查词」，底色只是「标出这个词」。
   */
  altHoverGloss: boolean
  /**
   * 阅读时用极浅虚线下划线标出当前页面里正在学习 / 待复习的词
   * （「再遇见」提示），轻点直接看自己存过的句中释义。
   * 默认开；老数据没有这个字段时读成 true（只有显式关掉才失效）。
   * 只标在学的词，和普通高亮/笔记的样式区分开，不把整本书变成重点本。
   */
  encounterHint: boolean
  /**
   * 快捷键静默收词：开启后「加入复习」的三条入口（划词菜单 / 查词面板 / 一键收词快捷键）
   * 直接以本地词库首义或个人释义落库，不再弹预览确认窗；页脚只闪一个极小的计数角标。
   * 默认关；老数据没有这个字段时读成 false（只有显式打开才生效）。
   * 关掉时三条入口都回到原来的「先预览、确认后落库」，不改变既有习惯。
   */
  instantAdd: boolean
  /**
   * 快捷查词：鼠标左键点击英文单词直接打开词典查词卡片（不先弹划词菜单）。
   * 默认开；老数据没有这个字段时读成 true（只有显式关掉才失效）。
   * 右键点词 / 拖拽划词仍照常弹出菜单；按住整句快捷键+左键仍优先翻译/精读。
   */
  quickClickLookup: boolean
  /**
   * 放置查词：鼠标移动到英文单词上短暂驻留（约 0.25 秒），无需点击自动弹窗查词。
   * 弹窗固定出现在阅读器右侧分栏，自动避让正文不遮挡文字。默认关。
   */
  hoverLookup: boolean
}

export const DEFAULT_INTERACTION: InteractionSettings = {
  sentenceModifier: 'Shift',
  paragraphSelection: true,
  hoverInk: true,
  hoverEffect: 'ink',
  hoverBoldColor: 'contrast',
  wordHitMode: 'relaxed',
  altHoverGloss: true,
  encounterHint: true,
  instantAdd: false,
  quickClickLookup: true,
  hoverLookup: false
}

/**
 * 归一化划词交互配置（主进程与浏览器/WebView 共用一套回退规则）：
 * 兼容更早版本的 paragraphModifier 字段；新增字段缺省时补齐默认值。
 */
export function normalizeInteraction(input: unknown): InteractionSettings {
  const raw = (input ?? {}) as Partial<InteractionSettings> & { paragraphModifier?: unknown }
  const candidate = raw.sentenceModifier ?? raw.paragraphModifier
  const sentenceModifier: SelectionModifier =
    candidate === 'Shift' || candidate === 'Alt' || candidate === 'Control'
      ? candidate
      : DEFAULT_INTERACTION.sentenceModifier
  return {
    sentenceModifier,
    paragraphSelection: raw.paragraphSelection !== false,
    hoverInk: raw.hoverInk !== false,
    hoverEffect: isHoverEffect(raw.hoverEffect) ? raw.hoverEffect : DEFAULT_INTERACTION.hoverEffect,
    hoverBoldColor: isHoverBoldColor(raw.hoverBoldColor)
      ? raw.hoverBoldColor
      : DEFAULT_INTERACTION.hoverBoldColor,
    wordHitMode: isWordHitMode(raw.wordHitMode) ? raw.wordHitMode : DEFAULT_INTERACTION.wordHitMode,
    // 新增的两项都是「默认开、只有显式关掉才失效」，和 hoverInk 一个口径
    altHoverGloss: raw.altHoverGloss !== false,
    encounterHint: raw.encounterHint !== false,
    // 静默收词是显式选择：老数据 / 脏数据一律读成关，只有点开开关才生效
    instantAdd: raw.instantAdd === true,
    quickClickLookup: raw.quickClickLookup !== false,
    hoverLookup: raw.hoverLookup === true
  }
}


// ---------------------------------------------------------------- 本地词库

/**
 * 一个义项。`cn` 是给用户看的中文释义，`en` 是 OEWN 原定义，
 * 只用于追溯与回译校验，**界面不显示**（见 docs/16）。
 */
export interface DictSense {
  /** 词性：OEWN 用 n/v/a/r；手写虚词另有 art/prep/pron/conj/det/aux/adv */
  pos: string
  cn: string
  order: number
  en?: string
}

export interface DictEntry {
  lemma: string
  /** 展示形态（大小写/变体）；目前与 lemma 相同 */
  surface: string
  phoneticUk: string | null
  phoneticUs: string | null
  senses: DictSense[]
  freqRank: number | null
  source: 'oewn' | 'manual' | string
  dictVersion: string
}

/**
 * 个人释义：用户自己存下来、以后还要再用的那一条句中释义。
 *
 * 和词库的 `DictSense` 不同：词库给的是这个词所有常见义项，个人释义是
 * 「我在这本书的这个句子里遇到过它，当时记下的就是这一条」。正文再次查
 * 同一个词时优先显示它，减少重复问 AI。
 *
 * `source` 记录这条释义怎么来的：用户手改过的（user）最权威，AI 生成的
 * 次之，从词库首义项抄来的最弱；留 string 口子是为了以后加新来源不改契约。
 */
export interface PersonalGloss {
  /** 已经挑好的那一行中文释义，界面直接显示，不再做二次筛选 */
  text: string
  /** 来源：词库首义项 / AI 解释 / 用户手改（字符串留口子给后续来源） */
  source: 'dict' | 'ai' | 'user' | string
  /** 第一次记下它时所在的书（跨书复用时只做提示，不据此过滤） */
  bookTitle?: string | null
  /** 当时的原句：再遇见/复习时给「当初是在这句里遇到的」这层上下文 */
  context?: string | null
  /** 命中的生词本词条原形（查询屈折变形如 drenched 关联到生词本 drench 时标注） */
  lemma?: string | null
  /** 最后一次编辑时间（毫秒）；同一词有多条时用它挑最新的一条 */
  updatedAt: number
}

/**
 * 同源词提示：把一个加了前后缀的衍生词拆成「认识的词根 + 词缀」。
 *
 * 只做提示，不参与取词与建卡判定——锚点是用户已经认识的词根，把
 * `unpredictability` 挂到已掌握的 `predict` 下面，就不必再当全新生词重学。
 * 词根也不认识（known=false）时界面不显示，否则只是噪音。
 */
export interface DictCognate {
  /** 拆出来的词根/同源词原形，例如 unpredictability → predict */
  root: string
  /** 词缀关系：前缀派生 / 后缀派生 / 只是屈折变化（-ed、-ing、复数） */
  kind: 'prefix' | 'suffix' | 'inflection'
  /** 词根是否已经在个人复习库里（认识它，提示才有意义） */
  known: boolean
  /** 词根的中文释义；本地词库没查到就是 null */
  rootGloss?: string | null
  /** 词根是否已在复习里毕业（已掌握的词根最适合当锚点） */
  mastered?: boolean
}

export interface DictLookupResult {
  /** 词库文件可用（打包后缺文件 / 浏览器版为 false） */
  available: boolean
  /** 是否命中 */
  found: boolean
  /** 用户查的原词（已清理） */
  query: string
  /** 命中的词条；变了形的时候 lemma 与 query 不同 */
  entry?: DictEntry
  /** 查不到时给界面的一句话 */
  message?: string
  /**
   * 个人释义：这个词此前由用户手改 / AI 生成后沉淀下来的那一版解释
   * （见 PersonalGloss）。没沉淀过时为 null / 缺省。
   */
  personalGloss?: PersonalGloss | null
  /**
   * 查词卡片上直接显示的那一条中文释义：个人释义优先，其次词库首义项。
   * 界面不用自己再决定选哪条（离线词库 / AI 解释 / 悬停气泡共用这一行）。
   */
  bestGloss?: string
  /** 同源词提示：词形能拆出认识/已掌握的词根时才有，见 DictCognate */
  cognate?: DictCognate | null
}

export interface DictStats {
  available: boolean
  version: string | null
  entries: number
  forms: number
  /** 词库文件缺失或损坏时的原因，给设置页/日志看 */
  error?: string
}

// ---------------------------------------------------------------- 词包发音（Kokoro）

/**
 * 发音模式：
 *   - `pack-first`：命中词包用离线 Opus，缺词回退 TTS（默认）
 *   - `pack-only`：只认词包，缺词显示「词包未收录」，不联网
 *   - `tts-only`：跳过词包，始终走 Edge TTS
 */
export type DictAudioMode = 'pack-first' | 'pack-only' | 'tts-only'

export interface DictAudioResult {
  ok: boolean
  /** 词头（命中时回给界面确认） */
  word?: string
  /** 离线 Opus 音频字节（二进制 IPC 直传） */
  bytes?: Uint8Array
  /** 兼容保留：若存在则拼成 data URL */
  data?: string
  mime?: string
  durationMs?: number
  voice?: string
  license?: string
  /** 从调用到拿到的毫秒（冒烟测 p50/p95 用） */
  ms?: number
  error?: string
}

export interface DictAudioStats {
  available: boolean
  version: string | null
  words: number
  /** 音频数据总字节（不含 SQLite 开销） */
  bytes: number
  voice?: string
  engine?: string
  license?: string
  error?: string
}


// ---------------------------------------------------------------- 截图舞台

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
 * 朗读引擎：当前桌面版统一使用 Edge 神经网络语音。
 */
export type TtsEngine = 'edge'

/** 朗读音频缓存上限默认 500 MB；界面提供 200MB ~ 10GB 档位 */
export const DEFAULT_TTS_CACHE_MAX_MB = 500
export const TTS_CACHE_LIMIT_OPTIONS_MB = [200, 500, 1024, 2048, 5120, 10240] as const

export interface TtsConfig {
  engine: TtsEngine
  /** 音色短名，例如 en-US-AvaMultilingualNeural */
  voice: string
  /** 用户语速倍率 0.8~1.2；单词/句子还会各自再调整一点 */
  rate: number
  /** 本地缓存体积上限（MB），默认 500 */
  cacheMaxMb: number
}

export interface TtsConfigInput {
  engine?: TtsEngine
  voice?: string
  rate?: number
  cacheMaxMb?: number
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
  /** cache = 命中本地缓存；network = 现场合成；system = 系统语音兜底（浏览器） */
  source?: 'cache' | 'network' | 'system'
  /** 从调用到拿到音频的毫秒数（含排队） */
  ms?: number
  /** 音频原始字节（二进制 IPC 直传） */
  bytes?: Uint8Array
  /** 兼容保留：base64 数据 */
  data?: string
  /** MIME 类型，固定 audio/mpeg */
  mime?: string
  /** 渲染层播放倍速，缺省 1 */
  playbackRate?: number
  /** 逐词时间轴；null / undefined 时渲染层降级整句高亮 */
  words?: TtsWord[] | null
  /** 这次实际用的引擎 */
  engine?: TtsEngine
  error?: string
}

/** 设置页「试听音色」：短句、不进缓存 */
export interface TtsPreviewResult {
  ok: boolean
  bytes?: Uint8Array
  data?: string
  mime?: string
  /** 这次用的音色，方便界面回显 */
  voice?: string
  message?: string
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
  kind: 'glide-backup'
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

export interface AutoBackupConfig {
  enabled: boolean
  dir: string
  /** 自动备份周期（天），如 1 / 3 / 7 / 14 / 30 */
  intervalDays: number
  /** 自动备份保留份数，超出自动清理最旧的 glide-auto-*.zip */
  keepCount: number
  /** 最近一次备份时间（手动或自动），毫秒时间戳 */
  lastBackupAt: number | null
  /** 距离上次备份超过多少天提醒（0 = 关闭提醒） */
  remindDays: number
}

export const DEFAULT_AUTO_BACKUP: AutoBackupConfig = {
  enabled: false,
  dir: '',
  intervalDays: 7,
  keepCount: 5,
  lastBackupAt: null,
  remindDays: 14
}

export function normalizeAutoBackupConfig(input: unknown): AutoBackupConfig {
  const raw = (input ?? {}) as Partial<AutoBackupConfig>
  const numOr = (v: unknown, min: number, max: number, fallback: number): number => {
    const n = typeof v === 'number' ? v : Number(v)
    return Number.isFinite(n) ? Math.round(Math.min(max, Math.max(min, n))) : fallback
  }
  const lastBackupAt =
    typeof raw.lastBackupAt === 'number' && Number.isFinite(raw.lastBackupAt) && raw.lastBackupAt > 0
      ? Math.round(raw.lastBackupAt)
      : null
  return {
    enabled: raw.enabled === true,
    dir: typeof raw.dir === 'string' ? raw.dir.trim() : '',
    intervalDays: numOr(raw.intervalDays, 1, 365, DEFAULT_AUTO_BACKUP.intervalDays),
    keepCount: numOr(raw.keepCount, 1, 50, DEFAULT_AUTO_BACKUP.keepCount),
    lastBackupAt,
    remindDays: numOr(raw.remindDays, 0, 365, DEFAULT_AUTO_BACKUP.remindDays)
  }
}

export interface AutoBackupRunResult {
  ok: boolean
  skipped?: boolean
  path?: string
  bytes?: number
  prunedCount?: number
  error?: string
}

// ---------------------------------------------------------------- 应用系统集成 / 维护

export type SystemTheme = 'light' | 'dark'

export type LaunchIntent =
  | { kind: 'open-book'; bookId: string }
  | { kind: 'open-review' }
  | { kind: 'open-library' }
  | { kind: 'open-files'; bookIds: string[]; errors: string[] }

export interface AppInfo {
  version: string
  electron: string
  chromium: string
  node: string
  platform: string
  dataDir: string
  logsDir: string
}

export type AppCacheTarget = 'covers' | 'tts' | 'logs'

export interface AppStorageStats {
  dbBytes: number
  booksBytes: number
  coversBytes: number
  coverCacheBytes: number
  ttsCacheBytes: number
  logsBytes: number
  totalBytes: number
}

export interface AppUpdateCheckResult {
  ok: boolean
  currentVersion: string
  latestVersion?: string
  hasUpdate?: boolean
  releaseUrl?: string
  releaseNotes?: string
  publishedAt?: string
  error?: string
}

export interface DiagnosticsExportResult {
  canceled?: boolean
  path?: string
  bytes?: number
  error?: string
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

/** 书签只有备注和颜色可以改，颜色沿用高亮那六档（书签点与句末斜杠也画成同样的色） */
export type BookmarkColor = HighlightColor

/**
 * 书签粒度：
 * - page：整页书签（页右上角丝带，旧数据默认值）
 * - sentence：句末书签（CFI 锚定在句末标点后，除右上角丝带外在正文句末画同色 `/`）
 */
export type BookmarkScope = 'page' | 'sentence'

export function isBookmarkScope(value: unknown): value is BookmarkScope {
  return value === 'page' || value === 'sentence'
}

export interface Bookmark {
  id: string
  bookId: string
  /**
   * 位置 CFI：整页书签存 `relocate` 里的页 CFI，句末书签存句末位置的折叠 point CFI；
   * 跳转走 `view.goTo`，重排后由 foliate 自己按 CFI 重新算页。
   */
  cfi: string
  /** 0..1 全书进度：列表排序、显示百分比都用它（比解析 CFI 便宜也更稳） */
  fraction: number
  chapterIndex: number
  chapterLabel: string
  /** 建书签时抓的一小段正文（整页取页首段落、句末取所在原句），没有备注时列表里当摘要用 */
  excerpt: string
  note: string
  color: BookmarkColor
  /** 书签粒度：page（整页）或 sentence（精确到句末） */
  scope: BookmarkScope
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
  scope?: BookmarkScope
}

export interface BookmarkPatch {
  note?: string
  color?: BookmarkColor
  scope?: BookmarkScope
  cfi?: string
  fraction?: number
  chapterIndex?: number
  chapterLabel?: string
}

// ---------------------------------------------------------------- 复习系统（docs/15）

/** 卡片类型：单词卡 / 词组卡 / 句子卡（§4） */
export type CardKind = 'word' | 'phrase' | 'sentence'

/** 复习队列：main = word+phrase 走 FSRS；sentence = 精读独立阶梯（§7） */
export type CardQueue = 'main' | 'sentence'

/** 同一卡片的多语境之一（§8.4 多语境轮换 / #11 跨书动态语境轮换） */
export interface CardContextItem {
  id: number
  context: string
  contextTranslation: string
  cfi: string | null
  chapterLabel: string
  hitStart: number
  hitEnd: number
  createdAt: number
  /** 跨书语境轮换时携带的语境归属元数据 */
  bookId?: string | null
  bookTitle?: string | null
  sourceCardId?: string
  bookLastOpenedAt?: number | null
}

/** 卡片内容（三行 + 出处） */
export interface ReviewCard {
  id: string
  kind: CardKind
  surface: string
  lemma: string | null
  /** 第 1 行：句中意思（sentence 卡为空） */
  gloss: string
  /** 第 2 行：原句 */
  context: string
  /** 第 3 行：句子翻译 */
  contextTranslation: string
  contextBefore: string | null
  contextAfter: string | null
  hitStart: number
  hitEnd: number
  bookId: string | null
  /** 出处提示用（§8.4）：join books 得到 */
  bookTitle: string | null
  cfi: string | null
  chapterLabel: string
  /** 跨书轮换显示其他卡片语境时的来源卡片 ID，供译文按源更新 */
  contextSourceCardId?: string
  glossSource: 'dict' | 'ai' | 'user' | string
  createdAt: number
  updatedAt: number
}

/** 调度状态（cards_srs） */
export interface ReviewSrs {
  state: number
  due: number
  stability: number | null
  difficulty: number | null
  reps: number
  lapses: number
  step: number
  mastered: number
  lastReview: number | null
  /** 今日累计通过分数（达到 DAILY_PASS_SCORE 当天方不再复习） */
  dailyScore?: number
  /** 今日分对应的本地日期（YYYY-MM-DD） */
  dailyDate?: string | null
}

/** 复习队列里的一项 */
export interface ReviewQueueItem {
  card: ReviewCard
  srs: ReviewSrs
  /** 「认识 · N 天」：三键各自的下一间隔天数（§6） */
  preview: Record<1 | 2 | 3, number>
  /** 多语境：>1 个时复习随机抽一个（§8.4） */
  contexts: CardContextItem[]
}

export interface CardCreateInput {
  kind: CardKind
  surface: string
  lemma: string | null
  gloss?: string
  context: string
  contextTranslation?: string
  contextBefore?: string | null
  contextAfter?: string | null
  hitStart?: number
  hitEnd?: number
  bookId?: string | null
  cfi?: string | null
  chapterLabel?: string
  glossSource?: 'dict' | 'ai' | 'user' | string
}

export interface CardCreateResult {
  /** false = 同书同词已经收过（idx_cards_dedupe 口径） */
  created: boolean
  card: ReviewCard | null
  /** 已收过时给出旧卡，界面弹「要更新语境吗？」 */
  existingId?: string
}

export interface CardContextPatch {
  context: string
  contextTranslation?: string
  contextBefore?: string | null
  contextAfter?: string | null
  hitStart?: number
  hitEnd?: number
  cfi?: string | null
  chapterLabel?: string
}

export interface ReviewGradeInput {
  cardId: string
  /** 主队列 1..3（不认识/模糊/认识）；句子卡 1..2（没懂/懂） */
  rawGrade: number
  /** 揭示深度 1|2（§6） */
  revealStage: number
  /** 卡片出现 → 首次按键的毫秒 */
  elapsedMs: number
}

export interface ReviewGradeResult {
  ok: boolean
  /** 这次评分后是否毕业（§8.3） */
  mastered?: boolean
  /** 本次是否通过今日分数线（false = 当天仍需继续复习） */
  passedToday?: boolean
  /** 本次评分后的最新调度状态（用于队列重插与刷新今日分） */
  srs?: ReviewSrs
  /** 本次评分后的间隔预览（用于重插后的卡片展示） */
  preview?: Record<1 | 2 | 3, number>
  message?: string
}

export interface ReviewQueueSnapshot {
  main: ReviewQueueItem[]
  sentence: ReviewQueueItem[]
  /** 预算装不下顺延的张数（§8.2） */
  spilledMain: number
  spilledSentence: number
  budgetMinutes: number
  /** 本次队列使用的出词顺序 */
  order: ReviewOrder
}

/**
 * 「再遇见」扫描结果（正文可视化提示用）。
 *
 * 阅读时按当前页的候选词批量问一次「哪些是我在学的词」：渲染层据此给
 * 正文画极浅虚线下划线（InteractionSettings.encounterHint），点词直接看
 * 自己存过的句中释义。一次调用拿全页命中集合，不逐词往返。
 * 加成口径沿用 review.encounter：每卡每天最多一次（§8.4）。
 */
export interface EncounterResult {
  /** 本次实际加成（stability × 1.1）的卡片数；今天已加成过的不重复计 */
  added: number
  /** 命中的词条原形（lemma，含单词与多词词组）：界面拿它和正文分词结果比对后画线 */
  lemmas: string[]
}

export interface ReviewStats {
  /** 当前环境下复习是否可用：浏览器 没有本地 SQLite → false，界面据此隐藏入口 */
  available: boolean
  dueMain: number
  dueSentence: number
  total: number
  mastered: number
  /** 建卡 >30 天且一次没复习过的「漏卡」数（§8.4） */
  untouched: number
  /** 今日新收词数（本地自然日内新建卡片） */
  todayNew: number
  /** 今日已复习张数（含句子卡） */
  todayReviewed: number
  /** 今日累计阅读时长（秒） */
  todayReadingSeconds: number
}

/**
 * 「全部卡片」总览的分组与筛选口径（docs/15 §8.5 + 卡片管理增强）。
 */
export type CardCatalogGroupBy = 'book' | 'added' | 'due'
export type CardCatalogStatusFilter =
  | 'all'
  | 'due'
  | 'reviewed-today'
  | 'active'
  | 'mastered'
  | 'missing-gloss'
export type CardCatalogKindFilter = 'all' | CardKind

export type GroupSessionOrder = 'catalog' | ReviewOrder

export interface CardGroupSessionQuery {
  groupBy: CardCatalogGroupBy
  groupKey?: string | null
  query?: string
  status?: CardCatalogStatusFilter
  kind?: CardCatalogKindFilter
  order?: GroupSessionOrder
  limit?: number
}

export interface CardGroupSessionCounts {
  all: number
  due: number
  reviewedToday: number
  active: number
  mastered: number
}

export interface CardGroupSessionResult {
  items: ReviewQueueItem[]
  counts: CardGroupSessionCounts
}

export interface CardCatalogQuery {
  groupBy: CardCatalogGroupBy
  /** 指定分组：只返回该组的卡片；不传 = 只返回分组列表 */
  groupKey?: string | null
  /** 分组列表模式下同步取首组（或 preferredGroupKey）的卡片，避免总览打开时两次 IPC 往返 */
  includeFirstGroup?: boolean
  /** 若该组在当前分组列表里，优先展开并一并返回它的卡片 */
  preferredGroupKey?: string | null
  /** 展开切换分组时可跳过全库汇总（顶部摘要已有） */
  skipTotals?: boolean
  /** 搜索（surface / gloss / context）；有值时退化成平铺结果，不返回分组 */
  query?: string
  /** 只看「未掌握且已到期」（兼容旧参数，等价于 status='due'） */
  onlyDue?: boolean
  /** 状态筛选：全部 / 今天到期 / 学习中 / 已掌握 / 未填释义 */
  status?: CardCatalogStatusFilter
  /** 卡片类型筛选：全部 / 单词 / 词组 / 句子 */
  kind?: CardCatalogKindFilter
  /** 每组一次取多少张，默认 200，上限 500 */
  limit?: number
  offset?: number
}

export interface CardCatalogGroup {
  /** 书分组是 bookId（导入卡为空串）；日期分组是 YYYY-MM-DD（到期分组里已掌握卡为 'mastered'） */
  key: string
  /** 书分组是书名；日期分组同 key，渲染层再格式化 */
  label: string
  count: number
  /** 其中未掌握且已到期的张数 */
  dueCount: number
  /** 其中已掌握的张数 */
  masteredCount?: number
}

export interface CardCatalogCard {
  id: string
  surface: string
  gloss: string
  kind: CardKind
  queue: CardQueue
  context: string
  contextTranslation: string
  hitStart: number
  hitEnd: number
  bookId: string | null
  bookTitle: string | null
  cfi: string | null
  chapterLabel: string
  due: number
  createdAt: number
  reps: number
  stability: number | null
  mastered: boolean
  glossSource: string
}

export interface CardCatalogResult {
  /** 当前筛选条件下的总张数 */
  total: number
  /** 当前筛选条件下「未掌握且已到期」的张数 */
  dueTotal: number
  /** 当前筛选条件下「已掌握」的张数 */
  masteredTotal: number
  groups: CardCatalogGroup[]
  cards: CardCatalogCard[]
  /** includeFirstGroup 时实际一起返回卡片的分组 key */
  activeGroupKey?: string | null
  /** 这一页之后还有没有（按 limit 截断） */
  hasMore: boolean
}

export interface CardEditInput {
  surface?: string
  gloss?: string
  context?: string
  contextTranslation?: string
  chapterLabel?: string
}

export interface CardEditResult {
  ok: boolean
  card?: CardCatalogCard
  message?: string
}

export interface CardTranslationResult {
  ok: boolean
  translation: string
  gloss?: string
  cached?: boolean
  message?: string
}

export interface CardBatchResult {
  ok: boolean
  count: number
  message?: string
}

export interface CardGroupRemoveInput {
  groupBy: CardCatalogGroupBy
  groupKey: string
  onlyDue?: boolean
  status?: CardCatalogStatusFilter
  kind?: CardCatalogKindFilter
  query?: string
}

export type ReviewExportFormat = 'csv' | 'tsv' | 'markdown'

export interface ReviewExportInput {
  format: ReviewExportFormat
  /** scope='all' 导出全部卡片；scope='filtered' 按当前筛选/分组导出 */
  scope: 'all' | 'filtered'
  groupBy?: CardCatalogGroupBy
  groupKey?: string | null
  query?: string
  status?: CardCatalogStatusFilter
  kind?: CardCatalogKindFilter
}

export interface ReviewExportResult {
  canceled: boolean
  path?: string
  bytes?: number
  count?: number
  error?: string
}

// ---------------------------------------------------------------- 阅读时长与书籍导出

/** 一次连续阅读分段；跨零点时整段算到 startedAt 所在的本地自然日 */
export interface ReadingSessionInput {
  sessionId: string
  bookId: string
  startedAt: number
  endedAt: number
  durationSeconds: number
}

export interface ReadingDaySummary {
  /** 本地日历日，格式 YYYY-MM-DD */
  day: string
  durationSeconds: number
  sessionCount: number
  /** 当天包含跨零点阅读段的次数（开始在当天、结束在零点后） */
  crossMidnightCount: number
}

export interface BookReadingStats {
  bookId: string
  totalSeconds: number
  activeDays: number
  sessionCount: number
  firstDay: string | null
  lastDay: string | null
  /** 按天倒序（最近日期在前） */
  daily: ReadingDaySummary[]
}

export interface BookDetailInfo {
  book: Book
  publisher: string | null
  description: string | null
  highlightCount: number
  noteCount: number
  stats: BookReadingStats
}

export interface BookExportOptions {
  includeNotes: boolean
  includeDuration: boolean
  includeDaily: boolean
}

export interface BookExportSingleResult {
  canceled: boolean
  path?: string
  bytes?: number
  error?: string
}

export interface BookExportBatchItemResult {
  bookId: string
  title: string
  path: string
  bytes: number
}

export interface BookExportBatchResult {
  canceled: boolean
  dir?: string
  files?: BookExportBatchItemResult[]
  error?: string
}

// ---------------------------------------------------------------- 伴读独立窗口

export interface CompanionOccurrenceItem {
  section: number
  block: number
  start: number
  end: number
  chapterLabel: string
  excerpt: string
  excerptStart: number
  excerptEnd: number
}

export interface CompanionOccurrencePosition {
  section: number
  block: number
  offset: number
}

export interface CompanionOccurrencesSnapshot {
  ready: boolean
  progress: { done: number; total: number }
  total: number
  afterCount: number
  items: CompanionOccurrenceItem[]
}

export interface CompanionDictPayload {
  kind: 'dict'
  bookId: string
  bookTitle: string
  theme: ReaderTheme
  fontSize: number
  word: string
  sentence?: string
  cfi?: string | null
  contextBefore?: string
  contextAfter?: string
  position?: CompanionOccurrencePosition | null
  occurrences?: CompanionOccurrencesSnapshot | null
  jumped?: boolean
  suppressAutoPlay?: boolean
  canAddToReview?: boolean
  history?: PanelHistoryNavInfo
}

export interface CompanionAiPayload {
  kind: 'ai'
  bookId: string | null
  bookTitle: string
  theme: ReaderTheme
  fontSize: number
  /** 伴读窗内从 AI 精读查词弹出小窗时沿用的查词字号 */
  dictFontSize?: number
  /** 本地词库是否可用（控制 AI 精读内「查词」入口显隐） */
  dictReady?: boolean
  cfi: string | null
  text: string
  word?: string
  mode: 'word' | 'passage' | 'translate'
  hasAiKey?: boolean
  contextBefore?: string
  contextAfter?: string
  canAddToReview?: boolean
  history?: PanelHistoryNavInfo
}

/**
 * 复习卡片「回书中原位」跳转定位目标（供磁贴外窗与内嵌侧栏原书浏览共用）。
 */
export interface ReviewJumpTarget {
  bookId: string
  bookTitle?: string | null
  cfi: string
  surface: string
  kind: CardKind
  context: string
  hitStart?: number
  hitEnd?: number
  chapterLabel?: string
  returnToReview?: boolean
}

export interface CompanionBookPreviewPayload {
  kind: 'book-preview'
  theme: ReaderTheme
  target: ReviewJumpTarget
}

export type CompanionPayload =
  | CompanionDictPayload
  | CompanionAiPayload
  | CompanionBookPreviewPayload

export interface CompanionOpenOptions {
  /** 指定吸附边；缺省时沿用上次记忆或自动选主窗右侧 */
  dockSide?: CompanionDockSide
  /** 指定初始宽度 */
  width?: number
  /** 指定初始高度 */
  height?: number
  /**
   * 为 true 且外窗尚未打开时：若当前显示器主窗口左右外侧均无足够空间，
   * 不强行弹出压挡主窗的浮窗，而是返回 placement='embedded' 由主窗口内嵌侧栏呈现。
   */
  preferEmbeddedWhenTight?: boolean
  /** 配合 preferEmbeddedWhenTight 使用的最小外展宽度（px） */
  minExternalWidth?: number
}

export interface CompanionWindowState {
  open: boolean
  dockSide: CompanionDockSide
  pinnedToScreen: boolean
  bounds: ScreenRect | null
  /** 拖动外窗进入主窗口内部热区时为 true，供外窗展示「松手收回主窗口」提示 */
  reattachHint: boolean
  /** 本次打开的落位结果：'external' 外部磁贴窗，'embedded' 建议回退到主窗内嵌分栏 */
  placement?: 'external' | 'embedded'
}

export type CompanionAction =
  | { type: 'close' }
  | { type: 'reattach' }
  | { type: 'font-size'; target: 'dict' | 'ai'; fontSize: number }
  | { type: 'switch-to-ai' }
  | { type: 'open-settings' }
  | { type: 'add-to-review'; gloss: string }
  | {
      type: 'add-term-to-review'
      term: string
      gloss: string
      sentence: string
      hitStart: number
      hitEnd: number
      cfi: string | null
      contextBefore?: string
      contextAfter?: string
    }
  | { type: 'jump-occurrence'; occurrence: CompanionOccurrenceItem }
  | { type: 'return-occurrence' }
  | { type: 'lookup-word'; word: string; sentence: string }
  | { type: 'history-nav'; delta: -1 | 1 }

/** 主窗口转发到独立伴读窗的快捷指令 */
export type CompanionCommand = { type: 'speak-word' } | { type: 'speak-sentence' }
