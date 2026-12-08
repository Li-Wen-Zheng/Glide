/**
 * 纸页（paper）：书卡起飞、纸叶轻翻、书页摊开成屏幕；
 * 合书时阅读页收拢回书册、多页轻翻合拢、伴随投影与弧线轻柔落回书架。
 *
 * 所有分段关键帧保持速度连续（不在中间点把曲线归零停帧，也不用 opacity 关键帧
 * 把 transform 切成碎段），确保动效丰富的同时全程顺滑不卡顿。
 */

import type { BookGeometry } from './book-stage'
import { type StageElements, play, px, sc } from './book-motion-shared'

export const PAPER_OPEN = {
  /** 整段入场（书卡 → 正中 → 翻页 → 铺满）的总时长 */
  total: 640,
  /** 纸页正好盖住屏幕的时刻：这一刻切路由，幕布后面不会有空档 */
  filledAt: 640,
  /** 阅读器就绪后，纸页揭幕的时长 */
  revealFor: 190
} as const

export const PAPER_CLOSE = {
  /** 从满屏收拢、翻页合封、弧线归架并落位定格的总时长 */
  total: 680,
  /** 书已经稳稳落回书卡的时刻（与 total 对齐，配合隐藏真卡帧实现零重影交接） */
  landedAt: 680,
  /** 阅读器可以卸载的时刻：纸色对齐层已经完全盖住阅读页 */
  readerCoverMs: 95
} as const

/** 位移/缩放的起飞段：起势利落、末端保留余速滑入下一段（不归零急刹） */
const EASE_FLIGHT_IN = 'cubic-bezier(0.30, 0.70, 0.52, 0.88)'
/** 居中后无缝加速扑满全屏 */
const EASE_ZOOM_FILL = 'cubic-bezier(0.55, 0.025, 0.22, 1)'
/** 合书初始收拢：快速缩入中心并保留余速接给飞回段 */
const EASE_SHRINK_IN = 'cubic-bezier(0.24, 0.64, 0.48, 0.88)'
/** 合书飞回书架：顺滑接管余速并柔缓停稳在书卡槽位 */
const EASE_RETURN_LAND = 'cubic-bezier(0.26, 0.68, 0.32, 1)'
/** 翻页/掀封前半程（0°→-88°）：从静止加速穿过垂直面 */
const EASE_FLIP_ACCEL = 'cubic-bezier(0.44, 0, 0.74, 0.52)'
/** 翻页/掀封后半程（-88°→终点）：以匹配角速度接住并柔缓落定 */
const EASE_FLIP_DECEL = 'cubic-bezier(0.28, 0.56, 0.34, 1)'

interface LeafMotion {
  openStart: number
  openEnd: number
  openAngle: number
  closeStart: number
  closeEnd: number
  closeAngle: number
  peakSkew: number
  peakOpacity: number
}

const LEAF_MOTIONS: readonly LeafMotion[] = [
  {
    openStart: 0.14,
    openEnd: 0.45,
    openAngle: -165,
    closeStart: 0.2,
    closeEnd: 0.48,
    closeAngle: -165,
    peakSkew: -2.4,
    peakOpacity: 1
  },
  {
    openStart: 0.19,
    openEnd: 0.5,
    openAngle: -160,
    closeStart: 0.15,
    closeEnd: 0.43,
    closeAngle: -160,
    peakSkew: -3,
    peakOpacity: 0.96
  },
  {
    openStart: 0.24,
    openEnd: 0.55,
    openAngle: -155,
    closeStart: 0.1,
    closeEnd: 0.38,
    closeAngle: -155,
    peakSkew: -3.4,
    peakOpacity: 0.92
  }
]

interface MoteSpec {
  sx: number
  sy: number
  dx: number
  dy: number
  scale: number
  delay: number
}

const MOTE_SPECS: readonly MoteSpec[] = [
  { sx: -14, sy: -42, dx: -74, dy: -96, scale: 1.1, delay: 0 },
  { sx: 16, sy: -26, dx: 68, dy: -82, scale: 0.95, delay: 0.025 },
  { sx: -22, sy: 12, dx: -86, dy: -22, scale: 1.25, delay: 0.045 },
  { sx: 18, sy: 34, dx: 78, dy: 16, scale: 0.9, delay: 0.02 },
  { sx: -6, sy: -64, dx: -38, dy: -118, scale: 0.85, delay: 0.055 },
  { sx: 10, sy: 58, dx: 46, dy: 72, scale: 1.05, delay: 0.035 }
]

