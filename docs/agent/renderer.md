# `src/renderer/` — React 界面

返回总索引：[AGENTS.md](../../AGENTS.md) · 主进程接口见 [main.md](main.md) · 约束见 [conventions.md](conventions.md)

> 改完相关代码后，按 [AGENTS.md](../../AGENTS.md) 的「每次任务完成后的必做事项」同步更新本文件。

## 入口与页面

| 文件 | 作用 |
|---|---|
| `index.html` | 首屏主题脚本（样式前执行，防深浅色闪一帧）；挂载 `#root` |
| `src/main.tsx` | 安装诊断日志、hydrate 外观设置后挂载 React；按 `?window=companion` 分流挂载伴读独立窗 |
| `src/App.tsx` | 顶层路由（library / reader / review）与四套过场：开书、合书、进复习、回复习；全局主题与标题条色 |
| `src/pages/Library.tsx` | 书库：导入、书架、筛选排序、分组、拖拽、右键菜单、详情/导出/设置入口 |
| `src/pages/Reader.tsx` | 阅读器：foliate 接入、排版、翻页、目录/搜索/书签/高亮/笔记、划词菜单、查词/AI/朗读、右侧分栏调宽、独立伴读窗编排、进度与阅读时长 |
| `src/pages/CompanionWindow.tsx` | 伴读与原书浏览独立磁贴窗口页（`?window=companion`）：查词/AI 精读/普通机翻/复习「回书中原位」纯浏览共用外窗，支持顶栏拖动磁吸与拖回、吸附左/右边缘、固定到屏幕置顶、八向缩放、查询历史前后切换、全局单词/整句发音快捷键（含主窗透传指令）、AI 精读内查词叠层小窗（不关闭 AI 精读）与 AI 词条联动原句加入复习 |
| `src/pages/Review.tsx` | 复习页：主队列 / 句卡精读、顶栏默认读音三档切换（读原句/读单词/关闭）、评分撤销、全部卡片、分组练习、导出、回书中原位（磁贴外窗 / 空间不足自动内嵌右侧可调宽分栏，纯浏览不计书库进度） |

## 组件（`src/components/`）

