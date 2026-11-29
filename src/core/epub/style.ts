/**
 * 阅读区排版样式：由 ReaderStyle 生成注入到书页 iframe 里的 CSS。
 *
 * 放在 core/ 的理由：这是"读起来舒不舒服"的全部定义，将来 iOS 必须逐字一致。
 * 纯字符串拼接，不碰 DOM，不碰 electron。
 */
import type { ReaderFont, ReaderStyle } from '../types'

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

export function buildReaderCss(style: ReaderStyle): string {
  const p = PALETTES[style.theme]
  const fontStack = FONT_STACKS[style.fontFamily] ?? FONT_STACKS.serif
  const align = style.justify ? 'justify' : 'start'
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

    /* 拖选出来的 native 选区：用同色系标出，和悬停色区分开 */
    ::selection {
      background-color: rgba(217, 164, 65, 0.34);
      color: inherit;
    }
  `
}
