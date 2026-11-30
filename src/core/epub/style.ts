/**
 * 阅读区排版样式：由 ReaderStyle 生成注入到书页 iframe 里的 CSS。
 *
 * 放在 core/ 的理由：这是"读起来舒不舒服"的全部定义，将来 iOS 必须逐字一致。
 * 纯字符串拼接，不碰 DOM，不碰 electron。
 */
import type { LatinFont, ReaderFont, ReaderStyle } from '../types'

interface Palette {
  background: string
  foreground: string
  muted: string
  link: string
}

const PALETTES: Record<ReaderStyle['theme'], Palette> = {
  // 米白纸：比纯白柔和，长时间阅读不刺眼
  light: { background: '#fbf7ef', foreground: '#262a33', muted: '#756c5f', link: '#2c5f78' },
  sepia: { background: '#f3e7d1', foreground: '#453628', muted: '#8b775c', link: '#8a5a1e' },
  dark: { background: '#14161b', foreground: '#d9d2c4', muted: '#928c80', link: '#8fb8ff' }
}

/**
 * 字体只用系统自带的，不打包字体文件（中文字体动辄十几 MB，装进安装包不划算）。
 * 每个栈都把中文名字体排在前面、英文衬线/无衬线兜底，中英混排才不会一半宋体一半 Times。
 */
const FONT_STACKS: Record<ReaderFont, string> = {
  // 宋体：默认，最接近纸书
  serif:
    '"Source Han Serif SC", "Noto Serif CJK SC", "Songti SC", SimSun, Georgia, "Times New Roman", serif',
  // 黑体/雅黑：字形干净，长时间看屏幕更清晰
  sans:
    '"Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", "Segoe UI", "Helvetica Neue", Arial, sans-serif',
  // 楷体：接近手写，适合慢读
  kai: 'KaiTi, "Kaiti SC", STKaiti, "AR PL UKai CN", serif',
  // 仿宋：笔画细，适合小字号
  fangsong: 'FangSong, "FangSong_GB2312", STFangsong, "Songti SC", SimSun, serif',
  // 跟随系统：不指定具体字体，交给操作系统决定
  system: 'system-ui, -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif'
}

/**
 * 英文字体栈。放在 core 里是因为它只依赖字体名，不依赖平台资源；
 * 字体的 @font-face 由渲染层的 reader-fonts.ts 生成后通过 options 传进来。
 *
 * 末尾故意不写 serif/sans-serif：后面还要接中文字体栈，
 * 提前落进通用族会让中文根本不轮到中文字体。
 */
const LATIN_STACKS: Record<LatinFont, string> = {
  literata: '"Literata", Georgia, Charter, Cambria',
  georgia: 'Georgia, "Times New Roman"',
  palatino: '"Palatino Linotype", "Book Antiqua", Palatino',
  charter: 'Charter, "Bitstream Charter", "Sitka Text", Cambria',
  system: '"Iowan Old Style", "Palatino Linotype", Palatino, "Book Antiqua", Georgia, Charter, Cambria'
}

export interface ReaderCssOptions {
  /** Literata 的 @font-face；由渲染层用 ?inline 资源生成，core 不碰打包细节 */
  fontFaceCss?: string
}

/**
 * 存储的高亮 / 笔记：颜色 × 重叠层级 = 一个 CSS Custom Highlight 名。
 * 名字必须和渲染层 `lib/highlights.ts::storedHighlightName` 完全一致；
 * 层级越高盖在越上面（重叠时短句盖住整段）。
 */
function storedHighlightCss(p: Palette): string {
  const palette: Record<string, string> = {
    amber: 'rgba(232, 179, 74, 0.32)',
    green: 'rgba(122, 158, 116, 0.30)',
    blue: 'rgba(96, 134, 176, 0.28)',
    pink: 'rgba(190, 116, 142, 0.26)'
  }
  const layers = 5
  const lines: string[] = ['    /* 存储的高亮 / 笔记：颜色 × 层级（层级高的盖在重叠处上面） */']
  for (const [color, background] of Object.entries(palette)) {
    for (let layer = 0; layer < layers; layer += 1) {
      lines.push(
        `    ::highlight(ayreader-hl-${color}-${layer}) { background-color: ${background}; color: inherit; }`
      )
      // 笔记再加一条虚线下划线，和纯高亮区分开
      lines.push(
        `    ::highlight(ayreader-hl-note-${color}-${layer}) { background-color: ${background}; color: inherit; text-decoration-line: underline; text-decoration-style: dashed; text-decoration-color: ${p.muted}; text-underline-offset: 3px; }`
      )
    }
  }
  return lines.join('\n')
}

