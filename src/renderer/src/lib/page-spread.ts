/**
 * 双页摊开（真书式）的配置与几何。
 *
 * foliate 的分页器本身支持「一屏两栏」：`max-column-count=2` 且容器够宽时，
 * 一份 iframe 排成两栏，滚动一屏 = 翻一张纸。于是只要：
 *   1. 让它明确按两栏排（窄窗口退回一栏）；
 *   2. 在书页上方画中缝、左右页码；
 *   3. 翻页动画只翻被翻走的那半页；
 * 就得到「左右各一页」的阅读体验。
 *
 * 这里的几何全部是**相对舞台**的 CSS px，供覆盖层和翻页层使用；
 * 数值来自分页器的实际布局，不写死，换字号/改窗口都能对上。
 */

import type { BookPageMap, ReaderSpreadMode, ReaderTheme } from '@core/types'
import { clamp } from '../../../core/utils.ts'

/**
 * 双页摊开需要的最小舞台宽度：
 * 设为 980px，确保缩小到旧最小宽度（900px）或半屏窄窗时都能稳定切换到单页。
 */
export const SPREAD_MIN_WIDTH = 980

/** 版心（单栏最大宽）的上下限，按字号等比放缩，兼顾宽屏利用率与行长舒适度 */
const INLINE_MIN = 680
const INLINE_MAX = 900
const DEFAULT_FONT_SIZE = 18

/** 分页器的竖向留白（px）；和 CSS 里的 --_margin 默认值保持一致 */
const PAGE_MARGIN = 48

export interface SpreadConfig {
  /** 一屏显示几页 */
  columns: 1 | 2
  /** 单栏最大宽度（px），交给分页器的 max-inline-size */
  maxInlineSize: number
  /** 中缝与外边距的百分比 */
  gap: string
  /** 上下留白 */
  margin: string
}

/** 舞台（没有顶栏/底栏的书页区域）的尺寸 */
export interface StageBox {
  width: number
  height: number
}

/**
 * 给定双页档位与字号，返回允许双栏所需的最小舞台宽度。
 *
 * 自动档会随字号放大而提高门槛：大字号下窄两栏每行只能塞四五个词，
 * 两端对齐会拉出大片空白，此时提前退回单页更易读；强制双页只在 < 980px 时退回单页。
 */
export function minSpreadWidthFor(
  mode: ReaderSpreadMode = 'auto',
  fontSize = DEFAULT_FONT_SIZE
): number {
  if (mode !== 'auto') return SPREAD_MIN_WIDTH
  const safeSize = Number.isFinite(fontSize) ? clamp(fontSize, 12, 32) : DEFAULT_FONT_SIZE
  return Math.max(SPREAD_MIN_WIDTH, Math.round(500 + safeSize * 26))
}

/**
 * 该不该摊开成两页。
 *
 * auto（默认）：够宽（含字号门槛）且偏横（竖高的窗口摊两栏会像两根细条）。
 * single / double 是用户在排版面板里强制指定的档位：
 * single 永远一页；double 只要宽度 >= 980px 就摊开，更窄时自动退回一页——
 * 两栏挤成一条比一页还难读。
 *
 * 注意 double 在竖高窗口里仍可能被 foliate 自己的竖屏规则降成一栏（它用 container query
 * 判断 orientation: portrait）；真实栏数以 measureSpread 量到的为准，这里只决定请求几栏。
 */
export function spreadColumnsFor(
  stage: StageBox,
  mode: ReaderSpreadMode = 'auto',
  fontSize = DEFAULT_FONT_SIZE
): 1 | 2 {
  if (mode === 'single') return 1
  if (stage.width < minSpreadWidthFor(mode, fontSize)) return 1
  if (mode === 'double') return 2
  if (stage.width < stage.height * 1.05) return 1
  return 2
}

/**
 * 计算分页器的版心配置。
 *
 * maxInlineSize 随字号在 680–900px 间自适应（18px 时 720px，20px 时 800px）：
 * 既避免大屏两侧空出一整条荒漠，也不让超宽屏或小字号把行长拉失控。
 * 双栏模式下 foliate 的 gap 按两栏总宽计算，取 5.5% 即可得到与中缝匹配的留白；
 * 单栏按一页宽计算，取 6% 兼顾页边呼吸感。
 */
export function spreadConfigFor(
  columns: 1 | 2,
  fontSize = DEFAULT_FONT_SIZE
): SpreadConfig {
  const safeSize = Number.isFinite(fontSize) ? clamp(fontSize, 12, 32) : DEFAULT_FONT_SIZE
  return {
    columns,
    maxInlineSize: Math.round(clamp(safeSize * 40, INLINE_MIN, INLINE_MAX)),
    gap: columns === 2 ? '5.5%' : '6%',
    margin: `${PAGE_MARGIN}px`
  }
}

/** 分页器上可以设置版式的那几个属性（foliate 的 observedAttributes 子集） */
interface StyledRenderer extends HTMLElement {
  render?: () => void
}

/**
 * 把双页配置写到分页器上。
 *
 * 只有 `max-inline-size` 会自己触发重排，其余属性只改 CSS 变量，
 * 所以统一在最后显式 `render()` 一次——不要指望每个属性都自己重排。
 */