/**
 * 书页翻飞：把 transform 与 opacity 拆成两条独立轨道，避免淡入/淡出节点
 * 把旋转切成多段急刹；前半程加速过中线，后半程顺势减速落定。
 */
function animateLeaves(
  leaves: HTMLElement[],
  duration: number,
  mode: 'open' | 'close'
): (Animation | null)[] {
  const anims: (Animation | null)[] = []
  for (let index = 0; index < leaves.length; index += 1) {
    const leaf = leaves[index]
    const spec = LEAF_MOTIONS[index] ?? LEAF_MOTIONS[LEAF_MOTIONS.length - 1]
    const isOpen = mode === 'open'
    const s = isOpen ? spec.openStart : spec.closeStart
    const e = isOpen ? spec.openEnd : spec.closeEnd
    const mid = s + (e - s) * 0.48
    const fadeIn = Math.min(s + 0.045, mid)
    const fadeOut = Math.max(e - 0.05, mid)

    const startTransform = isOpen
      ? 'rotateY(-6deg) skewY(0deg) scaleX(1)'
      : `rotateY(${spec.closeAngle}deg) skewY(0deg) scaleX(1)`
    const midTransform = `rotateY(-86deg) skewY(${spec.peakSkew}deg) scaleX(1.03)`
    const endTransform = isOpen
      ? `rotateY(${spec.openAngle}deg) skewY(0deg) scaleX(1)`
      : 'rotateY(-2deg) skewY(0deg) scaleX(1)'

    anims.push(
      play(
        leaf,
        [
          { offset: 0, transform: startTransform },
          { offset: s, easing: EASE_FLIP_ACCEL, transform: startTransform },
          { offset: mid, easing: EASE_FLIP_DECEL, transform: midTransform },
          { offset: e, transform: endTransform },
          { offset: 1, transform: endTransform }
        ],
        duration
      ),
      play(
        leaf,
        [
          { offset: 0, opacity: 0 },
          { offset: s, easing: 'ease-out', opacity: 0 },
          { offset: fadeIn, easing: 'linear', opacity: spec.peakOpacity },
          { offset: fadeOut, easing: 'ease-in', opacity: spec.peakOpacity },
          { offset: e, opacity: 0 },
          { offset: 1, opacity: 0 }
        ],
        duration
      )
    )
  }
  return anims
}

function animateMotes(
  motes: HTMLElement[],
  duration: number,
  mode: 'open' | 'close',
  centerScale: number
): (Animation | null)[] {
  const spread = Math.max(0.85, Math.min(1.4, centerScale * 0.65))
  const startBase = mode === 'open' ? 0.16 : 0.2
  const endBase = mode === 'open' ? 0.78 : 0.78
  const anims: (Animation | null)[] = []

  for (let index = 0; index < motes.length; index += 1) {
    const mote = motes[index]
    const spec = MOTE_SPECS[index % MOTE_SPECS.length]
    const s = startBase + spec.delay
    const peak = s + 0.14
    const e = Math.min(0.94, endBase + spec.delay)
    const sx = Math.round(spec.sx * spread)
    const sy = Math.round(spec.sy * spread)
    const dx = Math.round(spec.dx * spread)
    const dy = Math.round((spec.dy + (mode === 'close' ? 14 : -10)) * spread)

    anims.push(
      play(
        mote,
        [
          { offset: 0, transform: `translate(${sx}px, ${sy}px) scale(0.55)` },
          {
            offset: s,
            easing: 'cubic-bezier(0.22, 0.68, 0.36, 1)',
            transform: `translate(${sx}px, ${sy}px) scale(0.65)`
          },
          { offset: e, transform: `translate(${dx}px, ${dy}px) scale(${spec.scale})` },
          { offset: 1, transform: `translate(${dx}px, ${dy}px) scale(${spec.scale})` }
        ],
        duration
      ),
      play(
        mote,
        [
          { offset: 0, opacity: 0 },
          { offset: s, easing: 'ease-out', opacity: 0 },
          { offset: peak, easing: 'ease-in', opacity: 0.58 },
          { offset: e, opacity: 0 },
          { offset: 1, opacity: 0 }
        ],
        duration
      )
    )
  }
  return anims
}