| 文件 | 作用 |
|---|---|
| `Splash.tsx` | 开屏动画（星河溯源：天文制图弧线 + Canvas 星尘上溯 → 书页四芒星 → 逐字字标 → 光圈门扉入书库） |
| `Brand.tsx` / `Icon.tsx` | 品牌字标 / 内联图标集（不引图标库） |
| `BookOpening.tsx` / `BookClosing.tsx` | 开书 / 合书过场编排，按 `motion` 冻结样式 |
| `BookStage.tsx` | 过场共用根壳（scrim、主题纸色、aria、测试钩子） |
| `BookStageInk.tsx` / `BookStageDive.tsx` | 墨染 / 穿页样式的舞台挂载点 |
| `BookFigure.tsx` | 一本书的实体外观：封面、内页、书脊（paper 样式用） |
| `BookCoverPoster.tsx` | 设置页静态书卡海报（ink / dive 用） |
| `BookMotionPicker.tsx` / `BookMotionPreview.tsx` | 设置页开合样式选择与真实舞台试看 |
| `BookContextMenu.tsx` | 书架右键菜单、分组菜单、分组选择器 |
| `BookDetailModal.tsx` | 书籍详情：阅读时长、日/月/年热力图、阅读数据 |
| `BookPreviewPane.tsx` | 复习「回书中原位」原书浏览磁贴视图（独立磁贴外窗与主窗内嵌分栏共用）：定位并高亮原句、支持滚动/分页切换与一键回原位，纯浏览不写入阅读进度/阅读时长/最近打开 |
| `BookExportModal.tsx` | 书籍 Markdown 导出选项（笔记/时长/每日明细） |
| `GroupNameModal.tsx` | 新建 / 重命名分组 |
| `ConfirmModal.tsx` | 通用确认框与 `useConfirmDialog` |
| `SettingsDialog.tsx` | 设置弹窗外壳、分类切换、滚动目录、底部数据/日志目录快捷打开与未保存关闭保护；各标签页拆在 `components/settings/` 下（`SettingsShared` / `SettingsAppearanceTab`（含跟随系统主题与恢复上次阅读） / `SettingsDictionaryTab` / `SettingsModelTab`（含免费翻译、自定义 AI 服务与 AI 精读提示词编辑） / `SettingsTtsTab` / `SettingsBackupTab`（含自动定期备份提醒与存储缓存管理） / `SettingsAboutTab`（版本、检查更新、导出脱敏诊断日志包）） |
| `DictAssetsPanel.tsx` | 设置页离线词库/词包信息与发音模式三档 |
| `DictPanel.tsx` | 本地查词浮窗/右侧固定分栏/独立伴读窗/叠层小窗（`overlay`）：义项、发音（放置查词与历史回看静默不自动播）、个人释义、加入复习、侧边历史前后切换、拖出/弹出独立窗与宽度记忆；内嵌 AI 内查词弹出独立叠层子小窗不顶掉原词；出现位置与内嵌 AI 拆在 `components/dict/`（`DictOccurrencesSection` / `DictInlineAiSection`） |
| `library/LibraryCards.tsx` | 书库单书卡片、分组拼贴卡片与长按拖拽替身 overlay |
| `reader/{ReaderTopBar,ReaderSpreadOverlay,ReaderTypographyPanel,ReaderFooter}.tsx` | 阅读器顶栏、双页装饰层、排版面板（含「左右翻页键」与边缘点击翻页互斥说明）与页脚控制栏（单独订阅 progressStore；含章节快捷入口、带章节刻度的进度滑块、页码/百分比胶囊与快捷书签） |
| `HoverGloss.tsx` | Alt 悬停单行释义气泡（查到生词本屈折变形时标注原形 `→ lemma`） |
| `AiPanel.tsx` | AI 解释 / 免费句子翻译面板（浮窗/右侧分栏/独立伴读窗）：流式 Markdown、精简顶栏（字号收进 `Aa` 浮层、模型名移至底部状态栏、原文朗读按钮及快捷键提示置于原文区同行右侧）、原文区与正文拖选英文词/词组浮条（查词弹出小窗不关 AI 精读）、固定搭配与词条联动原句加入复习、追问、国内免费句译与转 AI 精读、侧边历史前后切换、顶栏拖拽/八向调宽与拖出独立窗 |
| `AiMarkdownView.tsx` | AI 解释 Markdown 共享渲染视图（`AiPanel` 与 `DictInlineAiSection` 共用）：列表英文词/固定搭配行内「+ 复习」按钮与正文拖选英文词/词组浮条，自动联动匹配文章原句 |
| `SelectionMenu.tsx` | 划词上下文菜单（查词/复习/高亮/在此句末加书签与取消/复制/朗读/翻译句子/问 AI） |
| `NotesPanel.tsx` | 高亮与笔记列表、编辑、导出、删除撤销 |
| `TocTree.tsx` | 目录树 + 书签挂载、章节跳转 |
| `SearchPanel.tsx` | 书内全文搜索面板 |
| `TtsBar.tsx` | 朗读播放条：播放/暂停、进度、逐词高亮驱动 |
| `SoundButton.tsx` | 发音按钮（单词/整句，带加载环） |
| `ReviewPreviewDialog.tsx` | 「加入复习」预览/编辑弹窗（右键菜单与查词面板共用；禁用遮罩点击防编辑误关，仅取消/关闭/Esc 关闭） |
| `ReviewTransition.tsx` | 书库 ↔ 复习页的纸幕过场（入场/退场/卡片飞回） |
| `Toast.tsx` / `SlidingThumb.tsx` | 轻提示 / 分段控件滑块 |

## 复习组件（`src/components/review/`）

| 文件 | 作用 |
|---|---|
| `Card.tsx` | 复习卡片：两段揭示、认识/不认识、纠错、评分、三档默认自动读音（默认读原句/读单词/关闭）、键盘 |
| `Catalog.tsx` | 「全部卡片」总览：分组、搜索、筛选、批量管理（标签格式化与详情/确认框拆在 `catalogFormatters.ts`、`CatalogDetail.tsx`、`CatalogConfirmModal.tsx`） |
| `GroupPractice.tsx` / `GroupStudyModal.tsx` | 按分组批量练习与分组选择（极速/听音/拼写卡片拆在 `PracticeCards.tsx`） |
| `CardEditModal.tsx` | 编辑卡片内容与出处，保留复习进度 |
| `ReviewExportModal.tsx` | 卡片导出 CSV / TSV / Markdown |
| `ReviewGuideModal.tsx` | 复习原理与算法说明（内容需与 `core/srs/*` 一致） |

## 渲染层逻辑（`src/lib/`）