export function applySpreadConfig(renderer: StyledRenderer | null | undefined, config: SpreadConfig): void {
  if (!renderer) return
  const maxColumns = String(config.columns)
  const maxInline = `${config.maxInlineSize}px`
  const changed =
    renderer.getAttribute('max-column-count') !== maxColumns ||
    renderer.getAttribute('max-inline-size') !== maxInline ||
    renderer.getAttribute('gap') !== config.gap ||
    renderer.getAttribute('margin') !== config.margin
  if (!changed) return
  renderer.setAttribute('max-column-count', maxColumns)
  renderer.setAttribute('gap', config.gap)
  renderer.setAttribute('margin', config.margin)
  renderer.setAttribute('max-inline-size', maxInline)
  try {
    renderer.render?.()
  } catch {
    // 文档还没就绪时 render 会抛；下一次正文尺寸变化还会重排
  }
}

/** 分页器对外暴露的一点点尺寸信息（只列这里用到的） */
interface SizedRenderer extends HTMLElement {
  readonly size?: number
  render?: () => void
  getContents?(): ReadonlyArray<{ readonly doc?: Document }>
}

export interface SpreadGeometry {
  columns: 1 | 2
  /** 一页的宽度（含内侧留白） */
  pageWidth: number
  /** 一屏两页的总宽度 */
  spreadWidth: number
  /** 版心相对舞台的左右边界 */
  left: number
  right: number
  /** 版心的上下边界（不含分页器自带的 48px 留白） */
  top: number
  bottom: number
  height: number
}

/**
 * 量出当前的版心几何。
 *
 * 为什么不直接用 `columns === 2 ? size / 2 : size`：
 * 分页器在竖屏容器里会把「两栏」降级成一栏，窗口也可能正好卡在临界值上。
 * 所以从真实的栏宽反推——只有真实布局才算数。
 *
 * `mode` 只在文档还没建好、拿不到真实栏宽时用来猜一个；正常路径永远以布局为准。
 */
export function measureSpread(
  renderer: SizedRenderer | null | undefined,
  mode: ReaderSpreadMode = 'auto',
  fontSize = DEFAULT_FONT_SIZE
): SpreadGeometry | null {
  if (!renderer) return null
  const rect = renderer.getBoundingClientRect()
  const size = typeof renderer.size === 'number' ? renderer.size : rect.width
  if (!rect.width || !rect.height || !size) return null

  let columns: 1 | 2 = 1
  const doc = renderer.getContents?.()[0]?.doc
  const width = doc ? parseFloat(doc.defaultView?.getComputedStyle(doc.documentElement).columnWidth ?? '') : NaN
  const gap = doc ? parseFloat(doc.defaultView?.getComputedStyle(doc.documentElement).columnGap ?? '') : NaN
  if (Number.isFinite(width) && Number.isFinite(gap) && width + gap > 1) {
    columns = Math.max(1, Math.min(2, Math.round(size / (width + gap)))) as 1 | 2
  } else {
    // 文档还没建好：按窗口宽度猜一个，至少覆盖层不会画歪得一塌糊涂
    columns = spreadColumnsFor({ width: rect.width, height: rect.height }, mode, fontSize)
  }

  const spreadWidth = size
  const pageWidth = spreadWidth / columns
  const left = rect.width / 2 - spreadWidth / 2
  const height = Math.max(0, rect.height - PAGE_MARGIN * 2)
  const top = (rect.height - height) / 2
  return {
    columns,
    pageWidth,
    spreadWidth,
    left,
    right: left + spreadWidth,
    top,
    bottom: top + height,
    height
  }
}

/**
 * 全书页码 → 这一次要显示的左右页码。
 *
 * 一张纸两面：一屏两页时每翻一次前进两页，页码必须成对出现；
 * 单页模式下每次只前进一页。全书总页数也按同一个单位换算，
 * 没量完全书页数时退化成"本章第几页"，不显示错的数字。
 */
export interface PagePair {
  left: number
  right: number
  total: number | null
}

export function pagePairFor(
  map: BookPageMap | null,
  sectionIndex: number,
  sectionPage: number,
  columns: 1 | 2
): PagePair {
  const perPage = columns === 2 ? 2 : 1
  const local = Math.max(1, Math.round(sectionPage) || 1)
  if (!map) {
    const left = (local - 1) * perPage + 1
    return { left, right: left + perPage - 1, total: null }
  }
  const before = map.perSection.slice(0, Math.max(0, sectionIndex)).reduce((sum, value) => sum + value, 0)
  const left = (before + local - 1) * perPage + 1
  return { left, right: left + perPage - 1, total: map.total * perPage }
}

export interface SpreadGutterSpec {
  width: number
  top: number
  height: number
  rgb: string
  midAlpha: number
  peakAlpha: number
}

/**
 * 与 `reader.css` 中 `.reader__spread-gutter` 完全对齐的几何与渐变参数，
 * 供离屏光栅化（仿真翻页背面 / 连翻表面）复刻，避免切回活 DOM 时中缝阴影闪烁。
 */
export function spreadGutterSpec(
  theme: ReaderTheme,
  stageWidth: number,
  stageHeight: number,
  spreadTop?: number,
  spreadHeight?: number
): SpreadGutterSpec {
  const width = clamp(stageWidth * 0.032, 24, 64)
  const top =
    typeof spreadTop === 'number' && Number.isFinite(spreadTop) && spreadTop >= 0
      ? spreadTop
      : PAGE_MARGIN
  const rawHeight =
    typeof spreadHeight === 'number' && Number.isFinite(spreadHeight) && spreadHeight > 0
      ? spreadHeight
      : stageHeight - top * 2
  const height = Math.max(0, Math.min(rawHeight, stageHeight - top))

  if (theme === 'dark') {
    return { width, top, height, rgb: '0, 0, 0', midAlpha: 0.2, peakAlpha: 0.34 }
  }
  return { width, top, height, rgb: '71, 51, 28', midAlpha: 0.045, peakAlpha: 0.075 }
}
