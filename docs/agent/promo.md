# 宣传片工程 `promo/`

返回总索引：[AGENTS.md](../../AGENTS.md)

> 改完相关代码后，按 [AGENTS.md](../../AGENTS.md) 的「每次任务完成后的必做事项」同步更新本文件。

独立 Remotion（4.x + React 19）宣传片视频工程，不参与 Electron 主应用构建。所有配乐与转场/交互音效均通过纯离线合成 CLI **`genny`**（[`ogomez92/genny`](https://github.com/ogomez92/genny)）按 JSON 乐谱程序化合成，无外部音频采样或 AI 音频模型依赖。

## 规格与节拍对齐

- 分辨率与帧率：`1920 × 1080` @ `30 fps`，总时长 `54.0s`（`1620` 帧）。
- 节拍网格：`120 BPM`，`1` 拍 = `15` 帧（`0.5s`），`1` 小节 = `60` 帧（`2.0s`），共 `27` 小节，所有场景切换与音效落点均严格卡拍。

## 结构与职责

| 路径 | 作用 |
|---|---|
| `promo/package.json` | 独立 Remotion 工程脚本：`dev`、`preview`、`build`、`audio`、`render`、`render:cli`、`stills`、`typecheck`、`lint` |
| `promo/remotion.config.ts` | Remotion CLI 配置（Rspack、JPEG 帧输出、默认 2s premount） |
| `promo/audio/compose.py` | 生成 27 小节 120 BPM 主配乐乐谱 `audio/score.json` 与 12 个音效批处理 `audio/sfx.json` |
| `promo/audio/score.json` / `sfx.json` | `genny` 渲染规格文件，输出到 `public/audio/music.wav` 与 `public/audio/sfx/*.wav` |
| `promo/public/shots/*.webp` | 复用自 `site/public/shots/` 的高分产品截图 |
| `promo/public/icon.png` | 复用自 `build/icon-source.png` 的应用图标 |
| `promo/public/audio/` | `genny` 离线合成的 54s 主配乐与 12 个 SFX（`whoosh`/`swoosh`/`impact`/`pop`/`click`/`tick`/`page`/`flip`/`typing`/`chime`/`sparkle`/`whoosh_down`） |
| `promo/scripts/render.mjs` | 基于 `@remotion/bundler`（Rspack）+ `@remotion/renderer` 的渲染与关键帧导出脚本 |
| `promo/scripts/preview.mjs` | 打包静态 Remotion Studio 到 `promo/build/` 并启动支持 HTTP Range 与 `POST /api/save-render` 自动落盘保存的本地预览服务（默认端口 `3100`） |
| `promo/src/index.ts` / `Root.tsx` | Remotion 入口，注册 `GlidePromo` 合成（`1920×1080`, `30fps`, `1620` 帧） |
| `promo/src/GlidePromo.tsx` | 主时间轴编排：挂载 `AudioTrack`、11 个按节拍切分的 `Sequence` 场景与底部进度细线 |
| `promo/src/AudioTrack.tsx` | 主配乐 + 41 条帧级精准对齐的 `genny` 音效轨道 |
| `promo/src/fonts.ts` / `theme.ts` | 自托管字体栈（Newsreader / Inter / JetBrains Mono / Noto Sans SC / Noto Serif SC）与与主应用同源的暖纸/夜读设计 Token、缓动与节拍工具 |
| `promo/src/components/Primitives.tsx` | 公共动效基元：`Backdrop`、`RevealLine`、`SectionTag`、`Pill`、`AppWindow`、`GoldenStar`、`BeatProgressBar` |
| `promo/src/scenes/Scene01ColdOpen.tsx` | 01 开场钩子（0–120f）：痛点引入 + 第 2 小节四拍快切词闪 + 金星爆闪转场 |
| `promo/src/scenes/Scene02HeroReveal.tsx` | 02 品牌落点（120–240f）：第 3 小节 Drop 亮相 Glide · 通阅溯源与 3D 浮空应用视窗 |
| `promo/src/scenes/Scene03LibraryThemes.tsx` | 03 书库与三档主题（240–360f）：7 种格式直拖、18 本经典公版书 + 白纸/米黄/夜间斜切切换 |
| `promo/src/scenes/Scene04ImmersiveReader.tsx` | 04 沉浸阅读（360–480f）：WebGL2 仿真卷页光影模拟 + 右侧六色四样式高亮与批注抽屉 |
| `promo/src/scenes/Scene05OfflineDict.tsx` | 05 离线词典（480–600f）：91,429 词条动态计数 + 悬停查词与「本书出现 6 次」溯源展示 |
| `promo/src/scenes/Scene06AiCompanion.tsx` | 06 翻译、AI 精读与磁吸伴读窗（600–840f）：前 4 秒展示免 Key 翻译与 AI 拆解流式扫描；后 4 秒动态演示独立无边框伴读窗磁吸贴边与同步随动 |
| `promo/src/scenes/Scene07VoiceTTS.tsx` | 07 离线发音与朗读（840–960f）：44,226 词 Opus 词包 + Edge 神经网络逐词卡拉 OK 高亮与 32 柱节拍频谱 |
| `promo/src/scenes/Scene08FsrsReview.tsx` | 08 FSRS v5 复习（960–1080f）：真 3D 透视翻卡 + 「一键回到书中原位」与全部卡片管理预览 |
| `promo/src/scenes/Scene09LocalHeatmap.tsx` | 09 本地优先与热力图（1080–1200f）：间奏静谧段，真实阅读时长弹窗 + 动态发光 26×7 热力图 + 本地隐私三卡 |
| `promo/src/scenes/Scene10RapidMontage.tsx` | 10 快节奏全能蒙太奇（1200–1440f）：4 组 1 秒核心指标冲击切 + 节拍逐卡落位的 3×2 功能 Bento 墙 |
| `promo/src/scenes/Scene11Outro.tsx` | 11 品牌收尾定版（1440–1620f）：轨道金环、图标与仓库/官网地址，配合音乐尾声淡出 |

## 常用命令

```powershell
cd promo
npm run audio        # 重新运行 compose.py 并用 genny 合成主配乐与全部 SFX
npm run preview      # 构建并启动静态 Remotion Studio（http://127.0.0.1:3100/GlidePromo，支持浏览器内直接 Render）
npm run dev          # 启动交互式 Remotion Studio（热更新，需正常 Windows 终端环境）
npm run render       # 导出 1080p 30fps H.264 + AAC 成片到 promo/out/glide-promo.mp4
npm run stills       # 导出 16 张关键帧 PNG 到 promo/out/stills/
npm run lint         # ESLint + TypeScript 检查
```
