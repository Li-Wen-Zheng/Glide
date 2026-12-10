# 脚本、资源与词库构建

返回总索引：[AGENTS.md](../../AGENTS.md) · 验证命令见 [testing.md](testing.md)

> 改完相关代码后，按 [AGENTS.md](../../AGENTS.md) 的「每次任务完成后的必做事项」同步更新本文件。

## `scripts/`

| 文件 | 作用 |
|---|---|
| `e2e-smoke.mjs` | 主冒烟：导入、阅读、翻页、目录、排版、进度、主题 |
| `selection-smoke.mjs` | 划词/选句/扩选/菜单/查词/复习预览 |
| `review-smoke.mjs` | 复习全链路 + 本书出现次数 |
| `tts-smoke.mjs` | 朗读逐词高亮、暂停/恢复/停止、缓存 |
| `ai-smoke.mjs` | AI 配置、流式、缓存（需要真实 Key） |
| `dict-smoke.mjs` / `dict-panel-smoke.mjs` / `dict-audio-smoke.mjs` | 词库数据、查词 UI、词包发音 |
| `features-smoke.mjs` | 仿真翻页、阅读时长、Markdown 导出（需 `GLIDE_ALLOW_EXPLICIT_PATHS=1`） |
| `opt-features-smoke.mjs` / `opt-v2-smoke.mjs` | 可优化项端到端专项 |
| `opt-v2-test.mjs` / `reading-time-export-test.mjs` | 纯函数单测（语境轮换、导出、时长） |
| `layout-spread-test.mjs` | 书内排版 CSS 与单双页切换阈值纯函数单测 |
| `scroll-boundary-test.mjs` | 滚动模式章节独立边界跨章（防惯性连跳、亚像素容差）纯函数单测 |
| `translate-lookup-test.mjs` | 免 Key 免费翻译解析/切块与快捷查词/放置查词默认配置纯函数单测 |
| `companion-window-test.mjs` | 伴读独立窗口边缘吸附、迟滞解吸、拖回主窗与八向调宽纯函数单测 |
| `window-state-test.mjs` | 主窗口尺寸/位置/最大化状态清洗、DWM 边框容差、多屏与拔屏回落纯函数单测 |
| `desktop-conventions-test.mjs` | 阅读跳转历史栈、外部打开/Jump List 参数解析、SemVer 版本比较与自动备份/外观配置归一化纯函数单测 |
| `encounter-test.mjs` | 「再遇见」单词与多词词组匹配、跨行内标签画线 Range、点击命中与 SQLite 仓库集成单测 |
| `ai-terms-history-test.mjs` | AI 精简三段式精读提示词（`explain.v6`，固定搭配融入分句拆解）、AI 词条解析与多句文章原句联动匹配、侧边查询历史栈纯函数单测 |
| `bookmark-sentence-test.mjs` | 句末书签 V15→V16 迁移与仓库读写、三主题六色 `/` CSS、句末折叠 CFI 与书页内精确坐标绘制回归单测 |
| `srs-test.mjs` | FSRS 六条评分映射与队列预算 |
| `sentence-smoke.mjs` / `selection-rects-smoke.mjs` | 选句边界 / 行盒合并纯函数回归 |
| `build-dict.mjs` | v0.3 英汉词库构建脚本（OEWN 义项骨架 + AI 翻译中文释义） |
| `build-dict-v2.mjs` | v0.4.x 英汉词库构建脚本：翻译记忆 + 唯一英文定义批处理翻译，中间产物落 `scripts/.cache/dict-v2/` |
| `dict-prep-wordfreq.py` | 词表/词频数据准备（Python） |
| `build-dict-audio.mjs` | CPU 版词音频构建：HeadTTS 载句裁词 → 削静音/响度 → Opus → SQLite 词包 |
| `build-dict-audio-from-raw.py` | 从原始 wav 包重建词包（后处理/建库） |
| `fetch-kokoro.mjs` | 下载并校验 Kokoro/HeadTTS 构建资源到 `scripts/.cache/kokoro/` |
| `headtts-spike.mjs` | Kokoro 小样本试听 Spike（20 词 + 3 句） |
| `gpu-app/` | Electron + WebGPU 版 GPU 合成器（`main.mjs` / `renderer.mjs` / `preload.cjs` / `index.html`） |
| `lib/dict-audio-core.mjs` | 音标规划、载句、裁切、削静音、响度、Opus、进度（CPU/GPU 共用） |
| `lib/kokoro-ipa.mjs` | IPA → Kokoro(Misaki) 音素归一化 |
| `lib/wav.mjs` | 最小 16-bit PCM WAV 解析/编码/裁切/电平 |
| `make-icon.py` / `make-test-book.py` | 生成图标（默认只输出桌面图标，可选 `--with-ios`）/ 生成测试 EPUB |
| `dict/wordlist.txt` / `dict/function-words.json` | 词库构建词表与功能词表 |
| `.cache/` | 构建中间产物（已 gitignore） |

词包构建顺序：`npm run fetch:kokoro` → `npm run build:audio`，或通过 `scripts/build-dict-audio-from-raw.py` 从原始 WAV 打包。

## 资源

| 路径 | 内容 |
|---|---|
| `resources/dict/dict_v0.4.1.db` | 当前发布的英汉词库（约 9.1 万词条）；db 不进 git |
| `resources/dict/ATTRIBUTIONS.md` | 词库数据来源与许可（OEWN / WordNet / wordfreq / ipa-dict / CMUdict） |
| `resources/dict-audio/dict_audio_v0.4.0.db` | 离线发音词包，44,226 词（短语无音频），约 166MB；db 不进 git |
| `resources/dict-audio/{LICENSE,ATTRIBUTIONS.md,manifest.json}` | 词包许可与清单 |
| `resources/books/*.epub` | 18 本公版英文预置书，首次启动异步导入一次 |
| `test-books/glide-sample.epub` | 冒烟样书 |
| `build/*.png` `build/*.ico` | 应用图标与 electron-builder 资源 |

升级词库/词包时同步修改 `electron-builder.yml` 的 `extraResources.filter` 版本号与 `README.md`；许可/署名文件必须一起更新。
