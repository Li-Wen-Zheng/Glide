/**
 * 开书 / 合书过场共用的底层工具。
 *
 * 这些函数不关心"哪一套样式"，只负责：把 paper 需要的 DOM 元素找齐、
 * 把关键帧交给 WAAPI、把位移取整、给舞台根做统一的淡出。每套样式自己的编舞
 * 在 book-motion-paper.ts（以及后续新样式的 book-motion-*.ts）里，注册表在
 * book-motion.ts。拆出来是为了避免「注册表 → 样式 → 注册表」的循环 import。
 *
 * MotionStageProps / MotionPosterProps 也放这里：注册表需要引用每套样式的
 * Stage/Poster 组件，而 Stage/Poster 组件又要拿到同一份 props 类型——
 * 把类型留在本文件，book-motion.ts 就不会和 components/ 互相 import 成环。
 */

import type { RefObject } from 'react'
import type { BookMotion, ReaderTheme } from '@core/types'
import type { BookGeometry } from './book-stage'

/** 落地/掀封末尾的回弹 */
export const EASE_SETTLE = 'cubic-bezier(0.3, 1.4, 0.5, 1)'
/** 纸页扑面而来 */
export const EASE_FILL = 'cubic-bezier(0.4, 0, 0.2, 1)'

/** 纸页样式要动的元素；新样式各自 read 自己的一套，不往这个接口里加字段 */
export interface StageElements {
  root: HTMLElement
  scrim: HTMLElement
  shadow: HTMLElement | null
  landing: HTMLElement | null
  book: HTMLElement
  lift: HTMLElement
  tint: HTMLElement
  figure: HTMLElement
  page: HTMLElement
  face: HTMLElement
  cover: HTMLElement
  cast: HTMLElement
  edges: HTMLElement
  glint: HTMLElement | null
  shine: HTMLElement
  spine: HTMLElement
  leaves: HTMLElement[]
  motes: HTMLElement[]
}

const pick = <T extends Element>(root: ParentNode, selector: string): T | null =>
  root.querySelector<T>(selector)

/**
 * 从舞台根节点上取齐纸页样式要动的元素。
 * 用 data-stage / book-figure 的 BEM 类而不是布局类：这些是动画契约的一部分，
 * 改样式时不容易被顺手删掉。
 *
 * 核心层的缺失直接返回 null（调用方走瞬时降级）；装饰层是可选的，
 * 某套样式少画一层时只少一段细节，不该让整段过场不动。
 */
export function readStageElements(root: HTMLElement): StageElements | null {
  const scrim = pick<HTMLElement>(root, '[data-stage="scrim"]')
  const shadow = pick<HTMLElement>(root, '[data-stage="shadow"]')
  const landing = pick<HTMLElement>(root, '[data-stage="landing"]')
  const book = pick<HTMLElement>(root, '[data-stage="book"]')
  const lift = pick<HTMLElement>(root, '[data-stage="lift"]')
  const tint = pick<HTMLElement>(root, '[data-stage="tint"]')
  const figure = pick<HTMLElement>(root, '.book-figure')
  const page = pick<HTMLElement>(root, '.book-figure__page')
  const face = pick<HTMLElement>(root, '.book-figure__face')
  const cover = pick<HTMLElement>(root, '.book-figure__cover')
  const cast = pick<HTMLElement>(root, '.book-figure__cast')
  const edges = pick<HTMLElement>(root, '.book-figure__edges')
  const glint = pick<HTMLElement>(root, '.book-figure__glint')
  const shine = pick<HTMLElement>(root, '.book-figure__shine')
  const spine = pick<HTMLElement>(root, '.book-figure__spine')
  if (
    !scrim ||
    !book ||
    !lift ||
    !tint ||
    !figure ||
    !page ||
    !face ||
    !cover ||
    !cast ||
    !edges ||
    !shine ||
    !spine
  ) {
    return null
  }
  const leaves = ['.book-figure__leaf--1', '.book-figure__leaf--2', '.book-figure__leaf--3']
    .map((sel) => pick<HTMLElement>(root, sel))
    .filter((el): el is HTMLElement => Boolean(el))
  const motes = Array.from(root.querySelectorAll<HTMLElement>('[data-stage-mote]'))
  return {
    root,
    scrim,
    shadow,
    landing,
    book,
    lift,
    tint,
    figure,
    page,
    face,
    cover,
    cast,
    edges,
    glint,
    shine,
    spine,
    leaves,
    motes
  }
}

