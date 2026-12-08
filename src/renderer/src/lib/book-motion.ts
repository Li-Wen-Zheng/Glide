/**
 * 开书 / 合书样式的注册表。
 *
 * 一套样式同时决定开与合：**合书默认是开书的倒放**。只有 paper 是例外——
 * 它沿用 M9 调好的独立合书编舞（playClose），因为纸页落位/封面合上这些细节
 * 倒放关键帧会露出替身痕迹。
 *
 * 每套样式自带：
 *   - Stage：这套样式的舞台 DOM（根壳 + 自己的图层）；
 *   - Poster：设置页里的静态海报（不播放时压住卡片）；
 *   - playOpen：开书时间线，只播到 filledAt 的满屏不透明帧并停住；
 *   - playClose（paper 专用）：自己的合书编舞；
 *   - buildOpen + reverseClose（新样式）：创建开书动画并暂停，BookClosing 用它们
 *     逐条 seek 到末帧、playbackRate=-1 倒放回合上的书卡；
 *   - playReveal（可选）：阅读器就绪后怎么揭幕，缺省由调用方淡掉整个舞台。
 *
 * 当前注册了 paper（M9 默认纸页，合书用自己的独立编舞）、ink（墨染）与 dive（穿页）——
 * 后两套的合书都是开书时间线的倒放。paper 的编排在 book-motion-paper.ts，关键帧与
 * 时间数字一个字都不能动；这里的适配函数只负责"从 root 读元素"这一层，让调用方不再
 * 关心 StageElements 是不是 paper 专用。
 */

import type { ComponentType } from 'react'
import type { BookMotion } from '@core/types'
import { BOOK_MOTIONS } from '@core/types'
import type { BookGeometry } from './book-stage'
import {
  play,
  readStageElements,
  type MotionPosterProps,
  type MotionStageProps
} from './book-motion-shared'
import { PAPER_CLOSE, PAPER_OPEN, playPaperClose, playPaperOpen } from './book-motion-paper'
import {
  INK_OPEN_FILLED_AT,
  INK_OPEN_TOTAL,
  INK_REVEAL_FOR,
  buildInkOpen,
  inkSceneFromGeometry
} from './book-motion-ink-runtime'
import {
  DIVE_OPEN_FILLED_AT,
  DIVE_OPEN_TOTAL,
  DIVE_REVEAL_FOR,
  buildDiveOpen,
  diveSceneFromGeometry
} from './book-motion-dive-runtime'
import BookFigure from '../components/BookFigure'
import BookStage from '../components/BookStage'
import BookCoverPoster from '../components/BookCoverPoster'
import BookStageInk from '../components/BookStageInk'
import BookStageDive from '../components/BookStageDive'

export interface OpenTiming {
  total: number
  /** 正好盖住屏幕的时刻：这一刻切路由 */
  filledAt: number
  /** 阅读器就绪后揭幕的时长 */
  revealFor: number
}

export interface CloseTiming {
  total: number
  /** 书正好落在书卡上的时刻：这一刻撤掉替身 */
  landedAt: number
  /** 舞台已经盖住阅读器、可以卸载 Reader 的时刻 */
  readerCoverMs: number
}

export interface MotionText {
  tagline: string
  description: string
  durationLabel: string
}

/** 量不到书卡（搜索过滤/滚出视野）时，倒放合书最后一段淡出的时长 */
const REVERSE_HANDOFF_FADE_MS = 140

export interface BookMotionSpec {
  id: BookMotion
  name: string
  /** 一套样式只有一份文案：开与合是同一个动作的正反放 */
  text: MotionText
  open: OpenTiming
  close: CloseTiming
  /** 这套样式的舞台：根节点 + 自有图层。新样式自己实现一个（可复用 StageFrame） */
  Stage: ComponentType<MotionStageProps>
  /** 设置页的静态海报：不播放时卡片里那本"书" */
  Poster: ComponentType<MotionPosterProps>
  /**
   * 合书时阅读页要不要自己做 95ms 的微缩淡出。
   * paper 的时间线是照着这个淡出调的；新样式的合书从淡入舞台开始（阅读页
   * 保持可见到被盖住），设 false，由 BookClosing 的 onCovered 驱动 Reader 卸载。
   */
  fadeReaderOnBack: boolean
  /** true = 合书是 open 的倒放（新样式）；paper 不设，走自己的 playClose */
  reverseClose?: boolean
  /**
   * 倒放样式的开书动画工厂：创建并立即 pause，不播放。
   * 动画的 end 必须等于 open.filledAt（满屏不透明帧），BookClosing 从那里倒放。
   */
  buildOpen?: (root: HTMLElement, g: BookGeometry) => Animation[]
  /** 从舞台根节点取元素并播放入场；读不到元素或不支持 WAAPI 时返回空数组 */
  playOpen: (root: HTMLElement, g: BookGeometry) => Animation[]
  /** paper 专用的合书编舞；倒放样式不实现（用 buildOpen + reverseClose） */
  playClose?: (root: HTMLElement, g: BookGeometry, handoff?: boolean) => Animation[]
  /** 可选：阅读器就绪后的揭幕方式；缺省由 BookOpening 淡掉整个舞台根 */
  playReveal?: (root: HTMLElement, duration: number) => Animation[]
}