export function buildReaderCss(style: ReaderStyle, options?: ReaderCssOptions): string {
  const p = PALETTES[style.theme]
  const cjkStack = FONT_STACKS[style.fontFamily] ?? FONT_STACKS.serif
  const latinStack = LATIN_STACKS[style.latinFont] ?? LATIN_STACKS.system
  const fontStack = `${latinStack}, ${cjkStack}`
  const align = style.justify ? 'justify' : 'start'
  // 墨迹选中：亮色纸用 multiply 像真的荧光笔，夜间用 screen 才不会糊成黑块
  const ink =
    style.theme === 'dark'
      ? {
          fill: 'rgba(217, 164, 65, 0.28)',
          fillSoft: 'rgba(217, 164, 65, 0.1)',
          edge: 'rgba(255, 232, 178, 0.58)',
          blend: 'screen'
        }
      : {
          fill: 'rgba(217, 164, 65, 0.38)',
          fillSoft: 'rgba(217, 164, 65, 0.16)',
          edge: 'rgba(255, 240, 198, 0.9)',
          blend: 'multiply'
        }
  // 段距按"两段之间的净间距"理解，所以上下各给一半；0 表示不覆盖书籍自带段距
  const spacing = Math.max(0, Math.min(2, style.paragraphSpacing))
  const paragraphSpacingCss =
    spacing > 0
      ? `
    /*
     * 必须 !important：大量 EPUB 用 .calibre { margin: 0 } 之类压掉了段落间距，
     * 不加就会被"锁死"（字号那次踩过同样的坑，见 docs D13）。
     */
    p, li, blockquote, dd {
      margin-block-start: ${(spacing / 2).toFixed(2)}em !important;
      margin-block-end: ${(spacing / 2).toFixed(2)}em !important;
    }
    /* 段首不留白，否则每页第一段会凭空往下掉一截 */
    p:first-child, li:first-child, blockquote:first-child, dd:first-child {
      margin-block-start: 0 !important;
    }
  `
      : ''

  return `
    ${options?.fontFaceCss ?? ''}
    @namespace epub "http://www.idpf.org/2007/ops";

    html {
      color-scheme: ${style.theme === 'dark' ? 'dark' : 'light'};
      background: ${p.background};
      /*
       * 字号必须设在根节点并加 !important：
       * 大量 EPUB 在 body 上写了类似 .calibre { font-size: 1em } 的类选择器，
       * 类选择器优先级高于我们的 body 规则，会把字号锁死在浏览器的 16px，
       * 表现就是"调字号没反应"。设在 html 上，再用 1rem 把 body 拉回来。
       */
      font-size: ${style.fontSize}px !important;
    }
    body {
      font-size: 1rem !important;
      background: ${p.background};
      color: ${p.foreground};
      font-family: ${fontStack};
      /* 书里往往自己写了 margin，这里压掉左右自带边距，避免双份留白 */
      padding-inline: 0 !important;
      /*
       * 触屏：长按选词时 iOS 会弹一个系统的"拷贝 / 查询"气泡，
       * 它压在我们自己的浮动工具条上面，点它也不走应用的逻辑。
       * 这里压掉系统 callout；选区本身和选择手柄仍由 WebKit 负责。
       */
      -webkit-touch-callout: none;
    }

    p, li, blockquote, dd, div {
      line-height: ${style.lineHeight};
      text-align: ${align};
      -webkit-hyphens: auto;
      hyphens: auto;
      -webkit-hyphenate-limit-before: 3;
      -webkit-hyphenate-limit-after: 2;
      -webkit-hyphenate-limit-lines: 2;
      /* 中文标点挤压：行首标点不出头、行尾标点不留空 */
      hanging-punctuation: allow-end last;
      widows: 2;
      orphans: 2;
    }

    /* 不要覆盖书里显式写的对齐方式 */
    [align="left"] { text-align: left; }
    [align="right"] { text-align: right; }
    [align="center"] { text-align: center; }
    [align="justify"] { text-align: justify; }

    ${paragraphSpacingCss}

    a, a:visited { color: ${p.link}; }
    figcaption { color: ${p.muted}; font-size: .9em; }
    hr { border: 0; border-top: 1px solid ${p.muted}40; }

    img, svg { max-width: 100% !important; height: auto !important; }
    pre { white-space: pre-wrap !important; }

    /* 脚注：M1 让它以更小的字号留在原位，不打断阅读节奏；
       M2 会改成「点角标弹窗」，届时这里换成 display: none */
    aside[epub|type~="endnote"],
    aside[epub|type~="footnote"],
    aside[epub|type~="note"],
    aside[epub|type~="rearnote"] {
      font-size: .85em;
      color: ${p.muted};
      border-left: 2px solid ${p.muted}55;
      padding-left: .8em;
    }

    /* Ctrl/悬停选中的那一句（CSS Custom Highlight，不改 DOM） */
    ::highlight(ayreader-sentence) {
      background-color: rgba(232, 179, 74, 0.42);
      color: inherit;
    }

    /* 悬停时"被选中"的那个词 */
    ::highlight(ayreader-hover) {
      background-color: rgba(232, 179, 74, 0.42);
      color: inherit;
    }

    /* 按住修饰键（默认 Shift）悬停时整句的底色：更淡，提示范围而不是抢视线 */
    ::highlight(ayreader-hover-range) {
      background-color: rgba(232, 179, 74, 0.16);
      color: inherit;
    }

    /*
     * 朗读逐词高亮：临时状态，只在播放期间存在。
     * Edge 档用服务端词边界逐词推进；Azure 档/对齐失败时整段亮这一层。
     * 名字必须和渲染层 lib/tts-highlight.ts::TTS_HIGHLIGHT 一致；
     * 渲染层把 priority 设得比存储高亮高，重叠时正在读的词可见。
     */
    ::highlight(ayreader-tts) {
      background-color: ${style.theme === 'dark' ? 'rgba(232, 179, 74, 0.34)' : 'rgba(217, 164, 65, 0.46)'};
      color: inherit;
    }
${storedHighlightCss(p)}

    /* 拖选出来的 native 选区：用同色系标出，和悬停色区分开 */
    ::selection {
      background-color: rgba(217, 164, 65, 0.34);
      color: inherit;
    }

    /*
     * 悬停取词：书页内的一层覆盖（CSS Custom Highlight 不支持过渡，
     * 换词要淡入淡出就只能自己画）。零尺寸容器，不参与列布局。
     */
    .ayreader-hover-ink {
      position: absolute;
      left: 0;
      top: 0;
      width: 0;
      height: 0;
      overflow: visible;
      z-index: 2147483646;
      pointer-events: none;
    }

    .ayreader-hover-ink__line {
      position: absolute;
      display: block;
      border-radius: 2px;
      background: ${ink.fill};
      mix-blend-mode: ${ink.blend};
    }

    /* 整句：更淡，提示范围而不是抢视线 */
    .ayreader-hover-ink--range .ayreader-hover-ink__line {
      background: ${ink.fillSoft};
    }

    /*
     * Shift+左键锁定选区时的「墨迹扫过」层。
     * 容器零尺寸、绝对定位，不参与列布局，不会改变分页结果。
     */
    .ayreader-ink {
      position: absolute;
      left: 0;
      top: 0;
      width: 0;
      height: 0;
      overflow: visible;
      z-index: 2147483647;
      pointer-events: none;
    }

    .ayreader-ink span {
      position: absolute;
      display: block;
      border-radius: 2px;
      background: linear-gradient(90deg, ${ink.fillSoft}, ${ink.fill});
      mix-blend-mode: ${ink.blend};
      clip-path: inset(0 100% 0 0);
      animation: ayreader-ink-sweep 220ms cubic-bezier(0.2, 0.7, 0.3, 1) both;
      animation-delay: calc(var(--i) * 18ms);
      will-change: clip-path;
    }

    /* 笔尖：跟着每行扫过的前缘亮一下，扫完就消失 */
    .ayreader-ink span::after {
      content: '';
      position: absolute;
      right: -1px;
      top: -1px;
      bottom: -1px;
      width: 3px;
      border-radius: 2px;
      background: ${ink.edge};
      filter: blur(1px);
      animation: ayreader-ink-glow 280ms ease-out both;
      animation-delay: calc(var(--i) * 18ms + 40ms);
    }

    @keyframes ayreader-ink-sweep {
      from {
        clip-path: inset(0 100% 0 0);
      }
      to {
        clip-path: inset(0 0 0 0);
      }
    }

    @keyframes ayreader-ink-glow {
      0% {
        opacity: 0;
      }
      38% {
        opacity: 0.95;
      }
      100% {
        opacity: 0;
      }
    }

    @media (prefers-reduced-motion: reduce) {
      .ayreader-ink span {
        animation: none;
        clip-path: inset(0 0 0 0);
      }
      .ayreader-ink span::after {
        display: none;
      }
    }
  `
}