/** 浏览器不支持 WAAPI（老 WebView）时返回 null，调用方走瞬时降级 */
export function play(
  el: Element | null,
  frames: Keyframe[],
  duration: number
): Animation | null {
  if (!el || typeof el.animate !== 'function') return null
  return el.animate(frames, { duration, easing: 'linear', fill: 'both' })
}

/**
 * 位置一律取整到整像素：位移是合成层上的 transform，小数位移会让整层被重采样
 * （书在落位时变糊）。书卡的小数位由 --book-shift-* 用布局位移补，
 * 两者合起来才是「替身正好压在书卡画出来的那一像素上」。
 */
export const px = (value: number): string => `${Math.round(value)}px`
export const sc = (value: number): string => value.toFixed(4)

/**
 * 把整块舞台淡掉：开书揭幕（阅读页已就绪）与量不到元素/减少动效时的
 * 降级收尾共用。新样式的 playReveal 不实现时，BookOpening 也回落用这个。
 */
export function fadeRoot(root: HTMLElement, duration: number): Animation | null {
  return play(
    root,
    [{ offset: 0, easing: 'cubic-bezier(0.22, 0.61, 0.36, 1)', opacity: 1 }, { offset: 1, opacity: 0 }],
    duration
  )
}

export function cancelAll(anims: Animation[]): void {
  for (const anim of anims) {
    try {
      anim.cancel()
    } catch {
      // 已经结束/已取消的动画再 cancel 会抛，这里不需要处理
    }
  }
}

/**
 * 一次过场的时间钩子（毫秒）。只用来写 data-* 给验收脚本卡帧，
 * 不参与动画计算——动画的时长仍然只由样式文件里的时间线决定。
 */
export interface MotionTiming {
  total?: number
  /** 开书：纸幕/墨色正好盖住屏幕、可以切路由的时刻 */
  filledAt?: number
  /** 开书：阅读器就绪后揭幕的时长 */
  revealFor?: number
  /** 合书：已经盖住阅读页、可以卸载 Reader 的时刻 */
  readerCoverMs?: number
  /** 合书：替身落回书卡、换回真卡片的时刻 */
  landedAt?: number
}

/**
 * 舞台当前处在开书还是合书。一套样式同时负责开合之后，它只用来写 data-phase
 * 测试钩子（以及未来某些样式可能在两个方向上有不同分支）。
 */
export type StagePhase = 'open' | 'close'

/**
 * 每套样式的舞台组件（注册表里的 Stage）都必须接受这套 props。
 * Stage 自己负责根节点与自有图层；共用的根壳见 components/BookStage.tsx 的 StageFrame。
 */
export interface MotionStageProps {
  title: string
  author?: string | null
  coverSrc?: string | null
  theme: ReaderTheme
  /** 这一段过场是开书还是合书：写进 data-phase，未来样式也可据此分支 */
  phase: StagePhase
  /** 与注册表 spec.id 一致：写在根节点 class / data-motion 上 */
  motion: BookMotion
  /** 屏幕阅读器听到的一句话：正在打开 / 正在合上 */
  label: string
  rootRef: RefObject<HTMLDivElement | null>
  reduced: boolean
  /** 设置页试看：改成绝对定位、不参与交互、不播报 */
  preview?: boolean
  decorative?: boolean
  /** 合书阶段不让过场层吃掉点击（书库已经在下面了） */
  passive?: boolean
  /** 过场进行中允许"点一下跳过" */
  onPointerDown?: () => void
  /** 验收钩子：时间数字写到 data-* 上，见 MotionTiming */
  timing?: MotionTiming
}

/** 设置页静态海报的契约：纸页样式直接复用 BookFigure */
export interface MotionPosterProps {
  title: string
  author?: string | null
  coverSrc?: string | null
}
