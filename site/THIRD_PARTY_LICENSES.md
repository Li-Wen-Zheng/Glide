# 第三方许可清单

本站（`site/`）用到的全部第三方代码、字体与素材。全部可商用，无版权纠纷。

## 运行时依赖

| 包 | 版本 | 许可 | 用途 |
| --- | --- | --- | --- |
| [gsap](https://www.npmjs.com/package/gsap) | 3.15.1 | [Webflow 标准免费许可](https://gsap.com/standard-license)（含商用） | 滚动动效：ScrollTrigger / SplitText / DrawSVGPlugin / CustomEase / ScrambleTextPlugin |
| [lenis](https://www.npmjs.com/package/lenis) | 1.3.30 | MIT | 平滑滚动 |
| [lucide-react](https://www.npmjs.com/package/lucide-react) | 1.87.0 | ISC | 图标 |
| [react](https://www.npmjs.com/package/react) / react-dom | 19.3.1 | MIT | 界面 |

GSAP 3.13 起全部插件（含 SplitText、DrawSVGPlugin、MorphSVGPlugin、ScrollSmoother）改为免费且允许商用。
使用限制只有一条：不得用于与 Webflow 竞争的无代码可视化动效编辑器。构建产物中保留了 GSAP 的版权声明，请勿删除。

## 字体（全部 SIL Open Font License 1.1）

| 字体 | 来源 | 用途 |
| --- | --- | --- |
| Newsreader | `@fontsource-variable/newsreader` 5.3.0 | 英文标题、正文演示 |
| Source Serif 4 | `@fontsource-variable/source-serif-4` 5.3.1 | 正文 |
| Inter | `@fontsource-variable/inter` 5.3.0 | 界面文字 |
| JetBrains Mono | `@fontsource-variable/jetbrains-mono` 5.3.0 | 数字、键帽 |
| Noto Serif SC | `@fontsource/noto-serif-sc` 5.3.1 | 中文标题 |
| Noto Sans SC | `@fontsource/noto-sans-sc` 5.3.1 | 中文界面文字 |
| LXGW WenKai（霞鹜文楷） | `lxgw-wenkai-webfont` 1.7.0 | 批注、手写感文字 |

字体文件随构建产物自托管，不请求 Google Fonts。LXGW WenKai 的 npm 包本身是 MIT，字体本体是 OFL-1.1（包内附 `OFL.txt`）。

## 素材

- **截图**：全部由本地运行的 Glide 打包版实拍，书库中的书为 Project Gutenberg 公版书（Pride and Prejudice 等）。
- **引文**：《傲慢与偏见》原文为公有领域。
- **纸纹**：内联 SVG `feTurbulence` 噪声，与应用 `src/renderer/src/styles/global.css` 同一套做法，无外部素材。
- **图标**：Lucide（ISC）。

## 构建期依赖（不进入产物）

| 包 | 版本 | 许可 |
| --- | --- | --- |
| vite | 8.4.1 | MIT |
| @vitejs/plugin-react | 6.3.1 | MIT |
| typescript | 7.0.2 | Apache-2.0 |
| sharp | 0.35.6 | Apache-2.0 |

## 明确未使用

turn.js（非商用 BSD）、无 LICENSE 的 Codrops 示例仓库、scroll-timeline-polyfill（已废弃）、LottieFiles 素材（非 CC0）、
Unsplash / Pexels 图片（非 CC0）、unDraw（非 MIT）。
