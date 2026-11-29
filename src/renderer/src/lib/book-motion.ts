/**
 * 开书 / 合书过场的同一条时间线。
 *
 * 为什么两段过场写在一个文件里：它们本来就是同一组关键帧的正反播放——开书是
 * 「书卡 → 正中 → 掀封 → 纸页铺满」，合书是「纸页铺满 → 合封 → 正中 → 书卡」。
 * 分成两套写，迟早会有一边改了、另一边忘了（这就是这一版之前的真实状况）。
 *
 * 只用 transform / opacity，全部走 WAAPI：关键帧要和屏幕尺寸对齐，
 * CSS 里算不出「书卡中心到视口中心」这类量；交给 JS 算一次、每帧只做合成，
 * 才不会在飞行途中掉帧。动画级的 easing 一律 linear，缓动写在每个关键帧上，
 * 否则整条时间轴会被整体拉伸，关键帧的时间点就对不上了。
 */

import type { BookGeometry } from './book-stage'

/** iOS 的默认「推进/缩放」曲线：起步快、尾巴长，落位时几乎感觉不到减速 */
const EASE_IOS = 'cubic-bezier(0.32, 0.72, 0, 1)'
/** 起跳：先冲出去一点，收得干净 */
const EASE_LIFT = 'cubic-bezier(0.22, 1.1, 0.36, 1)'
/** 落地/掀封末尾的回弹 */
const EASE_SETTLE = 'cubic-bezier(0.3, 1.4, 0.5, 1)'
/** 纸页扑面而来 */
const EASE_FILL = 'cubic-bezier(0.4, 0, 0.2, 1)'

export const OPEN_TIMING = {
  /** 整段入场（书卡 → 正中 → 掀封 → 铺满）的总时长 */
  total: 600,
  /** 纸页正好盖住屏幕的时刻：这一刻切路由，幕布后面不会有空档 */
  filledAt: 600,
  /** 阅读器就绪后，纸页揭幕的时长 */
  revealFor: 200
}

export const CLOSE_TIMING = {
  /** 从满屏收回到书卡的总时长 */
  total: 620,
  /** 书正好落在书卡上的时刻：这一刻替身整个撤掉，换回真实书卡 */
  landedAt: 558,
  /** 目标书卡量不到时改为原地淡出 */
  lostFor: 280
}

export interface StageElements {
  root: HTMLElement
  scrim: HTMLElement
  book: HTMLElement
  lift: HTMLElement
  tint: HTMLElement
  figure: HTMLElement
  page: HTMLElement
  face: HTMLElement
  cover: HTMLElement
  cast: HTMLElement
  edges: HTMLElement
  shine: HTMLElement
  spine: HTMLElement
}

const pick = <T extends Element>(root: ParentNode, selector: string): T | null =>
  root.querySelector<T>(selector)

/**
 * 从舞台根节点上取齐所有要动的元素。
 * 用 data-stage 而不是 class：class 是给人看的样式钩子，改样式时容易被顺手删掉。
 */
export function readStageElements(root: HTMLElement): StageElements | null {
  const scrim = pick<HTMLElement>(root, '[data-stage="scrim"]')
  const book = pick<HTMLElement>(root, '[data-stage="book"]')
  const lift = pick<HTMLElement>(root, '[data-stage="lift"]')
  const tint = pick<HTMLElement>(root, '[data-stage="tint"]')
  const figure = pick<HTMLElement>(root, '.book-figure')
  const page = pick<HTMLElement>(root, '.book-figure__page')
  const face = pick<HTMLElement>(root, '.book-figure__face')
  const cover = pick<HTMLElement>(root, '.book-figure__cover')
  const cast = pick<HTMLElement>(root, '.book-figure__cast')
  const edges = pick<HTMLElement>(root, '.book-figure__edges')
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
  return { root, scrim, book, lift, tint, figure, page, face, cover, cast, edges, shine, spine }
}