| 文件 | 作用 |
|---|---|
| `appearance.ts` | 全局外观（主题 + 跟随系统深浅色 + 启动恢复上次阅读 + 开合样式）模块级 store；设置弹窗改动后无需重挂路由 |
| `use-focus-trap.ts` | 顶层弹窗焦点陷阱（`Tab` / `Shift+Tab` 锁在最顶层 dialog 内）与关闭自动回焦 |
| `close-guard.ts` | 渲染层未保存编辑/导入进行中的关闭保护汇总注册表（同步主进程 `app:set-close-guard`） |
| `shortcuts-store.ts` | 快捷键表的渲染层单一来源 |
| `foliate.ts` | foliate-js 接入点：所有第三方渲染内核依赖收敛于此 |
| `selection.ts` | iframe 内取词、整句快捷键词间空隙命中（`sentenceOffsetAtPoint` / `resolveSentenceHitOffset`）、偏移↔Range、高亮、行矩形合并 |
| `page-turn.ts` | 翻页覆盖层：截图旧页（GLBM 字节对齐解包并直接在离屏 Canvas 上去按钮）→ 翻新页 → 撤层（直接 / 平滑） |
| `page-curl.ts` | 仿真书页卷曲（WebGL + 2D Canvas 保底） |
| `page-raster.ts` | 把活 DOM 半页离屏光栅化，供翻页背面纹理（支持 `<g transform>` 继承、常见 SVG 几何与折半估测行距二分） |
| `page-spread.ts` | 双页摊开的配置与几何（中缝、左右页码、按窗口尺寸与字号自适应单双栏） |
| `book-pages.ts` | 全书页码测量（屏幕外同尺寸分页器逐章排版）与缓存 |
| `book-corpus.ts` | 统一书内正文提取、会话共享与 IndexedDB（`glide_corpus_v1`）持久化缓存，以及 `search-worker.ts` 调度 |
| `search-core.ts` / `search-worker.ts` | 书内全文检索（MiniSearch + ICU 中文分词）与出现次数四元组扫描，运行在独立 Web Worker |
| `book-search.ts` | 书内全文搜索对外入口，复用 `book-corpus.ts` 与 `search-worker.ts` 建索引 |
| `bookmarks.ts` | 书签摘要、挂目录树、当前页书签判定、句末折叠 CFI 锚点计算与书页内同色 `/` 标记绘制（覆盖分页与滚动模式） |
| `highlights.ts` | 高亮/笔记锚点：CFI + quote + 前后文校验与模糊找回 |
| `cover-cache.ts` | 书架封面 blob URL 懒加载缓存 |
| `dict-occurrences.ts` | 「本书出现 N 次」索引，复用 `book-corpus.ts` + Worker 产出紧凑 `Int32Array` 并在分片内二分定位 |
| `dom-utils.ts` | 共享 DOM 输入焦点判定 `isInteractiveInputFocused`（快捷键屏蔽用） |
| `reduced-motion.ts` | 单例 `prefers-reduced-motion` 响应式存储与 `useReducedMotion` |
| `tts-audio.ts` | 二进制 `Uint8Array` → Blob ObjectURL 创建与统一释放 `disposeAudioElement` |
| `reader-helpers.ts` | 阅读器公共类型、常量与无状态辅助函数、`primeReaderOpen` 预取、`resolveChapterMarkers` |
| `chapter-markers.ts` | 书籍章节进度标记查找与进度条刻度点筛重（纯逻辑） |
| `scroll-boundary.ts` | 滚动阅读模式下每章独立渲染的章末/章首续滚跨章状态机（惯性防连跳与亚像素容差） |
| `reader-progress-store.ts` | 阅读进度 `fraction` 与页码的 `useSyncExternalStore` 外部状态源 |
| `use-reader-tts.ts` | 正文朗读控制 Hook（Edge/系统语音、Blob 生命周期、rAF 逐词高亮） |
| `use-floating-panel.ts` | 浮窗定位（`@floating-ui/dom` 与右缘定位）、顶栏拖拽、四边八向缩放与宽度持久化、以及拖出主窗口边界撕离独立窗复用 Hook |
| `encounter.ts` | 翻页与收词时提取单词与按块文本触发「再遇见」加成，给在学单词与多词词组画虚线下划线并提供点击/悬停命中测试 |
| `reader-fonts.ts` | Literata 拉丁子集内联与系统字体选项 |
| `review-context.ts` | 转发 `@core/ai/terms` 的 `splitContextSegments`，把原句切成普通文本与多段高亮目标词/固定搭配片段（复习卡、全部卡片、分组专练、加入复习预览共用） |
| `review-jump.ts` | 复习卡「回书中原位」的跳转描述 |
| `speech-bus.ts` | 各朗读播放器互斥（一个响，其他停） |
| `tts-highlight.ts` | 词边界时间轴 → 书页 Range → CSS Custom Highlight |
| `use-ai-explain.ts` | AI 流式解释与 Markdown 修补 |
| `use-quote-speech.ts` | AI 面板「朗读原文」 |
| `use-tts-slot.ts` | 复习卡/按钮的独立朗读格 |
| `use-animated-height.ts` / `use-card-tilt.ts` / `use-grid-flip.ts` / `use-modal-close.ts` / `use-shelf-drag.ts` / `use-sliding-thumb.ts` | 高度动画 / 卡片 3D 跟手 / 书架 FLIP / 弹窗退场与防拖出误关遮罩（`useBackdropDismiss`） / 书架拖拽 / 分段滑块 |
| `book-motion.ts` | 开合样式注册表（Stage / Poster / open / close 时序） |
| `book-motion-paper.ts` | paper 样式编舞（开、合是两条独立时间线） |
| `book-motion-canvas.ts` | 墨染 / 穿页 runtime 共用的颜色混算、Canvas、RNG 与 WAAPI 工具 |
| `book-motion-ink-runtime.ts` / `book-motion-dive-runtime.ts` | 墨染 / 穿页的可倒放 WAAPI 时间线 |
| `book-motion-shared.ts` | 过场共用工具与 props 类型（避免循环 import） |
| `book-stage.ts` | 开合过场共用几何（从书卡矩形到满屏） |

