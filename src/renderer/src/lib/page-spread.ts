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

import type { BookPageMap, ReaderSpreadMode } from '@core/types'

/** 双页摊开需要的最小舞台宽度：再窄两栏就挤成一条了 */
export const SPREAD_MIN_WIDTH = 880

/** 版心（一整屏两栏）的最大宽度：窗口再宽也不让行宽失控 */
const SPREAD_MAX_INLINE = 620
const SINGLE_MAX_INLINE = 640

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
 * 该不该摊开成两页。
 *
 * auto（默认）：两个条件——够宽（不然一行没几个字）+ 偏横（竖高的窗口摊两栏会像两根细条）。
 * 手机上永远是单页；iPad 横屏、桌面窗口是双页。
 *
 * single / double 是用户在排版面板里强制指定的档位：
 * single 永远一页；double 只要够宽就摊开（不再要求偏横，给"宽但不算很矮"的窗口一个选择），
 * 太窄时自动退回一页——两栏挤成一条比一页还难读。
 *
 * 注意 double 在竖高窗口里仍可能被 foliate 自己的竖屏规则降成一栏（它用 container query
 * 判断 orientation: portrait）；真实栏数以 measureSpread 量到的为准，这里只决定请求几栏。
 */
export function spreadColumnsFor(stage: StageBox, mode: ReaderSpreadMode = 'auto'): 1 | 2 {
  if (mode === 'single') return 1
  if (stage.width < SPREAD_MIN_WIDTH) return 1
  if (mode === 'double') return 2
  if (stage.width < stage.height * 1.05) return 1
  return 2
}

export function spreadConfigFor(columns: 1 | 2): SpreadConfig {
  return {
    columns,
    maxInlineSize: columns === 2 ? SPREAD_MAX_INLINE : SINGLE_MAX_INLINE,
    gap: '7%',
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
  mode: ReaderSpreadMode = 'auto'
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
    columns = spreadColumnsFor({ width: rect.width, height: rect.height }, mode)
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
