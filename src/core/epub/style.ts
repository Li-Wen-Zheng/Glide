/**
 * 阅读区排版样式：由 ReaderStyle 生成注入到书页 iframe 里的 CSS。
 *
 * 放在 core/ 的理由：这是"读起来舒不舒服"的全部定义，桌面版与浏览器预览必须逐字一致。
 * 纯字符串拼接，不碰 DOM，不碰 electron。
 */
import { HIGHLIGHT_COLORS, HIGHLIGHT_STYLES, HOVER_BOLD_COLORS } from '../types.ts'
import type {
  HighlightColor,
  HighlightStyle,
  HoverBoldColor,
  LatinFont,
  ReaderFont,
  ReaderStyle
} from '../types'

interface Palette {
  /** 主题名：预生成存储高亮的墨色时按它选一套 */
  theme: ReaderStyle['theme']
  background: string
  foreground: string
  muted: string
  link: string
}

const PALETTES: Record<ReaderStyle['theme'], Palette> = {
  // 米白纸：比纯白柔和，长时间阅读不刺眼
  light: {
    theme: 'light',
    background: '#fbf7ef',
    foreground: '#262a33',
    muted: '#756c5f',
    link: '#2c5f78'
  },
  sepia: {
    theme: 'sepia',
    background: '#f3e7d1',
    foreground: '#453628',
    muted: '#8b775c',
    link: '#8a5a1e'
  },
  dark: {
    theme: 'dark',
    background: '#14161b',
    foreground: '#d9d2c4',
    muted: '#928c80',
    link: '#8fb8ff'
  }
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
 * 为缺少 `lang` 的书页补全文档语言，让 `hyphens: auto` 与本地化标点挤压正常生效。
 * 已有 `lang` 时返回空串（不覆盖原书声明）。
 */
export function resolveDocumentLang(opts: {
  existingLang?: string | null
  xmlLang?: string | null
  bookLanguage?: unknown
  sampleText?: string | null
}): string {
  if (opts.existingLang?.trim()) return ''
  if (opts.xmlLang?.trim()) return opts.xmlLang.trim()

  const rawBookLang = Array.isArray(opts.bookLanguage)
    ? opts.bookLanguage[0]
    : opts.bookLanguage
  if (typeof rawBookLang === 'string' && rawBookLang.trim()) {
    return rawBookLang.trim()
  }

  const sample = (opts.sampleText ?? '').slice(0, 600)
  if (!sample) return ''
  let cjk = 0
  let latin = 0
  for (let i = 0; i < sample.length; i += 1) {
    const code = sample.charCodeAt(i)
    if ((code >= 0x4e00 && code <= 0x9fff) || (code >= 0x3040 && code <= 0x30ff)) {
      cjk += 1
    } else if ((code >= 65 && code <= 90) || (code >= 97 && code <= 122)) {
      latin += 1
    }
  }
  if (cjk > latin && cjk >= 12) return 'zh-CN'
  if (latin > cjk && latin >= 20) return 'en'
  return ''
}

/**
 * 存储的高亮 / 笔记：颜色 × 显示样式 × 重叠层级 = 一个 CSS Custom Highlight 名。
 * 名字必须和渲染层 `lib/highlights.ts::storedHighlightName` 完全一致：
 *
 *   纯高亮  glide-hl-<color>-<layer>                只铺底纹
 *   笔记    glide-hl-note-<style>-<color>-<layer>   style 决定画线还是铺底纹
 *
 * 层级越高盖在越上面（重叠时短句盖住整段）。颜色、样式、层级都是固定档位，
 * 所以规则全部在这里预生成——书页 iframe 每次打开 / 重排都会重新注入
 * buildReaderCss，运行时不需要再往书页里插样式表。
 */
interface HighlightTint {
  /** 底纹（纯高亮 + style=background 的笔记共用），三档主题各一套 rgba */
  background: Record<ReaderStyle['theme'], string>
  /** 下划线 / 波浪线 / 虚线的颜色：亮纸要深、夜间要亮，一条细线才看得清 */
  decoration: Record<ReaderStyle['theme'], string>
}

/**
 * 六色 × 三档主题的墨色。
 *
 * 底纹沿用色点（styles/notes.css）的 RGB，只按主题调透明度：米白纸用原来的
 * 四色值，米黄纸本身更深、夜间是深底，透明度逐档加大才压得住；紫、灰是后补
 * 的两档，紫偏蓝紫、灰压低饱和度，和粉 / 绿在纸面上才分得开。
 * 装饰色用实色：亮纸取同色相压暗一档，米黄取更暖的深一档，夜间整体提亮。
 */
const HIGHLIGHT_TINTS: Record<HighlightColor, HighlightTint> = {
  amber: {
    background: {
      light: 'rgba(232, 179, 74, 0.32)',
      sepia: 'rgba(232, 179, 74, 0.38)',
      dark: 'rgba(232, 179, 74, 0.40)'
    },
    decoration: { light: '#a4700c', sepia: '#8a5a06', dark: '#f2c65c' }
  },
  green: {
    background: {
      light: 'rgba(122, 158, 116, 0.30)',
      sepia: 'rgba(122, 158, 116, 0.44)',
      dark: 'rgba(122, 158, 116, 0.46)'
    },
    decoration: { light: '#4f7044', sepia: '#47643b', dark: '#a8cd9e' }
  },
  blue: {
    background: {
      light: 'rgba(96, 134, 176, 0.28)',
      sepia: 'rgba(96, 134, 176, 0.38)',
      dark: 'rgba(96, 134, 176, 0.44)'
    },
    decoration: { light: '#3b6287', sepia: '#37587c', dark: '#96bcec' }
  },
  pink: {
    background: {
      light: 'rgba(190, 116, 142, 0.26)',
      sepia: 'rgba(190, 116, 142, 0.34)',
      dark: 'rgba(190, 116, 142, 0.42)'
    },
    decoration: { light: '#a04a68', sepia: '#90405c', dark: '#ecabc0' }
  },
  purple: {
    background: {
      light: 'rgba(138, 107, 181, 0.30)',
      sepia: 'rgba(138, 107, 181, 0.38)',
      dark: 'rgba(138, 107, 181, 0.44)'
    },
    decoration: { light: '#684a9c', sepia: '#5e3f8d', dark: '#c0a2ec' }
  },
  gray: {
    background: {
      light: 'rgba(132, 125, 113, 0.24)',
      sepia: 'rgba(132, 125, 113, 0.38)',
      dark: 'rgba(132, 125, 113, 0.36)'
    },
    decoration: { light: '#5f594e', sepia: '#57503f', dark: '#c4bcab' }
  }
}

/** underline 档在 CSS 里是 solid；background 档不画线，所以不在表里 */
const DECORATION_LINE: Record<Exclude<HighlightStyle, 'background'>, string> = {
  underline: 'solid',
  wavy: 'wavy',
  dashed: 'dashed'
}

function storedHighlightCss(p: Palette): string {
  // 必须和渲染层 lib/highlights.ts 的 HIGHLIGHT_LAYERS 一致
  const layers = 5
  const theme = p.theme
  const lines: string[] = ['    /* 存储的高亮 / 笔记：颜色 × 样式 × 层级（层级高的盖在重叠处上面） */']

  // 纯高亮：只铺底纹；名字保持旧格式，旧数据不用迁移
  for (const color of HIGHLIGHT_COLORS) {
    const background = HIGHLIGHT_TINTS[color].background[theme]
    for (let layer = 0; layer < layers; layer += 1) {
      lines.push(
        `    ::highlight(glide-hl-${color}-${layer}) { background-color: ${background}; color: inherit; }`
      )
    }
  }

  // 笔记：默认下划线、不铺底；只有 background 档铺底纹（和高亮同一套颜色）
  for (const style of HIGHLIGHT_STYLES) {
    for (const color of HIGHLIGHT_COLORS) {
      const tint = HIGHLIGHT_TINTS[color]
      for (let layer = 0; layer < layers; layer += 1) {
        const name = `glide-hl-note-${style}-${color}-${layer}`
        if (style === 'background') {
          lines.push(
            `    ::highlight(${name}) { background-color: ${tint.background[theme]}; color: inherit; }`
          )
          continue
        }
        lines.push(
          `    ::highlight(${name}) { color: inherit; text-decoration-line: underline; text-decoration-style: ${DECORATION_LINE[style]}; text-decoration-color: ${tint.decoration[theme]}; text-underline-offset: 3px; }`
        )
      }
    }
  }
  return lines.join('\n')
}

/**
 * 句末书签行内 `/` 标记的六色样式：沿用 HIGHLIGHT_TINTS 的三档主题墨色，
 * 亮纸/米黄足够清晰、夜间自动提亮，且不插正文文本节点、不挤动排版。
 */
function bookmarkMarkColorCss(p: Palette): string {
  const theme = p.theme
  return HIGHLIGHT_COLORS.map(
    (color) =>
      `    .glide-bookmark-mark--${color} { --glide-bm-color: ${HIGHLIGHT_TINTS[color].decoration[theme]}; }`
  ).join('\n')
}

/**
 * 悬停单词「字体加粗变色」的三套主题配色（暖琥珀 / 高对比强调色 / 朱红批注）。
 *
 * 通过 ::highlight() 的 color + 微距无模糊 text-shadow 视觉加粗：
 * 不改真实 font-weight、不改字符占位宽度，不会引发折行抖动或破坏 EPUB CFI。
 */
const HOVER_BOLD_PALETTES: Record<
  HoverBoldColor,
  Record<ReaderStyle['theme'], { color: string; stroke: string }>
> = {
  amber: {
    light: { color: '#9b520c', stroke: 'rgba(155, 82, 12, 0.72)' },
    sepia: { color: '#824006', stroke: 'rgba(130, 64, 6, 0.72)' },
    dark: { color: '#f6c95e', stroke: 'rgba(246, 201, 94, 0.72)' }
  },
  contrast: {
    light: { color: '#163a66', stroke: 'rgba(22, 58, 102, 0.72)' },
    sepia: { color: '#1d3c5e', stroke: 'rgba(29, 60, 94, 0.72)' },
    dark: { color: '#fff6e0', stroke: 'rgba(255, 246, 224, 0.74)' }
  },
  vermilion: {
    light: { color: '#b83522', stroke: 'rgba(184, 53, 34, 0.72)' },
    sepia: { color: '#9e2a19', stroke: 'rgba(158, 42, 25, 0.72)' },
    dark: { color: '#ff8672', stroke: 'rgba(255, 134, 114, 0.72)' }
  }
}

function hoverBoldCss(theme: ReaderStyle['theme']): string {
  const lines = ['    /* 悬停单词与整句/整段：字体加粗变色（三套配色预设，切换即时生效） */']
  for (const preset of HOVER_BOLD_COLORS) {
    const tone = HOVER_BOLD_PALETTES[preset][theme]
    lines.push(
      `    ::highlight(glide-hover-bold-${preset}) { color: ${tone.color}; text-shadow: 0.028em 0 0 ${tone.stroke}, -0.018em 0 0 ${tone.stroke}, 0 0.01em 0 ${tone.stroke}; }`
    )
    lines.push(
      `    ::highlight(glide-hover-bold-range-${preset}) { color: ${tone.color}; text-shadow: 0.022em 0 0 ${tone.stroke}, -0.014em 0 0 ${tone.stroke}, 0 0.008em 0 ${tone.stroke}; }`
    )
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
          wordTop: 'rgba(232, 179, 74, 0.20)',
          wordBottom: 'rgba(217, 164, 65, 0.30)',
          wordEdge: 'rgba(255, 224, 148, 0.24)',
          fillSoft: 'rgba(217, 164, 65, 0.1)',
          edge: 'rgba(255, 232, 178, 0.58)',
          blend: 'screen'
        }
      : style.theme === 'sepia'
        ? {
            fill: 'rgba(217, 164, 65, 0.42)',
            wordTop: 'rgba(234, 178, 66, 0.28)',
            wordBottom: 'rgba(212, 152, 46, 0.42)',
            wordEdge: 'rgba(166, 108, 22, 0.24)',
            fillSoft: 'rgba(217, 164, 65, 0.18)',
            edge: 'rgba(255, 240, 198, 0.9)',
            blend: 'multiply'
          }
        : {
            fill: 'rgba(217, 164, 65, 0.38)',
            wordTop: 'rgba(242, 198, 92, 0.24)',
            wordBottom: 'rgba(217, 164, 65, 0.38)',
            wordEdge: 'rgba(184, 128, 30, 0.22)',
            fillSoft: 'rgba(217, 164, 65, 0.16)',
            edge: 'rgba(255, 240, 198, 0.9)',
            blend: 'multiply'
          }
  // 柔光聚光灯：轻盈的渐变光晕底托（closest-side 渐变到边缘完全透明，不留轮廓边；整句档更柔和）
  const spotlight =
    style.theme === 'dark'
      ? {
          core: 'rgba(255, 214, 130, 0.30)',
          mid: 'rgba(232, 179, 74, 0.14)',
          rangeCore: 'rgba(255, 214, 130, 0.17)',
          rangeMid: 'rgba(232, 179, 74, 0.07)'
        }
      : style.theme === 'sepia'
        ? {
            core: 'rgba(224, 162, 46, 0.44)',
            mid: 'rgba(232, 182, 82, 0.20)',
            rangeCore: 'rgba(224, 162, 46, 0.24)',
            rangeMid: 'rgba(232, 182, 82, 0.10)'
          }
        : {
            core: 'rgba(240, 186, 68, 0.40)',
            mid: 'rgba(244, 206, 120, 0.18)',
            rangeCore: 'rgba(240, 186, 68, 0.22)',
            rangeMid: 'rgba(244, 206, 120, 0.09)'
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
      font-kerning: normal;
      font-variant-ligatures: common-ligatures contextual;
      text-spacing-trim: space-all;
    }
    body {
      font-size: 1rem !important;
      background: ${p.background};
      color: ${p.foreground};
      /*
       * !important 防止 EPUB 自带的 body / .calibre { font-family: ... } 盖掉用户选的字体；
       * 只作用于正文/标题标签，不覆盖 pre / code 等等宽片段。
       */
      font-family: ${fontStack} !important;
      text-align: ${align};
      /* 书里往往自己写了 margin，这里压掉左右自带边距，避免双份留白 */
      padding-inline: 0 !important;
      /*
       * 触屏：长按选词时系统会弹一个"拷贝 / 查询"气泡，
       * 它压在我们自己的浮动工具条上面，点它也不走应用的逻辑。
       * 这里压掉系统 callout；选区本身和选择手柄仍由 WebKit 负责。
       */
      -webkit-touch-callout: none;
    }

    p, li, blockquote, dd {
      font-family: ${fontStack} !important;
      line-height: ${style.lineHeight};
      text-align: ${align};
      text-wrap: pretty;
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

    /* 部分 EPUB 用 div 装正文，保留行高但让对齐沿用父容器，不压掉居中标题块 */
    div {
      line-height: ${style.lineHeight};
      widows: 2;
      orphans: 2;
    }

    h1, h2, h3, h4, h5, h6 {
      font-family: ${fontStack} !important;
      line-height: ${Math.min(style.lineHeight, 1.35)};
      text-wrap: balance;
      break-after: avoid;
      page-break-after: avoid;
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
    pre { white-space: pre-wrap !important; text-align: start; }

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
    ::highlight(glide-sentence) {
      background-color: rgba(232, 179, 74, 0.42);
      color: inherit;
    }

    /* 悬停时"被选中"的那个词 */
    ::highlight(glide-hover) {
      background-color: rgba(232, 179, 74, 0.42);
      color: inherit;
    }

    /* 按住修饰键（默认 Shift）悬停时整句的底色：更淡，提示范围而不是抢视线 */
    ::highlight(glide-hover-range) {
      background-color: rgba(232, 179, 74, 0.16);
      color: inherit;
    }

    /*
     * 朗读逐词高亮：临时状态，只在播放期间存在。
     * Edge 用服务端词边界逐词推进；对齐失败时整段亮这一层。
     * 名字必须和渲染层 lib/tts-highlight.ts::TTS_HIGHLIGHT 一致；
     * 渲染层把 priority 设得比存储高亮高，重叠时正在读的词可见。
     */
    ::highlight(glide-tts) {
      background-color: ${style.theme === 'dark' ? 'rgba(232, 179, 74, 0.34)' : 'rgba(217, 164, 65, 0.46)'};
      color: inherit;
    }
${hoverBoldCss(style.theme)}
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
    .glide-hover-ink {
      position: absolute;
      left: 0;
      top: 0;
      width: 0;
      height: 0;
      overflow: visible;
      z-index: 2147483646;
      pointer-events: none;
    }

    .glide-hover-ink__line {
      position: absolute;
      display: block;
      border-radius: 2px;
      background: ${ink.fill};
      mix-blend-mode: ${ink.blend};
    }

    /* 效果一（优化）：单词荧光底色增加呼吸留白、柔和圆角与水彩垂直笔触 */
    .glide-hover-ink--word .glide-hover-ink__line {
      box-sizing: content-box !important;
      padding: 1px 3px;
      margin: -1px 0 0 -3px;
      border-radius: 4px;
      background: linear-gradient(180deg, ${ink.wordTop}, ${ink.wordBottom});
      box-shadow: inset 0 -1px 0 ${ink.wordEdge};
      transform-origin: center;
    }

    /* 效果三：柔光聚光灯（椭圆渐变光晕底托，closest-side 羽化至边缘零轮廓） */
    .glide-hover-ink--word.glide-hover-ink--spotlight .glide-hover-ink__line {
      box-sizing: content-box !important;
      padding: 6px 14px;
      margin: -6px 0 0 -14px;
      border-radius: 999px;
      background: radial-gradient(
        closest-side at 50% 52%,
        ${spotlight.core} 0%,
        ${spotlight.mid} 52%,
        transparent 100%
      );
      box-shadow: none;
    }

    /* 整句：更淡，提示范围而不是抢视线 */
    .glide-hover-ink--range .glide-hover-ink__line {
      padding: 0;
      margin: 0;
      background: ${ink.fillSoft};
    }

    /* 效果三（整句/整段）：柔光聚光灯同步，上下左右四向羽化的柔和光带 */
    .glide-hover-ink--range.glide-hover-ink--spotlight .glide-hover-ink__line {
      box-sizing: content-box !important;
      padding: 3px 12px;
      margin: -3px 0 0 -12px;
      border-radius: 999px;
      background: linear-gradient(
        90deg,
        transparent 0%,
        ${spotlight.rangeMid} 6%,
        ${spotlight.rangeCore} 20%,
        ${spotlight.rangeCore} 80%,
        ${spotlight.rangeMid} 94%,
        transparent 100%
      );
      -webkit-mask-image: linear-gradient(
        180deg,
        transparent 0%,
        rgba(0, 0, 0, 0.88) 24%,
        #000 50%,
        rgba(0, 0, 0, 0.88) 76%,
        transparent 100%
      );
      mask-image: linear-gradient(
        180deg,
        transparent 0%,
        rgba(0, 0, 0, 0.88) 24%,
        #000 50%,
        rgba(0, 0, 0, 0.88) 76%,
        transparent 100%
      );
    }

    /*
     * Shift+左键锁定选区时的「墨迹扫过」层。
     * 容器零尺寸、绝对定位，不参与列布局，不会改变分页结果。
     */
    .glide-ink {
      position: absolute;
      left: 0;
      top: 0;
      width: 0;
      height: 0;
      overflow: visible;
      z-index: 2147483647;
      pointer-events: none;
    }

    .glide-ink span {
      position: absolute;
      display: block;
      border-radius: 2px;
      background: linear-gradient(90deg, ${ink.fillSoft}, ${ink.fill});
      mix-blend-mode: ${ink.blend};
      clip-path: inset(0 100% 0 0);
      animation: glide-ink-sweep 220ms cubic-bezier(0.2, 0.7, 0.3, 1) both;
      animation-delay: calc(var(--i) * 18ms);
      will-change: clip-path;
    }

    /* 笔尖：跟着每行扫过的前缘亮一下，扫完就消失 */
    .glide-ink span::after {
      content: '';
      position: absolute;
      right: -1px;
      top: -1px;
      bottom: -1px;
      width: 3px;
      border-radius: 2px;
      background: ${ink.edge};
      filter: blur(1px);
      animation: glide-ink-glow 280ms ease-out both;
      animation-delay: calc(var(--i) * 18ms + 40ms);
    }

    @keyframes glide-ink-sweep {
      from {
        clip-path: inset(0 100% 0 0);
      }
      to {
        clip-path: inset(0 0 0 0);
      }
    }

    @keyframes glide-ink-glow {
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

    /*
     * 句末书签的行内正斜杠（/）标记：零尺寸覆盖层，纯 CSS 伪元素绘斜线，
     * 紧贴句末标点右侧，不插文本节点、不参与列布局、不改变分页与 CFI。
     */
    .glide-bookmark-marks {
      position: absolute;
      left: 0;
      top: 0;
      width: 0;
      height: 0;
      overflow: visible;
      z-index: 2147483645;
      pointer-events: none;
    }

    .glide-bookmark-mark {
      position: absolute;
      display: block;
      width: 0;
      pointer-events: none;
    }

    .glide-bookmark-mark::before {
      content: '';
      position: absolute;
      left: 0.16em;
      top: 12%;
      width: max(1.8px, 0.1em);
      height: 76%;
      border-radius: 999px;
      background: var(--glide-bm-color, ${HIGHLIGHT_TINTS.amber.decoration[p.theme]});
      transform: rotate(20deg);
      transform-origin: center center;
      opacity: 0.92;
    }

${bookmarkMarkColorCss(p)}

    .glide-bookmark-mark--pulse::before {
      animation: glide-bookmark-slash-pop 520ms cubic-bezier(0.2, 0.8, 0.2, 1) both;
    }

    @keyframes glide-bookmark-slash-pop {
      0% {
        opacity: 0;
        transform: rotate(20deg) scaleY(0.35);
        box-shadow: 0 0 0 0 transparent;
      }
      50% {
        opacity: 1;
        transform: rotate(20deg) scaleY(1.22);
        box-shadow: 0 0 8px 1px var(--glide-bm-color, ${HIGHLIGHT_TINTS.amber.decoration[p.theme]});
      }
      100% {
        opacity: 0.92;
        transform: rotate(20deg) scaleY(1);
        box-shadow: 0 0 0 0 transparent;
      }
    }

    @media (prefers-reduced-motion: reduce) {
      .glide-ink span {
        animation: none;
        clip-path: inset(0 0 0 0);
      }
      .glide-ink span::after {
        display: none;
      }
      .glide-bookmark-mark--pulse::before {
        animation: none;
      }
    }
  `
}