## 仿真翻页的书页边界

卷页动画只作用在**实际书页摊开区**内，不能按整个舞台宽度算，否则翻过去的"纸"会伸进两侧留白。
唯一的边界来源是 `Reader.tsx` 的 `resolveBookSpreadBounds(view, width)`：

- 取 `measureSpread(renderer, spread, fontSize) ?? spreadRef.current`，clamp 到 `[0, width]`；
  量不到摊开区、或宽度 `< 40` 时退回 `{ bookLeft: 0, bookRight: width }`。
- 四个消费点都必须传这组边界，改动时同步检查：
  1. 点击翻页：`player.play({ ..., bookLeft, bookRight })`；
  2. 跟手拖翻：`player.beginCurlDrag({ ..., bookLeft, bookRight })`；
  3. 背面纹理：`resolveCurlBackPage(..., bookLeft, bookRight)` → `rasterizeSpreadHalf`（只光栅化半张书页）；
  4. 拖拽光标映射 `mappedPointerX`：以 `bookLeft` / `bookRight` 为基准（外侧留白起拖即刻从书边起卷，
     靠近书页内缘时按书宽等比例压缩，不出现跳变）。
- iframe 内 `mousedown` 的"页边窄带"命中区同样相对书页：`hx <= bookLeft + 44 || hx >= bookRight - 44`，
  不要再用 `hostW`（舞台宽）做阈值。
- `page-curl.ts` / `page-raster.ts` 早已接受可选的 `bookLeft` / `bookRight`（缺省才退化为整幅宽度），
  新增调用点时务必显式传入。

## 平台与浏览器预览（`src/platform/`）

| 文件 | 作用 |
|---|---|
| `index.ts` | 当前壳（桌面 / 浏览器）判断 |
| `web-api.ts` | 浏览器版 `AppApi`：AI 直连、IndexedDB 存书、复习/词典降级 |
| `book-files.ts` | 浏览器版书的字节与封面存储（IndexedDB） |
| `debug-log.ts` | 渲染层错误/未处理 rejection 的内存日志（设置页可看） |

## 样式（`src/styles/`）

颜色只引用 `global.css` 的 token，不写死；主题由根节点 `data-theme`（light / sepia / dark）切换；
动效必须在 `prefers-reduced-motion` 下退化为静态。

| 文件 | 作用 |
|---|---|
| `global.css` | 设计令牌与全局基座（三档主题、标题栏高度等） |
| `ui.css` | 通用按钮、输入、弹窗、提示（书库/阅读器/设置共享） |
| `library.css` | 书库与书架 |
| `reader.css` | 阅读器外壳（书页本身在 `core/epub/style.ts`） |
| `dict.css` / `ai.css` / `notes.css` / `companion.css` / `book-preview.css` | 查词浮窗 / AI 面板 / 笔记面板 / 伴读独立窗口 / 复习原书浏览磁贴面板 |
| `book-detail.css` | 书库右键菜单、书籍详情/热力图、Markdown 导出弹窗 |
| `book-stage.css` / `book-figure.css` / `book-motion-ink.css` / `book-motion-dive.css` / `book-cover-poster.css` | 开合过场与静态海报 |
| `review.css` / `review-catalog.css` / `review-preview.css` / `review-transition.css` | 复习页、全部卡片、预览弹窗、过场 |
| `settings.css` / `menu.css` / `bookmarks.css` / `tts-bar.css` / `splash.css` / `brand.css` / `toast.css` | 对应组件样式 |
| `types/foliate.d.ts` | foliate-js 的最小手写类型声明 |