/**
 * 倒放样式的合书时间派生：
 *   - 先用 revealFor 把舞台淡入、盖住阅读页（readerCoverMs）；
 *   - 再把 open 的 filledAt 段倒着放完；
 *   - 末帧正好是书卡那一帧，所以 landedAt = total。
 * 新样式在注册表里这样写：`close: reverseCloseTiming(OPEN)`。
 */
export function reverseCloseTiming(open: OpenTiming): CloseTiming {
  const total = open.revealFor + open.filledAt
  return { total, readerCoverMs: open.revealFor, landedAt: total }
}

/**
 * 倒放样式的合书：把 buildOpen 创建好的动画全部 seek 到各自末帧（满屏那一帧），
 * 舞台先淡入 revealFor 盖住阅读页，然后每条动画 playbackRate=-1 倒放回书卡。
 *
 * handoff=false（量不到目标书卡）时，最后 140ms 把舞台淡掉——没有真卡片能接住，
 * 不能假装飞回一个不存在的目标。
 *
 * 返回的 Animation[] 交给调用方统一 cancel（cleanup / StrictMode 双跑安全）；
 * 淡入结束后的倒放启动挂在 Animation.finished 上，取消时 promise 会 reject，这里吞掉。
 */
export function playReverseClose(
  root: HTMLElement,
  g: BookGeometry,
  spec: BookMotionSpec,
  handoff = true
): Animation[] {
  const build = spec.buildOpen
  if (!spec.reverseClose || !build) return []

  const { revealFor } = spec.open
  const total = spec.close.total
  const openAnims = build(root, g)
  if (!openAnims.length) return []
  const anims: Animation[] = [...openAnims]

  // buildOpen 约定"创建后立即 pause"；这里统一 seek 到各自末帧，兼容实现差异
  for (const anim of openAnims) {
    try {
      anim.pause()
      const timing = anim.effect?.getTiming()
      const durationRaw = timing?.duration
      const delayRaw = timing?.delay
      const duration =
        typeof durationRaw === 'number' && Number.isFinite(durationRaw) ? durationRaw : null
      const delay = typeof delayRaw === 'number' && Number.isFinite(delayRaw) ? delayRaw : 0
      if (duration !== null) anim.currentTime = delay + duration
    } catch {
      // 实现没给出标准 Animation（老 WebView）：保持现状，不挡整段过场
    }
  }

  // 第一段：舞台从透明淡入，结束时屏幕已经被"满屏那一帧"盖住
  root.style.opacity = '0'
  const fadeIn = play(root, [{ opacity: 0 }, { offset: 1, opacity: 1 }], revealFor)
  if (fadeIn) anims.push(fadeIn)

  const startReverse = (): void => {
    for (const anim of openAnims) {
      try {
        anim.playbackRate = -1
        anim.play()
      } catch {
        // 已被取消/结束：cleanup 场景，忽略
      }
    }
  }
  if (fadeIn) void fadeIn.finished.then(startReverse).catch(() => {})

  if (!handoff) {
    const fadeFor = Math.min(REVERSE_HANDOFF_FADE_MS, Math.max(0, total - revealFor))
    const fadeOut = root.animate(
      [{ opacity: 1 }, { offset: 1, opacity: 0 }],
      {
        duration: fadeFor,
        delay: Math.max(0, total - fadeFor),
        easing: 'linear',
        // 只做前向填充：delay 期间不能盖掉上面的淡入动画
        fill: 'forwards'
      }
    )
    anims.push(fadeOut)
  }

  return anims
}

/** paper 适配：舞台元素仍然由 readStageElements 从 paper 的 DOM 上取 */
function paperPlayOpen(root: HTMLElement, g: BookGeometry): Animation[] {
  const els = readStageElements(root)
  return els ? playPaperOpen(els, g) : []
}

function paperPlayClose(root: HTMLElement, g: BookGeometry, handoff = true): Animation[] {
  const els = readStageElements(root)
  return els ? playPaperClose(els, g, handoff) : []
}

/* ---------------- ink（墨染）：开合共用同一条 OPEN 时间线，合书倒放 ---------------- */

