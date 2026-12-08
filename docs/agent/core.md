# `src/core/` — 平台无关纯逻辑

返回总索引：[AGENTS.md](../../AGENTS.md) · 主进程见 [main.md](main.md) · 渲染层见 [renderer.md](renderer.md)

> 改完相关代码后，按 [AGENTS.md](../../AGENTS.md) 的「每次任务完成后的必做事项」同步更新本文件。

规则：**不 import electron，不 import `node:` 内置模块**，浏览器与 Node 都能直接跑。

| 文件 | 作用 |
|---|---|
| `types.ts` | 全局类型契约与默认值：`AppApi`、Book、ReaderStyle、Highlight、Card、AI/TTS/免费翻译/交互/伴读独立窗配置、IPC 入参出参等 |
| `companion.ts` | 伴读独立窗口纯几何逻辑：主窗口左右边缘磁吸/解吸、工作区裁剪、拖回主窗热区判定、八向缩放与吸附态调宽 |
| `utils.ts` | 纯工具函数：`clamp`、`toArrayBuffer` 等平台无关底层辅助 |
| `shortcuts.ts` | 阅读器可配置快捷键：动作定义、默认表、绑定匹配/格式化、坏数据清洗 |
| `reading-time.ts` | 阅读时长聚合、跨零点归属（算开始那天）、日历热力图分桶 |
| `translate.ts` | 免 Key 免费句子翻译纯逻辑：语种自动判向、分块切分、微软必应/网易有道中国站回包解析 |
| `ai/prompt.ts` | 划词解释提示词模板与消息组装（三段式输出结构） |
| `ai/stream.ts` | OpenAI 兼容协议的 SSE 流式对话（主进程与浏览器共用，只用 fetch/TextDecoder/AbortSignal） |
| `epub/metadata.ts` | 把 foliate 解析出的 title/author 多种形态拍平成可入库元数据 |
| `epub/style.ts` | 由 `ReaderStyle` 生成注入书页 iframe 的 CSS（字号/行高/主题/字体/排版微调）与文档语言补全 `resolveDocumentLang` |
| `export/markdown.ts` | 书籍 Markdown 导出：笔记/高亮、阅读时长、每日明细可独立勾选 |
| `export/reviewCards.ts` | 复习卡片导出：CSV / TSV（Anki 友好）/ Markdown |
| `srs/schedule.ts` | FSRS 封装（锁 `ts-fsrs@5.x`，不要升 6：engines 要求 Node >= 24） |
| `srs/grade.ts` | 评分映射：自评 + 揭示深度 + 反应时间 → Again/Hard/Good/Easy |
| `srs/queue.ts` | 每日队列组装：到期卡、预算截断、学习步插队、句子队列上限 |
| `srs/context.ts` | 合并多语境并去重，保留最完整元信息 |
| `text/sentence.ts` | 从文字中找「光标所在的那一句」（边界用例被 `smoke:sentence` 钉死） |
| `text/morphology.ts` | 英文词形拆解，产出词库中可能存在的词根候选（同源词提示） |
| `text/cardKind.ts` | 判定 word / phrase / sentence（建卡与迁移共用） |

相关改动步骤见 [conventions.md](conventions.md)。
