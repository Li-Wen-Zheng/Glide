# 官网 `site/`

返回总索引：[AGENTS.md](../../AGENTS.md)

> 改完相关代码后，按 [AGENTS.md](../../AGENTS.md) 的「每次任务完成后的必做事项」同步更新本文件。

独立 Vite + React 官网工程，不参与 Electron 主应用构建。许可边界见 `site/THIRD_PARTY_LICENSES.md`（使用 GSAP Webflow 标准免费许可与开源自托管字体）。

## 结构与职责

全站采用**章节式长页 + 真实交互演示**，三档纸色（白纸 / 米黄 / 夜间）与应用同源，首页即可翻书页、点词查词、听朗读、评复习卡。

| 路径 | 作用 |
|---|---|
| `site/package.json` | 独立 Vite + React 工程；`npm run dev` / `build` / `preview` / `shots` |
| `site/vite.config.ts` | `base: './'`；构建时把 GSAP/lenis/lucide 许可声明贴回入口 chunk |
| `site/src/main.tsx` | 等字体加载完成后再挂载（避免首屏排版跳动） |
| `site/src/App.tsx` | ThemeProvider + Intro + Masthead + ProgressRail + Hero + Ticker + 9 个章节 |
| `site/src/components/Intro.tsx` | 开场幕布（品牌 + 金线，约 1 秒后掀起） |
| `site/src/components/Masthead.tsx` | 固定顶栏：章节导航（≤1120px 收进章节菜单）、三档纸色切换、下载 CTA；滚到「本地」章节自动换夜色玻璃 |
| `site/src/components/ProgressRail.tsx` | 右侧竖向进度书签，读取 `usePageProgress` |
| `site/src/components/Hero.tsx` + `hero.css` | 首屏：4 行标题、3D 布面书、4 张浮动卡、金色溯源路径、鼠标视差、滚动淡出 |
| `site/src/components/BookObject.tsx` | 纯 CSS 3D 书；悬停封面掀开露出扉页，首屏与封底复用 |
| `site/src/components/Ticker.tsx` + `ticker.css` | 首屏下方的无限跑马灯（格式、主题、伴读窗、免 Key 翻译、词库、朗读、复习……） |
| `site/src/components/SectionHead.tsx` | 章节页眉：序号、英文标签、标题、导语、右侧附注 |
| `site/src/components/Prose.tsx` | 把英文段落渲染为可点词；支持 Alt 悬停、词形还原、高亮「再遇见」 |
| `site/src/sections/LibrarySection.tsx` + `library.css` | 01 书库：真实截图 4 个标签页、三主题叠化、可点热点 |
| `site/src/sections/ReaderSection.tsx` + `reader.css` | 02 阅读：**真实 DOM 书页**可翻页；字号/行距/字体/纸色/单双页/仿真·平滑·直接翻页、目录、全文搜索、书签、点词气泡 |
| `site/src/sections/LookupSection.tsx` + `lookup.css` | 03 划词：本地词库面板、本书出现 N 次、个人释义、Alt 悬停、Shift 整句翻译/AI、加入复习 |
| `site/src/sections/AiSection.tsx` + `ai.css` | 04 AI 精读：流式输出、逐句精读/句子主干/一词多义、追问两轮、自己的 Key 与缓存 |
| `site/src/sections/TtsSection.tsx` + `tts.css` | 05 朗读：浏览器语音逐词高亮；无语音时时间轴兜底；语速、音色、波形、播放控制 |
| `site/src/sections/ReviewSection.tsx` + `review.css` | 06 复习：3D 翻卡、倾斜、评分/撤销、单词/句子队列、全部卡片、CSV/TSV/MD 导出 |
| `site/src/sections/LocalSection.tsx` + `local.css` | 07 本地优先：数字滚动、364 格阅读热力图、数据目录、夜色顶栏、隐私三卡、山与金路 |
| `site/src/sections/DetailsSection.tsx` + `details.css` | 08 细节：14 张可动手 bento 卡（Alt 悬停、再遇见、静默收词、同源词、开合动效、单双页、导出、快捷键、书脊、独立伴读窗磁吸贴边、免 Key 翻译……） |
| `site/src/sections/DownloadSection.tsx` + `download.css` | 09 封底（v0.6.1 · MIT 开源）+ 深色页脚 |
| `site/src/data/chapter.ts` | 《傲慢与偏见》第七章公版节选、词条、全书出现位置、复习卡、AI 模板 |
| `site/src/data/sections.ts` | 章节 id / label，导航与进度条共用 |
| `site/src/data/shots.ts` | 截图清单读取；按 `import.meta.env.BASE_URL` 解析，适配子路径部署 |
| `site/src/generated/shots.json` | 截图清单，由截图流程生成 |
| `site/public/shots/*.webp` | 产品截图（当前 27 张） |
| `site/scripts/optimize-shots.mjs` | 截图转 webp / 压缩 |
| `site/src/styles/tokens.css` / `base.css` | 与应用同源的设计变量、三档主题、版心、按钮、章节头、导航、进度条、滚动揭示、View Transition 主题切换 |
| `site/src/lib/theme.tsx` | 三档主题 + localStorage + 圆形揭幕（不支持时直接换色） |
| `site/src/lib/speech.ts` | speechSynthesis 封装；boundary 逐词高亮，失败兜底；同一时间只允许一个声音 |
| `site/src/lib/demo-store.ts` | 跨章节演示状态：划词加入复习 → 复习队列；复习「回书中原位」→ 划词高亮 |
| `site/src/lib/usePageProgress.ts` | 一条 scroll 监听喂顶栏高亮、进度书签、玻璃态 |
| `site/src/lib/useReveal.ts` | `data-reveal` 的 IntersectionObserver；锚点跳过后补揭示 |
| `site/src/lib/useTypewriter.ts` / `useCountUp.ts` / `useMediaQuery.ts` / `useReducedMotion.ts` | 流式、计数、断点、减少动效 |
| `site/src/lib/download.ts` | 复习卡 / Markdown / TSV 示例的本地下载 |
| `site/src/lib/gsap.ts` / `scroll.ts` / `useGsap.ts` | GSAP 插件注册、Lenis 平滑滚动与 ScrollTrigger 同步 |
| `site/src/generated/` / `site/dist/` | 截图清单与构建产物（`site/dist/` 已 gitignore） |

