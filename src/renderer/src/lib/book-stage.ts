/**
 * 开书 / 合书过场共用的舞台几何。
 *
 * 两段过场必须是同一组几何的正反放：开书从书卡矩形长到满屏，合书从满屏缩回书卡矩形，
 * 中间都要经过"画面正中、合着的一本书"这一帧，否则"正好相反"就无从谈起。
 *
 * 所有尺寸都以书卡矩形为基准，舞台里的元素本身始终是书卡大小，只靠 transform 缩放，
 * 这样不触发布局，也不会在飞行途中重新排版文字。
 */

export interface Rect {
  left: number
  top: number
  width: number
  height: number
}

export interface StageSize {
  width: number
  height: number
}

/**
 * 舞台参照的视口。
 *
 * 正式过场永远是当前窗口；设置页的试看则给一个固定的 960×600 参考视口，
 * 再把整块场景缩到卡片大小。这样试看与真实动作在几何比例上是同一份，
 * 不会因为预览框只有两百像素就把居中尺寸夹到 200px 下限、看起来完全不同。
 */
export interface StageViewport {
  width: number
  height: number
}

export function currentViewport(): StageViewport {
  return {
    width: window.innerWidth || 1184,
    height: window.innerHeight || 761
  }
}

/** 宽高比的合理区间：封面再怪也不能把舞台撑破或缩成一条线 */
const MIN_ASPECT = 0.42
const MAX_ASPECT = 1.6

/** 铺满时多留 2% 的余量，避免刚好卡在屏幕边上露出一条缝 */
const FILL_OVERSCAN = 1.02

export function clampAspect(aspect: number): number {
  return Math.max(MIN_ASPECT, Math.min(MAX_ASPECT, aspect || 2 / 3))
}

/**
 * 画面正中一本书的尺寸。
 * 宽度跟着窗口走（手机上也看得清），但高度不能顶到窗口上下边，留出打开封面的余量。
 */
export function centerBookSize(
  aspect: number,
  viewport: StageViewport = currentViewport()
): StageSize {
  const vw = viewport.width
  const vh = viewport.height
  const safeAspect = clampAspect(aspect)
  // 掀开后是左右两半：宽度不能超过半屏，否则封面会顶出屏幕
  const maxW = Math.min(360, Math.max(200, vw * 0.4), Math.max(170, vw / 2 - 14))
  const maxH = Math.min(520, Math.max(320, vh * 0.62))

  let width = maxW
  let height = width / safeAspect
  if (height > maxH) {
    height = maxH
    width = height * safeAspect
  }
  return { width: Math.round(width), height: Math.round(height) }
}

export interface BookGeometry {
  vw: number
  vh: number
  /** 舞台元素本身的尺寸：就是书卡矩形 */
  cardWidth: number
  cardHeight: number
  /**
   * 书卡左上角的绝对位置（视口坐标，未取整）。只读增量字段：
   * 新样式要「首帧压在书卡上」时直接用它，不必再从组件外面把 card 传进来。
   * 旧字段（offset/shift/scale）语义与数值都不变。
   */
  cardLeft: number
  cardTop: number
  /** 书卡中心相对视口中心的位移（取整到整像素）；飞到正中时归零 */
  offsetX: number
  offsetY: number
  /**
   * 取整丢掉的余量（|值| ≤ 0.5px），由舞台用布局位移补回去。
   * 为什么不用小数位移一次到位：位移是合成层上的 transform，小数位移会让
   * 这一层被重采样（整本书糊掉），只有整数位移才是 1:1 合成、保持锐利。
   */
  shiftX: number
  shiftY: number
  /** 合着的书在画面正中的缩放（居中尺寸 ÷ 书卡尺寸） */
  centerScale: number
  /** 书页铺满全屏的缩放；页面此时会上下出血，四角在画面之外 */
  fillScale: number
}

/**
 * 由书卡矩形推出整段过场需要的所有尺寸。
 * 开书和合书都从同一个函数取值——这是两段动画能严丝合缝对上的唯一保证。
 */
export function bookGeometry(
  card: Rect,
  viewport: StageViewport = currentViewport()
): BookGeometry {
  const vw = viewport.width
  const vh = viewport.height
  const cardWidth = Math.max(1, card.width)
  const cardHeight = Math.max(1, card.height)
  const center = centerBookSize(cardWidth / cardHeight, viewport)

  // 舞台里的书以视口正中为基准（left/top: 50%），落位时要正好压在书卡上。
  const baseLeft = vw / 2 - cardWidth / 2
  const baseTop = vh / 2 - cardHeight / 2
  const offsetX = Math.round(card.left - baseLeft)
  const offsetY = Math.round(card.top - baseTop)

  return {
    vw,
    vh,
    cardWidth,
    cardHeight,
    cardLeft: card.left,
    cardTop: card.top,
    offsetX,
    offsetY,
    // 位移取整后，用布局余量把书卡的小数位补齐：替身和书卡于是落在同一个
    // 亚像素位置上，绘制时会被吸附到同一个物理像素，合书落位那一帧才不会有
    // 半像素到一像素的错位（错位会让整张封面在切换时重影，即「合书最后闪一下」）。
    shiftX: card.left - baseLeft - offsetX,
    shiftY: card.top - baseTop - offsetY,
    centerScale: center.width / cardWidth,
    // 等比放大到把屏幕整个盖住：宽度或高度哪边先到就按哪边算
    fillScale: Math.max(vw / cardWidth, vh / cardHeight) * FILL_OVERSCAN
  }
}