/**
 * 入场：书卡起跳顺滑滑向正中、掀开封面并轻翻书页、纸页无缝加速铺满全屏。
 */
export function playPaperOpen(els: StageElements, g: BookGeometry): Animation[] {
  const { offsetX: ox, offsetY: oy, centerScale: cs, fillScale: fs } = g
  const zoomScale = Math.min(fs, cs * 2.45)
  const T = PAPER_OPEN.total
  const anims: (Animation | null)[] = []

  // 1. 主体位移与缩放：封顶在 2.45× 居中尺度，配合纸幕顺滑融入全屏，避免 7× 放大触发巨型图层重光栅化
  anims.push(
    play(
      els.book,
      [
        {
          offset: 0,
          easing: EASE_FLIGHT_IN,
          transform: `translate(${px(ox)}, ${px(oy)}) scale(1)`
        },
        {
          offset: 0.54,
          easing: EASE_ZOOM_FILL,
          transform: `translate(0px, 0px) scale(${sc(cs * 1.04)})`
        },
        { offset: 1, transform: `translate(0px, 0px) scale(${sc(zoomScale)})` }
      ],
      T
    ),
    play(
      els.book,
      [
        { offset: 0, opacity: 1 },
        { offset: 0.62, easing: 'ease-out', opacity: 1 },
        { offset: 0.92, opacity: 0 },
        { offset: 1, opacity: 0 }
      ],
      T
    )
  )

  // 2. 起跳抛物线弧度 + 手腕微倾（与位移解耦，形成自然抛物线而不打断主轨迹速度）
  anims.push(
    play(
      els.lift,
      [
        {
          offset: 0,
          easing: 'cubic-bezier(0.28, 0.68, 0.52, 0.92)',
          transform: 'translateY(0px) rotate(0deg) rotateX(0deg) rotateY(0deg)'
        },
        {
          offset: 0.24,
          easing: 'cubic-bezier(0.42, 0.08, 0.55, 0.92)',
          transform: 'translateY(-11px) rotate(-1.6deg) rotateX(8deg) rotateY(3.5deg)'
        },
        {
          offset: 0.52,
          easing: 'cubic-bezier(0.32, 0.62, 0.36, 1)',
          transform: 'translateY(-2px) rotate(0.5deg) rotateX(3deg) rotateY(-4deg)'
        },
        {
          offset: 0.74,
          transform: 'translateY(0px) rotate(0deg) rotateX(0deg) rotateY(0deg)'
        },
        {
          offset: 1,
          transform: 'translateY(0px) rotate(0deg) rotateX(0deg) rotateY(0deg)'
        }
      ],
      T
    )
  )

  // 3. 随行地面投影：位移同步主体轨迹，透明度单独控制避免打断速度
  if (els.shadow) {
    anims.push(
      play(
        els.shadow,
        [
          {
            offset: 0,
            easing: EASE_FLIGHT_IN,
            transform: `translate(${px(ox)}, ${px(oy + 4)}) scale(1.02)`
          },
          {
            offset: 0.54,
            easing: EASE_ZOOM_FILL,
            transform: `translate(0px, 24px) scale(${sc(cs * 1.16)})`
          },
          {
            offset: 1,
            transform: `translate(0px, 28px) scale(${sc(cs * 1.32)})`
          }
        ],
        T
      ),
      play(
        els.shadow,
        [
          { offset: 0, easing: 'ease-out', opacity: 0.34 },
          { offset: 0.24, easing: 'ease-in-out', opacity: 0.6 },
          { offset: 0.54, easing: 'ease-out', opacity: 0.48 },
          { offset: 0.78, opacity: 0 },
          { offset: 1, opacity: 0 }
        ],
        T
      )
    )
  }

  // 4. 起飞瞬间书卡原位的轻微暖金光环
  if (els.landing) {
    anims.push(
      play(
        els.landing,
        [
          {
            offset: 0,
            easing: 'ease-out',
            opacity: 0,
            transform: `translate(${px(ox)}, ${px(oy)}) scale(0.98)`
          },
          {
            offset: 0.1,
            easing: 'ease-out',
            opacity: 0.72,
            transform: `translate(${px(ox)}, ${px(oy)}) scale(1.04)`
          },
          {
            offset: 0.28,
            opacity: 0,
            transform: `translate(${px(ox)}, ${px(oy)}) scale(1.1)`
          },
          {
            offset: 1,
            opacity: 0,
            transform: `translate(${px(ox)}, ${px(oy)}) scale(1.1)`
          }
        ],
        T
      )
    )
  }

  // 5. 摊开偏移：随封面掀开顺滑带出双页居中，铺屏时自然滑回正中
  anims.push(
    play(
      els.figure,
      [
        {
          offset: 0,
          easing: 'cubic-bezier(0.38, 0.04, 0.45, 0.92)',
          transform: 'translateX(0%)'
        },
        {
          offset: 0.48,
          easing: 'cubic-bezier(0.42, 0.08, 0.24, 1)',
          transform: 'translateX(44%)'
        },
        { offset: 0.9, transform: 'translateX(0%)' },
        { offset: 1, transform: 'translateX(0%)' }
      ],
      T
    )
  )

  // 6. 封面掀开：几乎起飞即掀封，中线全速掠过，末尾柔缓落定不猛弹
  anims.push(
    play(
      els.cover,
      [
        { offset: 0, transform: 'rotateY(0deg)' },
        { offset: 0.04, easing: EASE_FLIP_ACCEL, transform: 'rotateY(0deg)' },
        { offset: 0.28, easing: EASE_FLIP_DECEL, transform: 'rotateY(-88deg)' },
        { offset: 0.54, easing: 'ease-out', transform: 'rotateY(-174deg)' },
        { offset: 0.64, transform: 'rotateY(-170deg)' },
        { offset: 1, transform: 'rotateY(-170deg)' }
      ],
      T
    )
  )

  // 7. 封面迎光掠过的高光带
  if (els.glint) {
    anims.push(
      play(
        els.glint,
        [
          { offset: 0, easing: 'ease-out', opacity: 0, transform: 'translateX(-75%)' },
          {
            offset: 0.15,
            easing: 'cubic-bezier(0.28, 0.6, 0.4, 1)',
            opacity: 0.85,
            transform: 'translateX(-8%)'
          },
          { offset: 0.36, opacity: 0, transform: 'translateX(85%)' },
          { offset: 1, opacity: 0, transform: 'translateX(85%)' }
        ],
        T
      )
    )
  }

  // 8. 书页扇面依次翻飞
  anims.push(...animateLeaves(els.leaves, T, 'open'))

  // 9. 翻页微尘
  anims.push(...animateMotes(els.motes, T, 'open', cs))

  // 10. 封面投在内页上的影子
  anims.push(
    play(
      els.cast,
      [
        { offset: 0, opacity: 0 },
        { offset: 0.18, easing: 'ease-in-out', opacity: 0 },
        { offset: 0.44, easing: 'ease-out', opacity: 1 },
        { offset: 0.7, opacity: 0 },
        { offset: 1, opacity: 0 }
      ],
      T
    )
  )

  // 11. 合着时的书口厚度
  anims.push(
    play(
      els.edges,
      [
        { offset: 0, opacity: 1, transform: 'scaleX(1)' },
        { offset: 0.08, easing: 'ease-out', opacity: 1, transform: 'scaleX(1)' },
        { offset: 0.24, opacity: 0, transform: 'scaleX(0.45)' },
        { offset: 1, opacity: 0, transform: 'scaleX(0.45)' }
      ],
      T
    )
  )

  // 12. 内页排版线在放大铺屏前柔化退去，避免拉糊
  anims.push(
    play(
      els.face,
      [
        { offset: 0, opacity: 1 },
        { offset: 0.52, easing: 'cubic-bezier(0.4, 0, 0.3, 1)', opacity: 1 },
        { offset: 0.74, opacity: 0 },
        { offset: 1, opacity: 0 }
      ],
      T
    )
  )

  // 13. 书架压淡成纸色
  anims.push(
    play(
      els.scrim,
      [
        { offset: 0, easing: 'cubic-bezier(0.25, 0.6, 0.35, 1)', opacity: 0 },
        { offset: 0.48, easing: 'linear', opacity: 0.96 },
        { offset: 1, opacity: 0.99 }
      ],
      T
    )
  )

  // 14. 末段顺滑对齐阅读主题纸色，夜间模式揭幕不闪白
  anims.push(
    play(
      els.tint,
      [
        { offset: 0, opacity: 0 },
        { offset: 0.7, easing: 'cubic-bezier(0.38, 0.04, 0.3, 1)', opacity: 0 },
        { offset: 0.98, opacity: 1 },
        { offset: 1, opacity: 1 }
      ],
      T
    )
  )

  return anims.filter((anim): anim is Animation => Boolean(anim))
}