## 动效与交互约束

- 首屏 `Intro` 只是「翻开」的动作，不做加载页；约 1 秒后必须让出内容。
- 所有滚动揭示、翻卡、主题切换都遵守 `prefers-reduced-motion`；减少动效时直接给终值。
- 不要给 `body` 设 `overflow: hidden`（会让 `position: sticky` 失效）；横向裁切用 `overflow-x: clip`。
- 翻页、查词、朗读、复习演示用**真实 DOM 与共享数据**，不要换成视频或纯截图。
- 词典、复习卡的导出、朗读等能力在浏览器里是「演示」；文案不得暗示网页版具备完整 App 能力。
- 新增章节时同步 `data/sections.ts`、`Masthead`、`ProgressRail` 与 `docs/27`。
- 触屏（≤1120px / ≤620px）：顶栏章节导航收进“章节菜单”，菜单内附带纸色切换；查词面板改成底部抽屉 + 遮罩；可点词的纵向命中区扩大；阅读工具栏与翻页按钮至少 32px；下载页隐藏会遮挡书本的小提示。改移动样式时同时看 390×844 与 960×900。

## 命令与部署

```bash
cd site
npm run dev      # http://127.0.0.1:5173
npm run build    # typecheck + 产物在 site/dist
npm run preview  # 预览构建产物
npm run shots    # CDP 截图 + WebP + 模糊占位清单
```

公开演示站点：https://li-wen-zheng.github.io/glide-site/ （GitHub Pages 仅部署 `site/dist` 构建产物，子路径资源均使用相对路径 / `import.meta.env.BASE_URL`）。

若本机 `site/node_modules/@typescript/typescript-win32-x64` 的 `tsc` 原生二进制报 `lib.d.ts does not exist`，可在仓库根用 `npx tsc -p site/tsconfig.json --noEmit` 做类型检查，构建用 `npx vite build`。
