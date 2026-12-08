/**
 * 英文字体：Literata 随包内嵌，其余走系统字体。
 *
 * 为什么只内嵌拉丁子集：中文字体动辄十几 MB，打进安装包不划算；Literata 的
 * Latin 子集只有几十 KB，base64 内联进代码后依然很小。
 *
 * 为什么用 `?inline`：书页跑在 sandbox iframe 里，普通资源 URL（尤其打包成
 * `file://` 之后的相对路径）在 iframe 里解析不可靠；`?inline` 让 Vite 把 woff2
 * 编成 data URL，@font-face 里直接引用，不依赖任何运行时路径。
 *
 * 字体栈本身放在 core/epub/style.ts 的 LATIN_STACKS 里（那边不依赖打包细节）；
 * 这里只负责把字体文件变成可注入 iframe 的 @font-face。
 *
 * 资源来源（Google Fonts，Literata v40，latin 子集，见 assets/fonts/ 与 OFL.txt）：
 *   - literata-latin-variable.woff2     正常体，可变字重 400–900
 *   - literata-latin-400-italic.woff2   斜体 400（静态实例）
 *
 * 注意：Google Fonts CSS API 对 400 和 600 返回的是**同一个**可变字体文件
 * （file 里 fvar 轴 wght min=400 / default=400 / max=900），所以 400 与 600
 * 共用一份资源，不是漏了 600 那个文件；一份文件同时满足正文 400 与标题 600，
 * 700 加粗也是真字重而不是浏览器合成的假粗体。
 */
import type { LatinFont } from '@core/types'

// ?inline 是 Vite 的显式内联后缀：返回 data URL（不受 assetsInlineLimit 影响）。
import literataVariableUrl from '../assets/fonts/literata-latin-variable.woff2?inline'
import literataItalicUrl from '../assets/fonts/literata-latin-400-italic.woff2?inline'

export interface LatinFontOption {
  /** 存进 ReaderStyle.latinFont 的值 */
  value: LatinFont
  /** 设置面板里显示的名字（中文，和 ReaderFont 的选项风格一致） */
  label: string
}

/** 设置面板的英文字体候选：只内置一份 Literata，其余用系统自带字体 */
export const LATIN_FONT_OPTIONS: readonly LatinFontOption[] = [
  { value: 'literata', label: 'Literata' },
  { value: 'georgia', label: 'Georgia' },
  { value: 'palatino', label: 'Palatino' },
  { value: 'charter', label: 'Charter' },
  { value: 'system', label: '系统' }
]

/**
 * Google Fonts 给 latin 子集的 unicode-range：只有落在这个范围的字符才用
 * Literata，其余的（汉字、假名……）继续往下走中文栈，不会被拉丁字体抢走。
 */
const LATIN_UNICODE_RANGE =
  'U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, ' +
  'U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, ' +
  'U+2212, U+2215, U+FEFF, U+FFFD'

/**
 * Literata 的 @font-face 声明。只声明一次，函数按需返回同一个字符串：
 * 每次 buildReaderCss 都重新拼这 80 KB 的 base64 没必要，也不该每次生成新对象。
 */
const LITERATA_FONT_FACE_CSS = `
    /*
     * 正常体：可变字体，一份文件覆盖 400–900。正文是 400，书籍标题 / strong
     * 是 600–700，都能用真实字重，不会出现浏览器合成的糊边假粗体。
     */
    @font-face {
      font-family: 'Literata';
      font-style: normal;
      font-weight: 400 900;
      font-display: swap;
      src: url("${literataVariableUrl}") format('woff2');
      unicode-range: ${LATIN_UNICODE_RANGE};
    }
    /* 斜体：静态 400，只服务 <em>/<i> 的常规斜体（bold italic 交给合成） */
    @font-face {
      font-family: 'Literata';
      font-style: italic;
      font-weight: 400;
      font-display: swap;
      src: url("${literataItalicUrl}") format('woff2');
      unicode-range: ${LATIN_UNICODE_RANGE};
    }
  `

/**
 * 注入书页的 @font-face CSS。
 *
 * 只有 literata 需要：系统字体由操作系统提供，凭空塞 @font-face 只会让浏览器
 * 多解析一遍样式、还平白多一份空字符串拼接。非 literata 返回空字符串。
 */
export function latinFontFaceCss(font: LatinFont): string {
  return font === 'literata' ? LITERATA_FONT_FACE_CSS : ''
}

let parentFontInjected = false

/** 确保主窗口预注入并解码 Literata 字体，使离屏 Canvas 背面文字与书页 iframe 字形完全一致 */
export function ensureParentLatinFont(font: LatinFont): void {
  if (font !== 'literata' || parentFontInjected || typeof document === 'undefined') return
  parentFontInjected = true
  if (!document.head.querySelector('style[data-glide-font="literata"]')) {
    const style = document.createElement('style')
    style.setAttribute('data-glide-font', 'literata')
    style.textContent = LITERATA_FONT_FACE_CSS
    document.head.append(style)
  }
  if (document.fonts && typeof document.fonts.load === 'function') {
    void document.fonts.load("400 17px 'Literata'", 'A').catch(() => {})
    void document.fonts.load("600 17px 'Literata'", 'A').catch(() => {})
    void document.fonts.load("italic 400 17px 'Literata'", 'A').catch(() => {})
  }
}