/**
 * 合书：阅读页融进纸色后立即让出收拢中的书册 → 纸叶连翻、封面合拢 →
 * 沿连续抛物线带投影飞回书架，暖光轻触落位。
 */
export function playPaperClose(
  els: StageElements,
  g: BookGeometry,
  handoff = true
): Animation[] {
  const { offsetX: ox, offsetY: oy, centerScale: cs, fillScale: fs } = g
  const zoomScale = Math.min(fs, cs * 2.45)
  const T = PAPER_CLOSE.total
  const anims: (Animation | null)[] = []

  // 1. 书页从纸色收拢并直接滑向书架槽位：transform 与 opacity 分轨，全程不停顿
  if (handoff) {
    anims.push(
      play(
        els.book,
        [
          {
            offset: 0,
            easing: EASE_SHRINK_IN,
            transform: `translate(0px, 0px) scale(${sc(zoomScale)})`
          },
          {
            offset: 0.3,
            easing: EASE_RETURN_LAND,
            transform: `translate(${px(ox * 0.08)}, ${px(oy * 0.08)}) scale(${sc(cs * 1.3)})`
          },
          {
            offset: 1,
            transform: `translate(${px(ox)}, ${px(oy)}) scale(1)`
          }
        ],
        T
      ),
      play(
        els.book,
        [
          { offset: 0, easing: 'cubic-bezier(0.25, 0.6, 0.4, 1)', opacity: 0.15 },
          { offset: 0.18, opacity: 1 },
          { offset: 1, opacity: 1 }
        ],
        T
      )
    )
  } else {
    anims.push(
      play(
        els.book,
        [
          {
            offset: 0,
            easing: EASE_SHRINK_IN,
            transform: `translate(0px, 0px) scale(${sc(zoomScale)})`
          },
          {
            offset: 0.38,
            easing: 'cubic-bezier(0.35, 0.12, 0.32, 1)',
            transform: `translate(0px, 0px) scale(${sc(cs)})`
          },
          {
            offset: 1,
            transform: `translate(0px, 16px) scale(${sc(cs * 0.88)})`
          }
        ],
        T
      ),
      play(
        els.book,
        [
          { offset: 0, easing: 'cubic-bezier(0.25, 0.6, 0.4, 1)', opacity: 0.15 },
          { offset: 0.18, opacity: 1 },
          { offset: 0.72, easing: 'ease-in', opacity: 1 },
          { offset: 1, opacity: 0 }
        ],
        T
      )
    )
  }

  // 2. 书本 3D 姿态与弧线抬升：迎向合封后直接随抛物线贴落书架，末尾不提前停帧
  anims.push(
    play(
      els.lift,
      handoff
        ? [
            {
              offset: 0,
              easing: 'cubic-bezier(0.32, 0.55, 0.55, 0.92)',
              transform: 'translateY(0px) rotate(0deg) rotateX(0deg) rotateY(0deg)'
            },
            {
              offset: 0.32,
              easing: 'cubic-bezier(0.38, 0.15, 0.55, 0.92)',
              transform: 'translateY(-6px) rotate(1.2deg) rotateX(6deg) rotateY(-5deg)'
            },
            {
              offset: 0.64,
              easing: 'cubic-bezier(0.25, 0.62, 0.35, 1)',
              transform: 'translateY(-14px) rotate(-1.8deg) rotateX(8deg) rotateY(4deg)'
            },
            {
              offset: 1,
              transform: 'translateY(0px) rotate(0deg) rotateX(0deg) rotateY(0deg)'
            }
          ]
        : [
            {
              offset: 0,
              easing: 'cubic-bezier(0.32, 0.55, 0.55, 0.92)',
              transform: 'translateY(0px) rotate(0deg) rotateX(0deg) rotateY(0deg)'
            },
            {
              offset: 0.4,
              easing: 'cubic-bezier(0.32, 0.55, 0.35, 1)',
              transform: 'translateY(-4px) rotate(1.2deg) rotateX(6deg) rotateY(-5deg)'
            },
            {
              offset: 1,
              transform: 'translateY(0px) rotate(0deg) rotateX(6deg) rotateY(0deg)'
            }
          ],
      T
    )
  )

  // 3. 随行地面投影：与主体同步收拢归位
  if (els.shadow) {
    anims.push(
      play(
        els.shadow,
        handoff
          ? [
              {
                offset: 0,
                easing: EASE_SHRINK_IN,
                transform: `translate(0px, 28px) scale(${sc(cs * 1.3)})`
              },
              {
                offset: 0.3,
                easing: EASE_RETURN_LAND,
                transform: `translate(${px(ox * 0.08)}, ${px(oy * 0.08 + 22)}) scale(${sc(cs * 1.3 * 1.12)})`
              },
              {
                offset: 1,
                transform: `translate(${px(ox)}, ${px(oy + 3)}) scale(1)`
              }
            ]
          : [
              {
                offset: 0,
                easing: EASE_SHRINK_IN,
                transform: `translate(0px, 26px) scale(${sc(cs * 1.25)})`
              },
              {
                offset: 0.38,
                easing: 'cubic-bezier(0.35, 0.12, 0.32, 1)',
                transform: `translate(0px, 24px) scale(${sc(cs * 1.15)})`
              },
              {
                offset: 1,
                transform: `translate(0px, 32px) scale(${sc(cs * 0.96)})`
              }
            ],
        T
      ),
      play(
        els.shadow,
        handoff
          ? [
              { offset: 0, opacity: 0 },
              { offset: 0.14, easing: 'ease-out', opacity: 0 },
              { offset: 0.38, easing: 'ease-in-out', opacity: 0.58 },
              { offset: 0.78, easing: 'ease-out', opacity: 0.42 },
              { offset: 0.98, opacity: 0 },
              { offset: 1, opacity: 0 }
            ]
          : [
              { offset: 0, opacity: 0 },
              { offset: 0.14, easing: 'ease-out', opacity: 0 },
              { offset: 0.38, easing: 'ease-in-out', opacity: 0.56 },
              { offset: 0.94, opacity: 0 },
              { offset: 1, opacity: 0 }
            ],
        T
      )
    )
  }

  // 4. 落位瞬间的暖金微光涟漪（仅正常归架时出现）
  if (els.landing) {
    anims.push(
      play(
        els.landing,
        handoff
          ? [
              {
                offset: 0,
                opacity: 0,
                transform: `translate(${px(ox)}, ${px(oy)}) scale(0.95)`
              },
              {
                offset: 0.82,
                easing: 'ease-out',
                opacity: 0,
                transform: `translate(${px(ox)}, ${px(oy)}) scale(0.96)`
              },
              {
                offset: 0.92,
                easing: 'cubic-bezier(0.22, 0.68, 0.36, 1)',
                opacity: 0.78,
                transform: `translate(${px(ox)}, ${px(oy)}) scale(1.015)`
              },
              {
                offset: 1,
                opacity: 0,
                transform: `translate(${px(ox)}, ${px(oy)}) scale(1.07)`
              }
            ]
          : [
              { offset: 0, opacity: 0 },
              { offset: 1, opacity: 0 }
            ],
        T
      )
    )
  }

  // 5. 摊开偏移：立刻展开双页感，再随合封顺滑收正（不在 50% 故意停住）
  anims.push(
    play(
      els.figure,
      [
        {
          offset: 0,
          easing: 'cubic-bezier(0.28, 0.65, 0.48, 0.92)',
          transform: 'translateX(0%)'
        },
        {
          offset: 0.26,
          easing: 'cubic-bezier(0.36, 0.12, 0.32, 1)',
          transform: 'translateX(44%)'
        },
        { offset: 0.58, transform: 'translateX(0%)' },
        { offset: 1, transform: 'translateX(0%)' }
      ],
      T
    )
  )

  // 6. 封面合拢：纸幕刚散即见封面向内合上，中线顺滑掠过、轻柔缓冲贴合（不穿模）
  anims.push(
    play(
      els.cover,
      [
        { offset: 0, transform: 'rotateY(-170deg)' },
        { offset: 0.12, easing: EASE_FLIP_ACCEL, transform: 'rotateY(-170deg)' },
        { offset: 0.34, easing: EASE_FLIP_DECEL, transform: 'rotateY(-88deg)' },
        { offset: 0.56, easing: 'ease-out', transform: 'rotateY(-2deg)' },
        { offset: 0.64, transform: 'rotateY(0deg)' },
        { offset: 1, transform: 'rotateY(0deg)' }
      ],
      T
    )
  )

  // 7. 封面迎面合上时扫过的高光带
  if (els.glint) {
    anims.push(
      play(
        els.glint,
        [
          { offset: 0, opacity: 0, transform: 'translateX(-75%)' },
          { offset: 0.28, easing: 'ease-out', opacity: 0, transform: 'translateX(-75%)' },
          {
            offset: 0.42,
            easing: 'cubic-bezier(0.28, 0.6, 0.4, 1)',
            opacity: 0.85,
            transform: 'translateX(-8%)'
          },
          { offset: 0.66, opacity: 0, transform: 'translateX(92%)' },
          { offset: 1, opacity: 0, transform: 'translateX(92%)' }
        ],
        T
      )
    )
  }

  // 8. 三张内页纸扇在封面合拢前依次翻回右页并收进书口
  anims.push(...animateLeaves(els.leaves, T, 'close'))

  // 9. 合书轻风带起的微尘
  anims.push(...animateMotes(els.motes, T, 'close', cs))

  // 10. 封面压回内页的投影
  anims.push(
    play(
      els.cast,
      [
        { offset: 0, opacity: 0.85 },
        { offset: 0.22, easing: 'ease-in-out', opacity: 0.85 },
        { offset: 0.52, opacity: 0 },
        { offset: 1, opacity: 0 }
      ],
      T
    )
  )

  // 11. 书口厚度随封面合上而略微呼气回弹
  anims.push(
    play(
      els.edges,
      [
        { offset: 0, opacity: 0, transform: 'scaleX(0.45)' },
        { offset: 0.28, easing: 'ease-out', opacity: 0, transform: 'scaleX(0.45)' },
        { offset: 0.48, easing: 'ease-out', opacity: 1, transform: 'scaleX(1.22)' },
        { offset: 0.6, opacity: 1, transform: 'scaleX(1)' },
        { offset: 1, opacity: 1, transform: 'scaleX(1)' }
      ],
      T
    )
  )

  // 12. 内页排版线：满屏阶段先隐藏避免拉伸，缩回过程自然显现
  anims.push(
    play(
      els.face,
      [
        { offset: 0, opacity: 0 },
        { offset: 0.12, easing: 'ease-out', opacity: 0 },
        { offset: 0.28, opacity: 1 },
        { offset: 1, opacity: 1 }
      ],
      T
    )
  )

  // 13. 立体光饰在落位前退掉，保持与真书卡像素级一致
  anims.push(
    play(
      els.shine,
      [
        { offset: 0, opacity: 0.85 },
        { offset: 0.7, easing: 'ease-out', opacity: 0.85 },
        { offset: 0.98, opacity: 0 },
        { offset: 1, opacity: 0 }
      ],
      T
    )
  )

  anims.push(
    play(
      els.spine,
      [
        { offset: 0, opacity: 1 },
        { offset: 0.7, easing: 'ease-out', opacity: 1 },
        { offset: 0.98, opacity: 0 },
        { offset: 1, opacity: 0 }
      ],
      T
    )
  )

  // 14. 纸幕：快速承接阅读页；书飞向书架时书架柔和浮现
  anims.push(
    play(
      els.scrim,
      [
        { offset: 0, easing: 'ease-out', opacity: 0 },
        { offset: 0.14, easing: 'linear', opacity: 0.95 },
        { offset: 0.5, easing: 'cubic-bezier(0.32, 0.6, 0.36, 1)', opacity: 0.88 },
        { offset: 0.92, opacity: 0 },
        { offset: 1, opacity: 0 }
      ],
      T
    )
  )

  // 15. 阅读主题纸色过渡层：0→13% 包住阅读页并完成卸载，随即直接退去（不静置停帧）
  anims.push(
    play(
      els.tint,
      [
        { offset: 0, easing: 'cubic-bezier(0.25, 0.65, 0.4, 1)', opacity: 0 },
        { offset: 0.13, easing: 'cubic-bezier(0.38, 0.04, 0.35, 1)', opacity: 1 },
        { offset: 0.27, opacity: 0 },
        { offset: 1, opacity: 0 }
      ],
      T
    )
  )

  return anims.filter((anim): anim is Animation => Boolean(anim))
}
