<p align="center">
  <img src="build/icon-source.png" alt="Glide logo" width="112" height="112" />
</p>

<h1 align="center">Glide（通阅溯源）</h1>

<p align="center">
  本地优先的开源 Windows 英文阅读器 —— 把离线词典、免 Key 翻译、AI 精读、独立伴读窗、逐词朗读与 FSRS 间隔复习融进同一张书页。
</p>

<p align="center">
  <a href="#核心特性">核心特性</a> ·
  <a href="https://github.com/Li-Wen-Zheng/Glide/releases/latest">下载安装包</a> ·
  <a href="https://li-wen-zheng.github.io/glide-site/">官网与在线体验</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="#项目结构">项目结构</a> ·
  <a href="#开源协议与第三方归属">开源协议</a>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-3b82f6.svg" alt="License: MIT" /></a>
  <a href="https://github.com/Li-Wen-Zheng/Glide/releases/latest"><img src="https://img.shields.io/badge/release-v0.5.4-10b981.svg" alt="Release: v0.5.4" /></a>
  <img src="https://img.shields.io/badge/platform-Windows%2010%2F11-0078D6.svg" alt="Platform: Windows 10/11" />
  <a href="https://li-wen-zheng.github.io/glide-site/"><img src="https://img.shields.io/badge/官网与在线体验-glide--site-d97706.svg" alt="Website: glide-site" /></a>
</p>

