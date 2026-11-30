---
name: ayreader-reference
description: Use when implementing or changing AYreader (E:\AYreader) animations or phase-2 features — page turn, open/close book, panels, selection menu, toasts, review, highlights/notes, AI streaming, TTS, full-text search, sync/backup, Anki export — or when asked to borrow/reference a project or skill. Routes to docs/14-AI参考库.md, the local implementation files, and license-checked external references; enforces AYreader's open-source-and-commercial library policy, reduced-motion, and verification rules. 触发词：翻页、开书、合书、划词、动效、面板、轻提示、复习、高亮、笔记、朗读、搜索、同步、Anki、参考、借鉴。
---

# AYreader 参考路由器

**目的**：做 AYreader 的动效或二期功能前，先找本地实现和外部参考，不要从零硬想。

本文件在 `<repo>/.dsh/skills/ayreader-reference/`，仓库根是向上三级。
完整参考库：`<repo>/docs/14-AI参考库.md`（下称 `docs/14`）。

## 0. 用 / 不用

**用**：翻页、开书/合书、浮层/菜单、toast、复习/列表动效；高亮/笔记、AI 对话、TTS、全文搜索、备份/同步、Anki 导出；用户说「参考/借鉴/找个项目看看」。

**不用**：纯 bug 修复（不涉及交互动效）、纯数据迁移、纯打包发布、与 AYreader 无关的任务。

## 1. 五步流程

1. **找本地实现**：按 §3 路由表读对应文件；至少读 `docs/12` 的相关段落和 `docs/11` 的对应决策（D29/D32 等）。
2. **查参考**：只读 `docs/14` 对应小节，不整篇灌入；外部项目按「授权」列决定能不能借代码。
3. **定路线**：按 §4 决策树选最小方案；先用现有 CSS/WAAPI 试，解决不了就引库，别为省一个依赖硬写。
4. **最小改动**：先跑通一条路径，再加降级/边界；一次只改一个动效主题或一个功能。
5. **验证并回写**：按 §5 跑检查；行为/时长变了就更新 `docs/12`，取舍写进 `docs/11`，并在回复里说明参考了什么。

## 2. 硬规则

- **先读后写**：不读现有实现就改，最容易破坏已经调好的时序（开书/合书、翻页首帧、面板与滚动隔离）。
- **授权**：MIT/BSD/Apache 可读可改写，保留声明；AGPL/GPL 只读行为与公开说明，**不复制、不逐行翻译**；许可证不清就不碰。详见 `docs/14 §1`。
- **依赖（准入已放开）**：允许引入**开源且可免费商用**的库——MIT / Apache-2.0 / BSD / ISC 这类 OSI 许可都行。
  引入前过三关：① 许可允许商用与再分发；② 体积/首屏代价说得清（gzip 增量，别只报安装包大小）；
  ③ 有降级或可关闭（动效要有 `prefers-reduced-motion`）。引入后必须：锁精确版本（`-E`，和现有依赖一致）、
  在 `docs/11` 记一条（用途/体积/回退路径）、更新 `docs/12` 或 `docs/14` 的现状描述、跑 typecheck + build + 对应 smoke。
  **不引**：非 OSI 许可（如 GSAP 的 no-charge 许可）、AGPL/GPL、来源或许可不清的包。
- **减少动效**：任何新动效必须有 `prefers-reduced-motion: reduce` 降级；没有降级不算完成。
- **阅读优先**：动画不能阻塞翻页/输入/滚动，不能在正文上做持续环境动画，不能让浮层打开时背后翻页。
- **保留语义**：`global.css` 的 token（`--ease-*`、`--dur-*`）和 `docs/12` 里的时长/节奏是产品决定；要改先说明理由并更新文档。
- **一次一件事**：不要在一个改动里同时换缓动、改布局、加新功能。
- **文档单一真相**：skill 只做路由；细节以 `docs/14` 与 `docs/12` 为准，冲突时先改文档。

## 3. 路由表

