/**
 * 阅读区排版样式：由 ReaderStyle 生成注入到书页 iframe 里的 CSS。
 *
 * 放在 core/ 的理由：这是"读起来舒不舒服"的全部定义，将来 iOS 必须逐字一致。
 * 纯字符串拼接，不碰 DOM，不碰 electron。
 */
import type { ReaderStyle } from '../types'

interface Palette {
  background: string
  foreground: string
  muted: string
  link: string
}

const PALETTES: Record<ReaderStyle['theme'], Palette> = {
  light: { background: '#ffffff', foreground: '#1f2328', muted: '#6b7280', link: '#1a5fb4' },
  sepia: { background: '#f6ecd9', foreground: '#43382b', muted: '#8a7a63', link: '#8a5a1e' },
  dark: { background: '#15181c', foreground: '#d8d4ca', muted: '#8b8b86', link: '#7fb2ff' }
}

/** 中文优先的衬线字体栈：思源宋体 → 系统宋体 → 通用 serif */
const FONT_STACK =
  '"Source Han Serif SC", "Noto Serif CJK SC", "Songti SC", SimSun, Georgia, "Times New Roman", serif'

export function buildReaderCss(style: ReaderStyle): string {
  const p = PALETTES[style.theme]
  const align = style.justify ? 'justify' : 'start'
  return `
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
      font-family: ${FONT_STACK};
      /* 书里往往自己写了 margin，这里压掉左右自带边距，避免双份留白 */
      padding-inline: 0 !important;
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

    /* 鼠标悬停时"被选中"的那个词 */
    ::highlight(ayreader-hover) {
      background-color: rgba(232, 179, 74, 0.42);
      color: inherit;
    }

    /* 按住 Shift 悬停时整段的底色：更淡，提示范围而不是抢视线 */
    ::highlight(ayreader-hover-block) {
      background-color: rgba(232, 179, 74, 0.16);
      color: inherit;
    }
  `
}