/** 浏览器不支持 WAAPI（老 WebView）时返回 null，调用方走瞬时降级 */
function play(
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
const px = (value: number): string => `${Math.round(value)}px`
const sc = (value: number): string => value.toFixed(4)

/**
 * 入场：书卡起跳 → 飞到正中 → 掀开封面 → 纸页铺满全屏。
 *
 * 关键的一步在最后四成：书页（也就是整本书的正面）等比放大到把屏幕盖住，
 * 同时「摊开偏移」从 50% 收回 0，于是封面被推向画面左边、页面正好落成整屏。
 * 这样看到的不是「一块纸在放大」，而是「这本书的这页摊开成了屏幕」。
 */
export function playOpenStage(els: StageElements, g: BookGeometry): Animation[] {
  const { offsetX: ox, offsetY: oy, centerScale: cs, fillScale: fs } = g
  const T = OPEN_TIMING.total
  const anims: (Animation | null)[] = []

  anims.push(
    play(
      els.book,
      [
        {
          offset: 0,
          easing: 'ease-out',
          transform: `translate(${px(ox)}, ${px(oy)}) scale(1)`
        },
        {
          offset: 0.08,
          easing: EASE_IOS,
          transform: `translate(${px(ox)}, ${px(oy - 7)}) scale(1.04)`
        },
        {
          offset: 0.4,
          easing: EASE_IOS,
          transform: `translate(${px(ox * 0.42)}, ${px(oy * 0.42 - 9)}) scale(${sc(1 + (cs - 1) * 0.86)})`
        },
        {
          offset: 0.55,
          easing: 'ease-out',
          transform: `translate(0px, 0px) scale(${sc(cs * 1.016)})`
        },
        {
          offset: 0.6,
          easing: EASE_FILL,
          transform: `translate(0px, 0px) scale(${sc(cs)})`
        },
        { offset: 1, transform: `translate(0px, 0px) scale(${sc(fs)})` }
      ],
      T
    )
  )

  // 起跳时书本微微后仰，给「被拿起来」一点重量感
  anims.push(
    play(
      els.lift,
      [
        { offset: 0, easing: EASE_IOS, transform: 'rotate(0deg) rotateX(0deg)' },
        { offset: 0.12, easing: EASE_IOS, transform: 'rotate(-1.1deg) rotateX(7deg)' },
        { offset: 0.42, transform: 'rotate(0deg) rotateX(0deg)' },
        { offset: 1, transform: 'rotate(0deg) rotateX(0deg)' }
      ],
      T
    )
  )

  // 摊开偏移：封面掀开时书脊滑到画面正中，页面铺满时再收回正中
  anims.push(
    play(
      els.figure,
      [
        { offset: 0, transform: 'translateX(0%)' },
        { offset: 0.25, easing: EASE_IOS, transform: 'translateX(0%)' },
        { offset: 0.6, easing: EASE_IOS, transform: 'translateX(50%)' },
        { offset: 1, transform: 'translateX(0%)' }
      ],
      T
    )
  )

  // 封面：绕书脊掀到 171°，末尾再回弹收正。
  // 关键帧必须显式写到 offset: 1——WAAPI 缺省会用「底层的值」补齐最后一段，
  // 于是封面会在铺满那 200ms 里自己转回 0°，整本书的脸盖在屏幕上。
  anims.push(
    play(
      els.cover,
      [
        { offset: 0, transform: 'rotateY(0deg)' },
        { offset: 0.25, easing: EASE_IOS, transform: 'rotateY(0deg)' },
        { offset: 0.4, easing: EASE_IOS, transform: 'rotateY(-92deg)' },
        { offset: 0.55, easing: EASE_SETTLE, transform: 'rotateY(-178deg)' },
        { offset: 0.6, transform: 'rotateY(-171deg)' },
        { offset: 1, transform: 'rotateY(-171deg)' }
      ],
      T
    )
  )

  // 封面投在内页上的影子：跟着掀开的进度来，别一上来就黑的
  anims.push(
    play(
      els.cast,
      [
        { offset: 0, opacity: 0 },
        { offset: 0.3, easing: 'ease', opacity: 0 },
        { offset: 0.5, easing: 'ease', opacity: 1 },
        { offset: 0.72, easing: 'ease', opacity: 0 },
        { offset: 1, opacity: 0 }
      ],
      T
    )
  )

  // 合着时的书口厚度：掀开后就没有了
  anims.push(
    play(
      els.edges,
      [
        { offset: 0, opacity: 1 },
        { offset: 0.14, easing: 'ease', opacity: 1 },
        { offset: 0.3, opacity: 0 },
        { offset: 1, opacity: 0 }
      ],
      T
    )
  )

  // 内页上的书名/横线：铺满之前先化掉，否则会被拉成一张糊纸
  anims.push(
    play(
      els.face,
      [
        { offset: 0, opacity: 1 },
        { offset: 0.62, easing: 'ease', opacity: 1 },
        { offset: 0.84, opacity: 0 },
        { offset: 1, opacity: 0 }
      ],
      T
    )
  )

  // 书架压淡成纸色：书飞起来之后，背后不该还有一排书卡在抢注意力
  anims.push(
    play(
      els.scrim,
      [
        { offset: 0, easing: 'ease-out', opacity: 0 },
        { offset: 0.45, easing: 'ease-out', opacity: 0.96 },
        { offset: 1, opacity: 0.99 }
      ],
      T
    )
  )

  // 铺满的最后一段把整屏压成阅读主题的纸色：夜间主题揭幕时不会闪一下白
  anims.push(
    play(
      els.tint,
      [
        { offset: 0, opacity: 0 },
        { offset: 0.86, easing: 'ease-in', opacity: 0 },
        { offset: 1, opacity: 1 }
      ],
      T
    )
  )

  return anims.filter((anim): anim is Animation => Boolean(anim))
}

/**
 * 合书：阅读页化进纸里 → 书在正中合上 → 飞回书卡。
 *
 * 与开书共用同一组几何（正中尺寸、书卡位移、封面角度），但**从正中那一帧起播**：
 * 阅读页本身已经是一整屏，再让一块空白纸从满屏缩回来只会多出两百毫秒的空白，
 * 所以合书直接把「摊开的书在正中」淡进幕布里，再倒着放完开书的后半段。
 *
 * `handoff`：目标书卡量得到时（默认）用「落位当帧撤掉替身」收尾——书卡本来就在原位
 * （而且整段飞行都看得见），替身落到书卡上的那一刻直接消失，换成下面那张真卡片；
 * 量不到书卡时才退化成原地淡出，因为没有东西能接住替身。
 */
export function playCloseStage(
  els: StageElements,
  g: BookGeometry,
  handoff = true
): Animation[] {
  const { offsetX: ox, offsetY: oy, centerScale: cs } = g
  const T = CLOSE_TIMING.total
  const land = CLOSE_TIMING.landedAt / T
  const anims: (Animation | null)[] = []

  // 书从比正中略大一点的位置落定（像刚从屏幕里退出来），接着飞回书卡
  anims.push(
    play(
      els.book,
      [
        {
          offset: 0,
          easing: 'ease-out',
          opacity: 0,
          transform: `translate(0px, 0px) scale(${sc(cs * 1.16)})`
        },
        {
          offset: 0.2,
          easing: EASE_IOS,
          opacity: 1,
          transform: `translate(0px, 0px) scale(${sc(cs)})`
        },
        {
          offset: 0.5,
          opacity: 1,
          transform: `translate(0px, 0px) scale(${sc(cs)})`
        },
        {
          offset: land,
          // 落位当帧直接撤掉替身：steps(1, jump-start) 的第一跳就发生在区间起点，
          // 于是透明度在落位那一刻直接跳到 0。这里不能淡出——替身和真实书卡是两次
          // 独立渲染（封面纹理、书脊阴影、进度徽章都不一样），交叉溶解会让整张封面
          // 出现重影/闪一下，这正是「合书最后闪一下」的来源。
          easing: handoff ? 'steps(1, jump-start)' : 'linear',
          opacity: 1,
          transform: `translate(${px(ox)}, ${px(oy)}) scale(1)`
        },
        {
          offset: 1,
          opacity: 0,
          transform: `translate(${px(ox)}, ${px(oy)}) scale(1)`
        }
      ],
      T
    )
  )

  // 飞回书架时书再抬一次，落位时压平
  anims.push(
    play(
      els.lift,
      [
        { offset: 0, transform: 'rotate(0deg) rotateX(0deg)' },
        { offset: 0.52, easing: EASE_IOS, transform: 'rotate(0deg) rotateX(0deg)' },
        { offset: 0.7, easing: EASE_IOS, transform: 'rotate(-1deg) rotateX(6deg)' },
        { offset: 0.92, transform: 'rotate(0deg) rotateX(0deg)' },
        { offset: 1, transform: 'rotate(0deg) rotateX(0deg)' }
      ],
      T
    )
  )

  // 摊开偏移：合封时书脊回到画面正中（和开书第 0.25→0.6 段正好反向）
  anims.push(
    play(
      els.figure,
      [
        { offset: 0, transform: 'translateX(50%)' },
        { offset: 0.2, transform: 'translateX(50%)' },
        { offset: 0.5, easing: EASE_IOS, transform: 'translateX(0%)' },
        { offset: 1, transform: 'translateX(0%)' }
      ],
      T
    )
  )

  anims.push(
    play(
      els.cover,
      [
        { offset: 0, transform: 'rotateY(-171deg)' },
        { offset: 0.22, easing: EASE_IOS, transform: 'rotateY(-171deg)' },
        { offset: 0.36, easing: EASE_IOS, transform: 'rotateY(-86deg)' },
        { offset: 0.47, easing: 'ease-out', transform: 'rotateY(-4deg)' },
        { offset: 0.52, transform: 'rotateY(0deg)' },
        { offset: 1, transform: 'rotateY(0deg)' }
      ],
      T
    )
  )

  // 封面压回内页时投下的影子跟着收掉
  anims.push(
    play(
      els.cast,
      [
        { offset: 0, opacity: 1 },
        { offset: 0.22, opacity: 1 },
        { offset: 0.36, easing: 'ease', opacity: 0.5 },
        { offset: 0.52, opacity: 0 },
        { offset: 1, opacity: 0 }
      ],
      T
    )
  )

  // 合上之后书口厚度才出现
  anims.push(
    play(
      els.edges,
      [
        { offset: 0, opacity: 0 },
        { offset: 0.3, easing: 'ease', opacity: 0 },
        { offset: 0.46, opacity: 1 },
        { offset: 1, opacity: 1 }
      ],
      T
    )
  )

  // 内页内容整段都在：合书时看到的就是摊开的那一页，不需要再淡入
  anims.push(
    play(
      els.face,
      [
        { offset: 0, opacity: 0.35 },
        { offset: 0.18, opacity: 1 },
        { offset: 1, opacity: 1 }
      ],
      T
    )
  )

  // 落位前把封面上的「立体光」收掉：书脊阴影和斜向反光是替身自己的装饰，
  // 真实书卡上没有。留着它们，替身撤掉的那一刻左边四分之一会突然变亮——
  // 和 1px 错位一样，这一下也是「合书最后闪一下」的一部分。
  anims.push(
    play(
      els.shine,
      [
        { offset: 0, opacity: 0.85 },
        { offset: 0.62, opacity: 0.85 },
        { offset: land, opacity: 0 },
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
        { offset: 0.62, opacity: 1 },
        { offset: land, opacity: 0 },
        { offset: 1, opacity: 0 }
      ],
      T
    )
  )

  // 纸幕先把阅读页接走；飞到一半时书架重新浮出来，书落位时它已经在原位等着了
  anims.push(
    play(
      els.scrim,
      [
        { offset: 0, easing: 'ease-out', opacity: 0 },
        { offset: 0.2, easing: 'ease', opacity: 0.96 },
        { offset: 0.56, easing: 'ease', opacity: 0.96 },
        { offset: 0.94, opacity: 0 },
        { offset: 1, opacity: 0 }
      ],
      T
    )
  )

  // 合书不需要纸色对齐层：书本身就是纸，再压一层反而会把书盖掉
  anims.push(
    play(
      els.tint,
      [
        { offset: 0, opacity: 0 },
        { offset: 1, opacity: 0 }
      ],
      T
    )
  )

  return anims.filter((anim): anim is Animation => Boolean(anim))
}

/** 入场末尾把整块幕布淡掉，露出已经就绪的阅读页 */
export function revealStage(els: StageElements, duration: number): Animation | null {
  return play(els.root, [{ opacity: 1 }, { offset: 1, opacity: 0 }], duration)
}

/** 就地收起（量不到书卡）或减少动效分支用 */
export function fadeStage(els: StageElements, duration: number): Animation | null {
  return play(els.root, [{ opacity: 1 }, { offset: 1, opacity: 0 }], duration)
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