| 任务 | 先读本地 | docs/14 |
|---|---|---|
| 翻页 | `src/renderer/src/lib/page-turn.ts`、`pages/Reader.tsx`、`styles/reader.css`、D29 | §2.1 |
| 开书/合书 | `components/BookFigure.tsx`、`lib/book-stage.ts`、`book-opening.css`、`book-closing.css`、D32 | §2.2 |
| 划词菜单 | `components/SelectionMenu.tsx`、`styles/menu.css` | §2.3 |
| 面板/设置 | `components/SettingsDialog.tsx`、`styles/ui.css`、`styles/reader.css` | §2.3 |
| 轻提示 | `components/Toast.tsx`、`styles/toast.css`、D26 | §2.4 |
| 复习/列表 | `pages/Review.tsx`、`pages/Vocab.tsx`、`pages/Library.tsx`、D45（列表补间） | §2.5 |
| 高亮/笔记 | `lib/selection.ts`、foliate overlayer、D19/D23/D24 | §3.1 |
| AI 对话 | `components/AiPanel.tsx`、`core/ai/stream.ts`、`main/services/ai.ts` | §3.2 |
| TTS | 目前只有系统 TTS，见 D28 | §3.3 |
| 全文搜索 | 无 | §3.4 |
| 备份/同步 | SQLite + 本地文件，无备份入口 | §3.5 |
| Anki/多窗口/设置 | `main/services/srs.ts`、`main/index.ts` | §3.6 |

## 4. 技术路线决策树

- **只改时长/曲线/阴影/折痕** → 现有 CSS/WAAPI + token；不查外部项目。
- **旧页和新页必须同时出现**（翻页） → Electron `capturePage` 截图 / View Transitions 快照；先做 flag 原型，保留现有 fallback。
- **共享元素/卡片飞到中央**（开书/合书） → 现有 `BookFigure` 几何 + FLIP 思路；不要两套动画各写一遍。
- **浮层要贴选区/窗口边缘** → `@floating-ui/dom`（MIT，virtual element + flip/shift）；也可以只借模式手写。
- **列表插入/删除/重排** → `@formkit/auto-animate`（已在用，只开 remove/remain，入场仍归 `card-in`）；不要逐项 keyframe。
- **拖拽/跟手/回弹** → Pointer Events + WAAPI；复杂手势用 `@use-gesture/react`（MIT），物理回弹再上 motion（MIT）。
- **AI 流式** → 先改本地 `core/ai/stream.ts`；SSE 边界对照 `eventsource-parser`（MIT）。
- **高亮** → `CFI + quote + prefix/suffix`，overlayer 渲染；不要只存 CFI。
- **TTS** → 先 Web Speech API 做 MVP；要本地神经 TTS 再评估 kokoro-js（Worker、缓存、降级）。
- **全文搜索** → `minisearch`（MIT）放 Worker，每书一个索引；不要主线程扫全库。
- **同步/备份** → manifest + 原子写 + 冲突副本；不要直接同步打开的 SQLite。

## 5. 验证

```powershell
npm.cmd run typecheck
npm.cmd run build
npm.cmd run smoke
```

- `smoke` 需要应用带 `--remote-debugging-port` 启动；见 `docs/10` §7。
- 动效至少看开始 / 20% / 50% / 80% / 结束五帧；只看最终状态会漏掉闪跳。
- 减少动效用 CDP：`Emulation.setEmulatedMedia` 设 `prefers-reduced-motion: reduce`；确认内容仍可见。
- 翻页专项：首翻（无缓存）、截图失败、窗口不可见、面板打开、连续快速翻页、web/iOS fallback。
- 浮层专项：窗口边缘、滚动跟随、Esc、焦点归还、背景不滚动。
- 性能：只动 `transform`/`opacity`；长章节连续翻页无 >50ms 长任务。
- 新依赖：`npm ls <pkg>` 确认版本锁死，`node -p "require('<pkg>/package.json').license"` 确认许可，
  跑一次 `npm run build` 记录 bundle 增量（对比 `out/renderer/assets/index-*.js`）。

## 6. 收尾

1. 行为、时长、曲线有变化 → 更新 `docs/12` 的表格与实现地图。
2. 有取舍/回退 → 写进 `docs/11`（格式参考 D29/D32）。
3. 回复里写清：参考了哪个项目、借了什么、没借什么；没跑过的测试要明说。
4. 不提交无关改动；`git diff` 只包含本任务文件。

## 7. 立即停止

- 要整段复制 AGPL/GPL 代码，或许可证不清。
- 许可证不允许商用、或来源不明（GSAP 的 no-charge 许可、无 LICENSE 的仓库）；改 DSH profile、装第三方 skill/MCP 仍要先问用户。
- 要做真卷曲但 foliate-js 翻页层未验证，或截图/fallback 边界没测。
- 没有 CDP/Electron 环境却要声称「动画已验证」。
- 任务范围从「一个动效/一个功能」扩成重写阅读器。
