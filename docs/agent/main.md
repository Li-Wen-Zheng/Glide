# `src/main/` — 主进程

返回总索引：[AGENTS.md](../../AGENTS.md) · 数据库/服务之外见 [core.md](core.md)

> 改完相关代码后，按 [AGENTS.md](../../AGENTS.md) 的「每次任务完成后的必做事项」同步更新本文件。

## 启动与基础设施

| 文件 | 作用 |
|---|---|
| `index.ts` | 应用生命周期：单实例锁与外部传书/Jump List 意图转发、日志、建库、预置书、注册 IPC、创建窗口（同步深浅首屏底色/标题条色、恢复窗口状态、F11 全屏、`app-command` 鼠标侧键、原生右键菜单、崩溃/卡死恢复弹窗、关闭前保护）、后台自动备份检查、退出清理 |
| `paths.ts` | 用户数据路径（`%APPDATA%\Glide`）；数据库只存相对路径；`allowsExplicitPaths()` 控制测试专用显式路径 |
| `utils/errors.ts` | IPC / 服务层共用错误文案格式化 `errorMessage` |
| `logger.ts` | electron-log：写盘、5MB 轮转、接住未捕获异常 |
| `window-chrome.ts` | Windows 隐藏系统标题栏、保留右上角原生按钮、按主题切换符号色 |
| `window-state.ts` | 主窗口尺寸、位置与最大化状态持久化（`settings` 表 `main_window_state`）：拖动/缩放防抖落盘、关闭立即保存、最小化/全屏保护、多屏与拔屏工作区兜底 |
| `context-menu.ts` | 主窗与伴读窗原生右键编辑菜单（可编辑输入框的撤销/重做/剪切/复制/粘贴/删除/全选与普通选区复制；不影响书页/书库自定义右键菜单） |
| `jump-list.ts` | Windows 任务栏右键 Jump List（最近阅读 5 本书 + 「开始今日复习」/「打开书库」快捷任务） |
| `app-runtime.ts` | 主进程运行时协同：启动首屏主题解析（含跟随系统）、朗读防息屏锁（`powerSaveBlocker`）、关闭前保护原因、外部文件/Jump List 启动意图队列 |

## 数据库

| 文件 | 作用 |
|---|---|
| `db/connection.ts` | `node:sqlite` 单例；WAL / foreign_keys / synchronous=NORMAL / busy_timeout；按 `user_version` 跑迁移 |
| `db/tx.ts` | 可嵌套事务包装 `withTx`（最外层 `BEGIN/COMMIT`，内层 `SAVEPOINT`） |
| `db/schema.ts` | 建表与迁移 V1–V16（`SCHEMA_VERSION = 16`，V16 为 `bookmarks` 新增 `scope` 区分整页与句末书签）。**已发布迁移不可改，只能追加新版本** |
| `db/repositories/books.ts` | 书、封面路径、排序、分组、删除、最近打开 |
| `db/repositories/progress.ts` | 阅读进度 UPSERT（渲染层负责节流） |
| `db/repositories/settings.ts` | settings 键值表读写删 |
| `db/repositories/bookStyles.ts` | 每本书独立的排版 JSON |
| `db/repositories/highlights.ts` | 高亮/笔记锚点（CFI + quote + 前后文）与去重 |
| `db/repositories/bookmarks.ts` | 书签 CRUD、粒度（`page`/`sentence`）去重与颜色校验 |
| `db/repositories/cards.ts` | 复习四张表对外 barrel 入口，拆分为 `cards/shared.ts`、`cards/crud.ts`、`cards/srs.ts`、`cards/catalog.ts` |
| `db/repositories/wordKnowledge.ts` | 查词时读个人释义、词根掌握情况（带显式失效版本号缓存，只读） |
| `db/repositories/readingTime.ts` | 阅读分段幂等写入；跨零点归属 |
| `db/repositories/ai.ts` | AI 回答缓存（prompt_hash）与用量记录 |

## 服务层