/** runtime 的入场时间线只到 filledAt；揭幕由 BookOpening 统一淡舞台 */
const INK_OPEN: OpenTiming = {
  total: INK_OPEN_TOTAL,
  filledAt: INK_OPEN_FILLED_AT,
  revealFor: INK_REVEAL_FOR
}

/**
 * 开书：把 buildInkOpen 拿到的动画正放。
 * 刻意用「build + play」而不是 runtime 另给一个 play 函数——保证开书和倒放合书
 * 永远是同一份关键帧、同一条 620ms 时间轴。
 */
function inkPlayOpen(root: HTMLElement, g: BookGeometry): Animation[] {
  const anims = buildInkOpen(root, inkSceneFromGeometry(g))
  for (const anim of anims) {
    try {
      anim.play()
    } catch {
      // 已取消/不支持：保留其余动画，别让整段过场不动
    }
  }
  return anims
}

/**
 * 合书用：只创建并暂停，交给 playReverseClose 统一 seek 到末帧再倒放。
 * coverSrc/title 由 BookStageInk 挂载时 ensure 缓存，runtime 的 mergeScene 会保留。
 */
function inkBuildOpen(root: HTMLElement, g: BookGeometry): Animation[] {
  return buildInkOpen(root, inkSceneFromGeometry(g))
}

/* ---------------- dive（穿页）：开合共用同一条 OPEN 时间线，合书倒放 ---------------- */

/** runtime 的入场时间线只到 filledAt（560ms，满屏不透明纸面）；揭幕由 BookOpening 统一淡舞台 */
const DIVE_OPEN: OpenTiming = {
  total: DIVE_OPEN_TOTAL,
  filledAt: DIVE_OPEN_FILLED_AT,
  revealFor: DIVE_REVEAL_FOR
}

/** 开书：把 buildDiveOpen 拿到的时间线正放（与合书倒放共用同一份关键帧） */
function divePlayOpen(root: HTMLElement, g: BookGeometry): Animation[] {
  const anims = buildDiveOpen(root, diveSceneFromGeometry(g))
  for (const anim of anims) {
    try {
      anim.play()
    } catch {
      // 已取消/不支持：保留其余动画，别让整段过场不动
    }
  }
  return anims
}

/** 合书用：只创建并暂停，交给 playReverseClose 统一 seek 到末帧再倒放 */
function diveBuildOpen(root: HTMLElement, g: BookGeometry): Animation[] {
  return buildDiveOpen(root, diveSceneFromGeometry(g))
}

export const BOOK_MOTION_SPECS: Record<BookMotion, BookMotionSpec> = {
  paper: {
    id: 'paper',
    name: '纸页',
    text: {
      tagline: '书页摊开成屏幕',
      description:
        '书卡轻跃掀起，数页书纸翻飞后摊开铺满全屏；合书时阅读页收拢回册，伴随翻页与弧线投影轻柔落回书架。',
      durationLabel: '约 0.7 秒'
    },
    open: PAPER_OPEN,
    close: PAPER_CLOSE,
    Stage: BookStage,
    Poster: BookFigure,
    fadeReaderOnBack: false,
    playOpen: paperPlayOpen,
    playClose: paperPlayClose
  },
  ink: {
    id: 'ink',
    name: '墨染',
    text: {
      tagline: '墨从书里洇出来',
      description:
        '书卡上的墨一层层洇开、吞掉书架，清水追着墨洗完露出一张新纸，纸后已经是阅读页；合书倒放：纸重新被墨吃回去、收墨落回书卡。',
      durationLabel: '约 0.8 秒'
    },
    open: INK_OPEN,
    close: reverseCloseTiming(INK_OPEN),
    Stage: BookStageInk,
    Poster: BookCoverPoster,
    fadeReaderOnBack: false,
    reverseClose: true,
    buildOpen: inkBuildOpen,
    playOpen: inkPlayOpen
  },
  dive: {
    id: 'dive',
    name: '穿页',
    text: {
      tagline: '镜头穿过封面进入书页',
      description:
        '书卡像一扇门：镜头加速推进、穿过封面，纸页从画面外接住整屏；合书倒放：从书页里退出来，镜头拉回书架，封面落回原位。',
      durationLabel: '约 0.8 秒'
    },
    open: DIVE_OPEN,
    close: reverseCloseTiming(DIVE_OPEN),
    Stage: BookStageDive,
    Poster: BookCoverPoster,
    fadeReaderOnBack: false,
    reverseClose: true,
    buildOpen: diveBuildOpen,
    playOpen: divePlayOpen
  }
}

export const BOOK_MOTION_ORDER: readonly BookMotion[] = BOOK_MOTIONS

export function getBookMotionSpec(id: BookMotion | null | undefined): BookMotionSpec {
  return (id && BOOK_MOTION_SPECS[id]) || BOOK_MOTION_SPECS.paper
}

export type { MotionPosterProps, MotionStageProps }