> **产品官网与在线交互演示**：**[https://li-wen-zheng.github.io/glide-site/](https://li-wen-zheng.github.io/glide-site/)**
> 可直接在浏览器中互动体验纸书翻页、划词查词、AI 精读、逐词朗读与 FSRS 翻卡演示（官网源码位于本仓库 [`site/`](site/) 目录）。

---

## 核心特性

### 书库与阅读记录
- **多格式导入**：支持拖拽或选择导入 **EPUB / PDF / MOBI / AZW3 / FB2 / CBZ / TXT**，自动提取封面与元数据，按文件哈希自动去重。
- **开箱即读**：内置 18 本 Project Gutenberg 英文经典公版书，首次启动异步导入并自动归入「经典公版书」分组。
- **书架管理**：支持自定义分组、拖拽排序、搜索与状态筛选；提供**纸页 / 墨染 / 穿页**三套开合书动效（支持关闭与系统 `prefers-reduced-motion`）。
- **阅读时长热力图**：自动记录阅读分段（跨零点归入开始自然日），提供**年 / 月 / 日 24 小时**三级热力图统计。

### 沉浸式阅读与排版
- **分页与滚动双流式**：
  - **分页模式**：支持**自动 / 单页 / 双页**智能自适应分栏，提供**仿真卷页（WebGL2 拖拽卷页）/ 平滑滑动 / 直接切换**三种翻页手感。
  - **滚动模式**：章节独立渲染 + 定制滚动条，支持**章节边界惯性防误触跨章**。
- **三档全局同步主题**：**白纸 / 米黄 / 夜间**统一覆盖书库、阅读器、设置页、独立伴读窗与 Windows 原生标题栏。
- **精细排版与导航**：内嵌开源变体字形 **Literata** 与多套中英文字体栈，单书记忆字号/行距/边距；提供多级目录树、带章节刻度的进度滑条、Web Worker 全书搜索（MiniSearch）、书签、**六色四样式高亮与笔记**，以及 14 项可自定义快捷键。

### 查词、免 Key 翻译、AI 精读与独立伴读窗
- **本地离线英汉词典**：约 **91,429** 条基于 Open English WordNet 构建的词条，零延迟断网可查；支持词形还原、同源词根联想、个人释义沉淀复用，以及**本书出现次数与原文位置一键跳转**。
- **多层级轻打断查词**：支持左键**快捷查词**、**Alt 悬停微型释义气泡**、**放置查词（悬停自动右侧联动）**以及修饰键整句选取。
- **免 Key 免费句子翻译**：内置国内直连的**必应翻译（主）+ 有道翻译（备）**，支持长段自动切块与本地 SQLite 缓存；不配置任何 API Key 也能点句即译。
- **可选 AI 深度精读**：兼容任意 OpenAI 协议接口，支持语境释义、整句精读、句子主干拆解与轻量追问；流式 Markdown 渲染、本地缓存复用，API Key 通过系统 `safeStorage` 加密存储（不入库、不进日志、不随备份导出）。
- **独立伴读窗口与右侧分屏**：查词、翻译与 AI 共用独立无边框外窗，支持从主窗口拖出、**左右边缘磁吸并同步主窗移动/缩放**、置顶固定、八向调宽与拖回主窗还原；宽屏（`≥ 1200px`）下也可一键固定为右侧分栏。

### 朗读与离线发音
- **离线发音词包**：可选挂载 **44,226** 词 Opus 离线发音库（秒开、无需联网），支持「离线优先 / 仅离线 / 仅朗读」策略。
- **Edge 神经网络朗读（免 Key）**：基于 `msedge-tts`，支持整句与全书连续朗读、**逐词同步高亮**、语速与音色试听，以及可配置的本地 LRU 音频缓存。

### 间隔复习（SRS）与溯源闭环
- **双队列记忆引擎**：词卡/词组走 **FSRS v5**（`ts-fsrs`），句卡走 **D+1 / D+7 / D+30** 精读阶梯；支持每日时长预算与多语境轮换。
- **阅读与复习双向打通**：阅读正文时高亮提示「再遇见」在学词；复习卡片支持**一键回书中原位**并临时高亮原文；支持「全部卡片」筛选检索、批量管理与分组练习。

### 数据自主与导出备份
- **本地零锁定**：全部书籍、进度、笔记、复习卡片落盘在本机 `%APPDATA%\Glide\` SQLite 数据库，仅存相对路径，换机或迁移目录不失效。
- **多格式导出**：支持单本/批量书籍 **Markdown** 导出（可选高亮/笔记/阅读时长），以及复习卡 **CSV / Anki TSV / Markdown** 导出。
- **全量备份与恢复**：原子 SQLite 快照 + 书籍封面打包 Zip，恢复前自动执行 SHA-256 校验与预览。

---

## 技术栈

| 层级 | 选型 |
|---|---|
| 桌面外壳 | Electron 45（主进程 / preload 白名单 / 沙箱渲染进程分离） |
| 界面与构建 | React 19 + TypeScript 7 + Vite 8 + `electron-vite` |
| 图书渲染 | [foliate-js](https://github.com/johnfactotum/foliate-js)（MIT，git submodule）+ `pdf.js` |
| 本地存储 | Node 内置 `node:sqlite`（无需 `better-sqlite3` 原生编译） |
| 核心引擎 | `ts-fsrs` 5.x（FSRS 复习）、`minisearch`（全文搜索）、`msedge-tts`（神经朗读）、`fflate`（备份与解析） |
| 独立官网 | Vite + React + GSAP + Lenis（见 [`site/`](site/)） |

---

## 快速开始

### 下载安装包（推荐）

前往 [GitHub Releases](https://github.com/Li-Wen-Zheng/Glide/releases/latest) 下载 `Glide-0.5.4-setup.exe`（Windows 10 / 11 x64，已内置离线英汉词典、离线发音词包与 18 本英文经典公版书），双击安装即可开箱使用。

### 从源码运行（环境要求）
- **Node.js >= 22.0.0**（使用 Node 内置 `node:sqlite` 与 `--experimental-strip-types`）
- **Windows 10 / 11 x64**（主目标桌面平台）
- **Git**（需初始化 `vendor/foliate-js` 子模块）

### 克隆与运行

```powershell
# 1. 克隆仓库（含 foliate-js 子模块）
git clone --recursive https://github.com/Li-Wen-Zheng/Glide.git
cd Glide

# 若已普通 clone，补拉子模块：
git submodule update --init --recursive

# 2. 安装依赖
npm install

# 3. 启动 Electron 开发模式（热更新）
npm run dev
```

> **提示**：
> - Windows PowerShell 若受执行策略（Restricted）限制，请使用 `npm.cmd`；若终端环境变量中存在 `ELECTRON_RUN_AS_NODE=1`，请先移除（`Remove-Item Env:ELECTRON_RUN_AS_NODE`）。
> - 如国内网络下载缓慢，可按需临时使用镜像：
>   ```powershell
>   $env:ELECTRON_MIRROR = 'https://npmmirror.com/mirrors/electron/'
>   $env:ELECTRON_BUILDER_BINARIES_MIRROR = 'https://npmmirror.com/mirrors/electron-builder-binaries/'
>   npm install --registry=https://registry.npmmirror.com
>   ```
> - 也可运行 `npm run dev:web` 在浏览器中快速预览 UI（无本地 SQLite，词典与复习能力降级）。

### 打包 Windows 安装包

```powershell
npm run build        # 类型检查 + 构建到 out/
npm run build:dir    # 生成免安装目录到 release/win-unpacked/
npm run build:win    # 生成 NSIS 安装包到 release/Glide-<version>-setup.exe
```

---

## 离线词库与发音包

出于仓库体积考量，词库与发音包的 `.db` 文件不直接提交到 Git（应用在未放置 `.db` 时仍可完整启动阅读、免 Key 翻译、AI 精读与 Edge 朗读）：

| 资源路径 | 内容说明 | 生成方式 |
|---|---|---|
| `resources/dict/dict_v0.4.1.db` | 约 91,429 词条英汉离线词库（约 36 MB） | 运行 `node scripts/build-dict-v2.mjs --help` 查看构建流程（依赖 OEWN 2025 与 OpenAI 兼容 API） |
| `resources/dict-audio/dict_audio_v0.4.0.db` | 44,226 词 Opus 离线发音词包（约 166 MB） | 运行 `npm run fetch:kokoro` 后执行 `npm run build:audio`，或使用 `scripts/build-dict-audio-from-raw.py` |

将对应 `.db` 放到 `resources/dict/` 与 `resources/dict-audio/` 后，运行 `npm run dev` 或 `npm run build:win` 即可自动识别并打包（打包清单见 [`electron-builder.yml`](electron-builder.yml)）。

---

## 常用命令

| 命令 | 说明 |
|---|---|
| `npm run dev` | 启动 Electron 开发环境 |
| `npm run dev:web` | 启动浏览器 UI 预览 |
| `npm run typecheck` | 全量 TypeScript 类型检查（渲染层 + 主进程） |
| `npm run test:unit` | 运行全部纯函数与回归单测（不启动 Electron） |
| `npm run build` | 类型检查并构建到 `out/` |
| `npm run build:win` | 构建并生成 Windows NSIS 安装包 |
| `npm run smoke` | 主链路 E2E 冒烟（需先以 `--remote-debugging-port=9222` 启动应用） |

### 独立官网工程（`site/`）

```powershell
cd site
npm install
npm run dev      # 本地预览官网 http://127.0.0.1:5173
npm run build    # 构建静态站点到 site/dist/
```

---

## 项目结构

```text
Glide/
├── src/
│   ├── core/          平台无关纯逻辑（类型契约、FSRS、AI 提示词、翻译、分词、伴读几何、导出）
│   ├── main/          Electron 主进程（SQLite 仓储、IPC、词库/词包/TTS/翻译/备份/伴读窗服务）
│   ├── preload/       window.api 安全白名单桥接
│   └── renderer/      React 渲染层（书库、阅读器、复习页、伴读窗、组件、样式、Web 预览适配）
├── scripts/           单测、CDP 冒烟测试、词库与发音包构建脚本、图标与测试书生成脚本
├── resources/         随包资源（18 本公版 EPUB、词库与发音包许可/署名及本地 db 目录）
├── site/              独立产品官网工程（Vite + React）
├── docs/              架构设计、实现决策记录（ADR）、开发手册与视觉规范
├── vendor/foliate-js/ 电子书渲染引擎子模块（MIT，通过 Vite 插件构建期注入补丁）
├── build/             应用图标与打包资源
└── test-books/        自动化测试样书
```

---

## 本地数据目录

桌面版运行期数据全部存放在 `%APPDATA%\Glide\`（由 [`src/main/paths.ts`](src/main/paths.ts) 统一管理）：

- `glide.db` —— 书目、阅读进度、书签、高亮/笔记、复习卡片与记录、设置、阅读时长分段
- `library/books/`、`library/covers/` —— 导入的电子书文件与原始封面
- `cache/covers/`、`cache/tts/` —— 封面缩略图与朗读音频 LRU 缓存（可安全重建）
- `logs/main.log` —— 主进程运行与异常日志

---

## 文档索引

- **开发与架构**：[10 开发环境与命令手册](docs/10-开发环境与命令手册.md) · [11 实现决策记录](docs/11-实现决策记录.md) · [05 技术架构与数据模型](docs/05-技术架构与数据模型.md)
- **产品与算法**：[04 产品功能设计](docs/04-产品功能设计.md) · [12 视觉与动效设计](docs/12-视觉与动效设计.md) · [15 复习系统设计](docs/15-复习系统设计.md) · [06 AI 接入与提示词模板](docs/06-AI接入与提示词模板.md)
- **数据与生态**：[02 开源生态与授权盘点](docs/02-开源生态与授权盘点.md) · [25 词库覆盖报告](docs/25-词库v0.4.0覆盖报告.md) · [26 音频供给与延迟预算](docs/26-音频供给与延迟预算.md) · [27 官网制作记录](docs/27-官网制作记录.md)

---

## 开源协议与第三方归属

- **主应用源码**：采用 **[MIT License](LICENSE)** 开源。
- **词库与发音包数据归属**：详见 [`resources/dict/ATTRIBUTIONS.md`](resources/dict/ATTRIBUTIONS.md)（Open English WordNet 2025 CC BY 4.0、wordfreq CC BY-SA 4.0、ipa-dict MIT/ISC、CMUdict BSD-2-Clause）与 [`resources/dict-audio/ATTRIBUTIONS.md`](resources/dict-audio/ATTRIBUTIONS.md)（Chatterbox Turbo MIT）。
- **内嵌字体**：Literata 遵循 SIL Open Font License 1.1（见 [`src/renderer/src/assets/fonts/OFL.txt`](src/renderer/src/assets/fonts/OFL.txt)）。
- **独立官网工程（`site/`）**：不参与桌面应用构建，使用了 GSAP（Webflow 标准免费许可）与开源自托管字体，完整许可清单见 [`site/THIRD_PARTY_LICENSES.md`](site/THIRD_PARTY_LICENSES.md)。