| 文件 | 作用 |
|---|---|
| `services/import.ts` | 图书导入落盘、文件类型嗅探、封面缩略图 |
| `services/packDir.ts` | 只读资源目录定位与带版本号 db 选取（词典 / 词包 / 预置书共用） |
| `services/epubMeta.ts` | 主进程侧读 OPF 元数据与封面（预置书用，fflate） |
| `services/seedBooks.ts` | 首次启动后台异步导入 `resources/books` 预置书（`seedBundledBooksAsync` / `ensureBundledBooksReady`） |
| `services/dict.ts` | 本地英汉词库只读单例（预编译语句 + 缓存元信息 + 30s 失败限频），含 `resolveInflectionBase` 屈折归并（供再遇见双向词形匹配与查词关联生词本个人释义） |
| `services/dictAudio.ts` | 离线词包只读单例、二进制 `Uint8Array` 传 Opus、LRU 256、缺包返回 `available:false` |
| `services/ai.ts` | AI 配置（含自定义精读提示词）读取 `resolveAiRuntime`（单次解密）与连通性测试（委托 `core/ai/stream.ts` 的 `probeAiConnection` 实测推理） |
| `services/translate.ts` | 中国境内免 Key 免费句子翻译（微软必应中国/网易有道双引擎、令牌缓存、`ai_requests` 结果缓存、连通测试） |
| `services/secrets.ts` | API Key 用 Electron safeStorage 加密；不进数据库/日志/备份 |
| `services/tts.ts` | 朗读引擎（Edge，免 Key、带词边界）、高/低双优先级队列、缓存节流清理、二进制 `Uint8Array` 返回 |
| `services/review.ts` | 复习业务：建卡去重、队列、评分、撤销、已掌握、精读阶梯、统计、目录 |
| `services/cardContent.ts` | 卡片「句中释义 / 整句翻译」生成：prompt-hash 缓存 + 每日调用闸门（无 AI Key 时整句翻译回落到免费句译） |
| `services/backup.ts` | 备份/恢复与自动定期备份：`VACUUM INTO` 快照、先写 `.tmp-*` 再 rename、zip 校验、自动清理历史恢复前快照仅留最新 3 份、定时快照轮转清理与进行中保护计数 |
| `services/maintenance.ts` | 系统维护服务：版本与运行环境摘要、本地磁盘存储占用统计、可重建缓存清理（封面缩略图/TTS/日志）、GitHub Releases 检查更新、导出脱敏诊断日志包 |
| `services/companion.ts` | 伴读与复习原书浏览独立磁贴窗口服务（查词/AI 翻译/普通机翻/复习回书中原位共用无边框子窗）：主窗左右边缘磁吸与跟随、空间自适应落位（右侧→左侧→回退主窗内嵌）、独立宽度记忆、固定到屏幕置顶、跟随主窗隐藏/关闭、高 DPI DIP 拖拽与八向调宽 |

## IPC

| 文件 | 通道 / 作用 |
|---|---|
| `ipc/index.ts` | app（版本/目录打开/外链/系统主题/全屏/防息屏/关闭保护/启动意图/存储清理/检查更新/诊断导出）/ books（含 `books:seeded` 推送、删书优先进系统回收站、刷新 Jump List）/ progress / settings；并统一调用各 `register*Ipc()` |
| `ipc/ai.ts` | `ai:*` 配置、测试、流式解释、取消；超时 180s |
| `ipc/backup.ts` | `backup:*` 备份创建/检查/恢复、自动定期备份配置/目录选择与立即执行（显式路径仅冒烟用） |
| `ipc/bookmarks.ts` | `bookmarks:*` 书签 |
| `ipc/companion.ts` | `companion:*` 伴读独立窗口开关、载荷同步、边缘吸附、屏幕固定、拖出/拖回、八向缩放与主窗快捷指令转发（`companion:command`） |
| `ipc/dict.ts` | `dict:*` 查词、词库元信息、词包发音、许可、发音模式 |
| `ipc/highlights.ts` | `highlights:*` 高亮/笔记与导出 |
| `ipc/reader.ts` | `reader:capture-page` 翻页动画截图（失败返回 null，渲染层退回 CSS） |
| `ipc/readingTime.ts` | 阅读时长记录/查询 + 书籍详情、Markdown 单本/批量导出 |
| `ipc/review.ts` | `review:*` 建卡、队列、评分、撤销、编辑、导出、统计、再遇见 |
| `ipc/translate.ts` | `translate:*` 免费句子翻译配置、连通测试与整句翻译 |
| `ipc/tts.ts` | `tts:*` 配置、测试、预取、播放、缓存 |

新增 IPC 方法见 [conventions.md](conventions.md) 的「新增一个 IPC 能力」。
