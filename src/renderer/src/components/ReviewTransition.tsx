import { useCallback, useLayoutEffect, useMemo, useRef } from 'react'
import { Icon } from './Icon'
import { useReducedMotion } from '../lib/reduced-motion'
import '../styles/review-transition.css'

export interface ReviewEntryOrigin {
  x: number
  y: number
  width: number
  height: number
}

export interface ReviewCardRect {
  left: number
  top: number
  width: number
  height: number
}

interface ReviewTransitionProps {
  /** 'enter': 书库 → 复习页入场；'leave': 复习页 → 书库退场衔接 */
  phase?: 'enter' | 'leave'
  origin?: ReviewEntryOrigin
  /** 退场时用于接住当前画面里的复习卡片，平滑飞回「复习」按钮 */
  cardRect?: ReviewCardRect | null
  /** 复习页队列是否已加载就绪；未就绪时停在满屏纸幕等它，兜底 1.5s */
  ready?: boolean
  /** 入场途中按 Esc 打断：立即原路倒放退回「复习」按钮 */
  aborting?: boolean
  /** 不挡住底层书库交互（退场与打断收回期间为 true） */
  passive?: boolean
  /** 纸幕已从按钮铺满全屏，且卡片舞台已汇聚到正中：切路由激活 Review */
  onCovered?: () => void
  /** 开始淡出纸幕、露出真实复习页 */
  onRevealing?: () => void
  /** 整段入场或退场过场结束，卸载覆盖层 */
  onDone: () => void
  /** 打断收回完成后卸载覆盖层 */
  onAborted?: () => void
}

const COVER_AT_MS = 270
const REVEAL_MS = 200
const LEAVE_TOTAL_MS = 360
const READY_FALLBACK_MS = 1500
const REDUCED_COVER_MS = 32
const REDUCED_REVEAL_MS = 80
const REDUCED_LEAVE_MS = 90

const DEFAULT_ORIGIN: ReviewEntryOrigin = {
  x: 960,
  y: 68,
  width: 76,
  height: 34
}

/**
 * 书库 ↔ 复习页双向过场：
 *   - enter：从「复习」按钮晕开琥珀微光并铺开圆形纸幕，叠卡飞到正中后淡出揭幕；
 *            途中按 Esc 可从当前帧丝滑倒放退回按钮。
 *   - leave：退回书库时，暖纸幕无缝承接复习页并将卡片收拢弧线飞回「复习」按钮。
 */
export default function ReviewTransition({
  phase = 'enter',
  origin,
  cardRect = null,
  ready = false,
  aborting = false,
  passive = false,
  onCovered,
  onRevealing,
  onDone,
  onAborted
}: ReviewTransitionProps): React.JSX.Element {
  const reduced = useReducedMotion()
  const rootRef = useRef<HTMLDivElement | null>(null)
  const scrimRef = useRef<HTMLDivElement | null>(null)
  const veilRef = useRef<HTMLDivElement | null>(null)
  const haloRef = useRef<HTMLDivElement | null>(null)
  const deckRef = useRef<HTMLDivElement | null>(null)
  const backCardRef = useRef<HTMLDivElement | null>(null)
  const frontCardRef = useRef<HTMLDivElement | null>(null)

  const animsRef = useRef<Animation[]>([])
  const timersRef = useRef<number[]>([])
  const revealRafRef = useRef<number | null>(null)
  const coveredRef = useRef(false)
  const leavingRef = useRef(false)
  const abortingRef = useRef(aborting)
  abortingRef.current = aborting
  const readyRef = useRef(ready)
  readyRef.current = ready

  const onCoveredRef = useRef(onCovered)
  onCoveredRef.current = onCovered
  const onRevealingRef = useRef(onRevealing)
  onRevealingRef.current = onRevealing
  const onDoneRef = useRef(onDone)
  onDoneRef.current = onDone
  const onAbortedRef = useRef(onAborted)
  onAbortedRef.current = onAborted

  const startReveal = useCallback(() => {
    if (leavingRef.current || abortingRef.current) return
    leavingRef.current = true
    if (revealRafRef.current !== null) {
      window.cancelAnimationFrame(revealRafRef.current)
      revealRafRef.current = null
    }
    onRevealingRef.current?.()

    const duration = reduced ? REDUCED_REVEAL_MS : REVEAL_MS
    const root = rootRef.current
    const deck = deckRef.current

    if (root && typeof root.animate === 'function') {
      animsRef.current.push(
        root.animate([{ opacity: 1 }, { opacity: 0 }], {
          duration,
          easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
          fill: 'forwards'
        })
      )
    }
    if (!reduced && deck && typeof deck.animate === 'function') {
      animsRef.current.push(
        deck.animate(
          [
            { transform: 'translate3d(0, 0, 0) scale(0.96)', opacity: 1 },
            { transform: 'translate3d(0, -4px, 0) scale(1)', opacity: 0 }
          ],
          {
            duration: Math.round(duration * 0.85),
            easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
            fill: 'forwards'
          }
        )
      )
    }

    timersRef.current.push(window.setTimeout(() => onDoneRef.current(), duration + 36))
  }, [reduced])

  const triggerCover = useCallback(() => {
    if (coveredRef.current || abortingRef.current) return
    coveredRef.current = true
    onCoveredRef.current?.()
    if (readyRef.current) {
      if (revealRafRef.current !== null) window.cancelAnimationFrame(revealRafRef.current)
      revealRafRef.current = window.requestAnimationFrame(() => {
        revealRafRef.current = null
        startReveal()
      })
      return
    }
    timersRef.current.push(
      window.setTimeout(() => {
        if (!leavingRef.current && !abortingRef.current) startReveal()
      }, READY_FALLBACK_MS)
    )
  }, [startReveal])

  const originX = origin?.x
  const originY = origin?.y
  const originW = origin?.width
  const originH = origin?.height
  const cardLeft = cardRect?.left
  const cardTop = cardRect?.top
  const cardWidth = cardRect?.width
  const cardHeight = cardRect?.height
  const hasCardRect =
    typeof cardLeft === 'number' &&
    typeof cardTop === 'number' &&
    typeof cardWidth === 'number' &&
    typeof cardHeight === 'number' &&
    cardWidth >= 80 &&
    cardHeight >= 80

  useLayoutEffect(() => {
    const root = rootRef.current
    const scrim = scrimRef.current
    const veil = veilRef.current
    const halo = haloRef.current
    const deck = deckRef.current
    const backCard = backCardRef.current
    const frontCard = frontCardRef.current
    if (!root) return

    const vw = Math.max(window.innerWidth, 320)
    const vh = Math.max(window.innerHeight, 240)
    const anims: Animation[] = []

    if (phase === 'leave') {
      const btn = document.querySelector<HTMLElement>('[data-review-entry="true"]')
      const btnRect = btn?.getBoundingClientRect()
      const targetOrigin: ReviewEntryOrigin =
        btnRect && btnRect.width > 4 && btnRect.height > 4
          ? {
              x: btnRect.left + btnRect.width / 2,
              y: btnRect.top + btnRect.height / 2,
              width: btnRect.width,
              height: btnRect.height
            }
          : {
              x: originX ?? Math.max(120, vw - 180),
              y: originY ?? DEFAULT_ORIGIN.y,
              width: originW ?? DEFAULT_ORIGIN.width,
              height: originH ?? DEFAULT_ORIGIN.height
            }
      const tx = Math.max(0, Math.min(vw, targetOrigin.x))
      const ty = Math.max(0, Math.min(vh, targetOrigin.y))
      const maxRadius = Math.ceil(
        Math.hypot(Math.max(tx, vw - tx), Math.max(ty, vh - ty)) + 32
      )
      const endR = Math.max(
        12,
        Math.round(Math.min(targetOrigin.width, targetOrigin.height) * 0.45)
      )
      const dx = Math.round(tx - vw / 2)
      const dy = Math.round(ty - vh / 2)

      root.style.setProperty('--rt-ox', `${tx}px`)
      root.style.setProperty('--rt-oy', `${ty}px`)

      if (reduced) {
        if (typeof root.animate === 'function') {
          anims.push(
            root.animate([{ opacity: 0.9 }, { opacity: 0 }], {
              duration: REDUCED_LEAVE_MS,
              easing: 'ease-out',
              fill: 'forwards'
            })
          )
        }
        animsRef.current = anims
        timersRef.current.push(window.setTimeout(() => onDoneRef.current(), REDUCED_LEAVE_MS + 20))
      } else if (typeof root.animate === 'function') {
        if (scrim) {
          anims.push(
            scrim.animate(
              [
                { opacity: 0.9, offset: 0 },
                { opacity: 0.9, offset: 0.16 },
                { opacity: 0, offset: 0.94 },
                { opacity: 0, offset: 1 }
              ],
              {
                duration: LEAVE_TOTAL_MS - 20,
                easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
                fill: 'forwards'
              }
            )
          )
        }

        if (veil) {
          anims.push(
            veil.animate(
              [
                { clipPath: `circle(${maxRadius}px at ${tx}px ${ty}px)` },
                { clipPath: `circle(${endR}px at ${tx}px ${ty}px)` }
              ],
              {
                delay: 55,
                duration: LEAVE_TOTAL_MS - 70,
                easing: 'cubic-bezier(0.34, 0.04, 0.22, 1)',
                fill: 'both'
              }
            ),
            veil.animate(
              [
                { opacity: 1, offset: 0 },
                { opacity: 1, offset: 0.78 },
                { opacity: 0, offset: 1 }
              ],
              {
                duration: LEAVE_TOTAL_MS - 10,
                easing: 'ease-out',
                fill: 'forwards'
              }
            )
          )
        }

        if (deck && hasCardRect) {
          const w = Math.round(cardWidth)
          const h = Math.round(cardHeight)
          deck.style.width = `${w}px`
          deck.style.height = `${h}px`
          deck.style.marginLeft = `${-w / 2}px`
          deck.style.marginTop = `${-h / 2}px`

          const sx = Math.round(cardLeft + cardWidth / 2 - vw / 2)
          const sy = Math.round(cardTop + cardHeight / 2 - vh / 2)

          anims.push(
            deck.animate(
              [
                { transform: `translate3d(${sx}px, ${sy}px, 0) scale(1) rotate(0deg)` },
                { transform: `translate3d(${dx}px, ${dy}px, 0) scale(0.15) rotate(5.5deg)` }
              ],
              {
                delay: 52,
                duration: LEAVE_TOTAL_MS - 65,
                easing: 'cubic-bezier(0.32, 0.04, 0.22, 1)',
                fill: 'both'
              }
            ),
            deck.animate(
              [
                { opacity: 0, offset: 0 },
                { opacity: 1, offset: 0.15 },
                { opacity: 1, offset: 0.78 },
                { opacity: 0, offset: 0.96 },
                { opacity: 0, offset: 1 }
              ],
              {
                duration: LEAVE_TOTAL_MS - 15,
                easing: 'ease-out',
                fill: 'forwards'
              }
            )
          )

          if (backCard) {
            anims.push(
              backCard.animate(
                [
                  { transform: 'translate3d(0, 0, 0) rotate(0deg)', offset: 0 },
                  { transform: 'translate3d(-10px, 5px, 0) rotate(-3deg)', offset: 0.42 },
                  { transform: 'translate3d(0, 0, 0) rotate(0deg)', offset: 1 }
                ],
                {
                  delay: 52,
                  duration: LEAVE_TOTAL_MS - 75,
                  easing: 'ease-in-out',
                  fill: 'both'
                }
              ),
              backCard.animate(
                [
                  { opacity: 0, offset: 0 },
                  { opacity: 0.56, offset: 0.42 },
                  { opacity: 0, offset: 0.92 },
                  { opacity: 0, offset: 1 }
                ],
                {
                  delay: 52,
                  duration: LEAVE_TOTAL_MS - 75,
                  easing: 'ease-out',
                  fill: 'both'
                }
              )
            )
          }

          if (frontCard) {
            frontCard.style.opacity = '1'
          }
        }

        if (halo) {
          anims.push(
            halo.animate(
              [
                { transform: 'translate(-50%, -50%) scale(0.35)' },
                { transform: 'translate(-50%, -50%) scale(1.9)' }
              ],
              {
                delay: 190,
                duration: LEAVE_TOTAL_MS - 190,
                easing: 'cubic-bezier(0.16, 1, 0.3, 1)',
                fill: 'both'
              }
            ),
            halo.animate(
              [
                { opacity: 0, offset: 0 },
                { opacity: 0.68, offset: 0.36 },
                { opacity: 0, offset: 1 }
              ],
              {
                delay: 190,
                duration: LEAVE_TOTAL_MS - 190,
                easing: 'ease-out',
                fill: 'both'
              }
            )
          )
        }

        animsRef.current = anims
        timersRef.current.push(window.setTimeout(() => onDoneRef.current(), LEAVE_TOTAL_MS + 16))
      } else {
        timersRef.current.push(window.setTimeout(() => onDoneRef.current(), 0))
      }

      return () => {
        if (revealRafRef.current !== null) {
          window.cancelAnimationFrame(revealRafRef.current)
          revealRafRef.current = null
        }
        for (const id of timersRef.current) window.clearTimeout(id)
        timersRef.current = []
        for (const anim of animsRef.current) {
          try {
            anim.cancel()
          } catch {
            // 忽略已销毁元素的动画取消异常
          }
        }
        animsRef.current = []
        coveredRef.current = false
        leavingRef.current = false
      }
    }

    // ---- enter 模式：从「复习」按钮铺开 ----
    const entry = {
      x: originX ?? Math.max(120, vw - 180),
      y: originY ?? DEFAULT_ORIGIN.y,
      width: originW ?? DEFAULT_ORIGIN.width,
      height: originH ?? DEFAULT_ORIGIN.height
    }
    const ox = Math.max(0, Math.min(vw, entry.x))
    const oy = Math.max(0, Math.min(vh, entry.y))
    const maxRadius = Math.ceil(
      Math.hypot(Math.max(ox, vw - ox), Math.max(oy, vh - oy)) + 32
    )
    const dx = Math.round(ox - vw / 2)
    const dy = Math.round(oy - vh / 2)

    root.style.setProperty('--rt-ox', `${ox}px`)
    root.style.setProperty('--rt-oy', `${oy}px`)

    if (!reduced && typeof root.animate === 'function') {
      if (scrim) {
        anims.push(
          scrim.animate([{ opacity: 0 }, { opacity: 1 }], {
            duration: 180,
            easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
            fill: 'forwards'
          })
        )
      }

      if (veil) {
        const startR = Math.max(12, Math.round(Math.min(entry.width, entry.height) * 0.45))
        anims.push(
          veil.animate(
            [
              { clipPath: `circle(${startR}px at ${ox}px ${oy}px)` },
              { clipPath: `circle(${maxRadius}px at ${ox}px ${oy}px)` }
            ],
            {
              duration: COVER_AT_MS,
              easing: 'cubic-bezier(0.26, 0.08, 0.22, 1)',
              fill: 'forwards'
            }
          ),
          veil.animate(
            [
              { opacity: 0.35, offset: 0 },
              { opacity: 1, offset: 0.42 },
              { opacity: 1, offset: 1 }
            ],
            {
              duration: COVER_AT_MS,
              easing: 'ease-out',
              fill: 'forwards'
            }
          )
        )
      }

      if (halo) {
        anims.push(
          halo.animate(
            [
              { transform: 'translate(-50%, -50%) scale(0.32)' },
              { transform: 'translate(-50%, -50%) scale(2.6)' }
            ],
            {
              duration: 310,
              easing: 'cubic-bezier(0.16, 1, 0.3, 1)',
              fill: 'forwards'
            }
          ),
          halo.animate(
            [
              { opacity: 0, offset: 0 },
              { opacity: 0.82, offset: 0.28 },
              { opacity: 0, offset: 1 }
            ],
            {
              duration: 310,
              easing: 'ease-out',
              fill: 'forwards'
            }
          )
        )
      }

      if (deck) {
        deck.style.width = ''
        deck.style.height = ''
        deck.style.marginLeft = ''
        deck.style.marginTop = ''
        anims.push(
          deck.animate(
            [
              { transform: `translate3d(${dx}px, ${dy}px, 0) scale(0.16) rotate(-7deg)` },
              { transform: 'translate3d(0, 0, 0) scale(0.96) rotate(0deg)' }
            ],
            {
              duration: COVER_AT_MS,
              easing: 'cubic-bezier(0.16, 1, 0.3, 1)',
              fill: 'forwards'
            }
          ),
          deck.animate(
            [
              { opacity: 0, offset: 0 },
              { opacity: 1, offset: 0.36 },
              { opacity: 1, offset: 1 }
            ],
            {
              duration: COVER_AT_MS,
              easing: 'ease-out',
              fill: 'forwards'
            }
          )
        )
      }

      if (backCard) {
        anims.push(
          backCard.animate(
            [
              { transform: 'translate3d(-14px, 9px, 0) rotate(-5deg)' },
              { transform: 'translate3d(0, 0, 0) rotate(0deg)' }
            ],
            {
              duration: COVER_AT_MS,
              easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
              fill: 'forwards'
            }
          ),
          backCard.animate(
            [
              { opacity: 0, offset: 0 },
              { opacity: 0.68, offset: 0.45 },
              { opacity: 0.16, offset: 1 }
            ],
            {
              duration: COVER_AT_MS,
              easing: 'ease-out',
              fill: 'forwards'
            }
          )
        )
      }

      if (frontCard) {
        anims.push(
          frontCard.animate(
            [{ opacity: 0.78, offset: 0 }, { opacity: 1, offset: 0.45 }, { opacity: 1, offset: 1 }],
            {
              duration: COVER_AT_MS,
              easing: 'ease-out',
              fill: 'forwards'
            }
          )
        )
      }
    }

    animsRef.current = anims

    timersRef.current.push(
      window.setTimeout(() => {
        triggerCover()
      }, reduced ? REDUCED_COVER_MS : COVER_AT_MS)
    )

    return () => {
      if (revealRafRef.current !== null) {
        window.cancelAnimationFrame(revealRafRef.current)
        revealRafRef.current = null
      }
      for (const id of timersRef.current) window.clearTimeout(id)
      timersRef.current = []
      for (const anim of animsRef.current) {
        try {
          anim.cancel()
        } catch {
          // 忽略已销毁元素的动画取消异常
        }
      }
      animsRef.current = []
      coveredRef.current = false
      leavingRef.current = false
    }
  }, [
    cardHeight,
    cardLeft,
    cardTop,
    cardWidth,
    hasCardRect,
    originH,
    originW,
    originX,
    originY,
    phase,
    reduced,
    triggerCover
  ])

  useLayoutEffect(() => {
    if (phase !== 'enter' || !aborting) return
    if (revealRafRef.current !== null) {
      window.cancelAnimationFrame(revealRafRef.current)
      revealRafRef.current = null
    }
    for (const id of timersRef.current) window.clearTimeout(id)
    timersRef.current = []

    let disposed = false
    let settleRaf = 0
    const finishAbort = (): void => {
      if (disposed) return
      disposed = true
      onAbortedRef.current?.()
    }

    const anims = animsRef.current
    if (reduced || anims.length === 0) {
      const id = window.setTimeout(finishAbort, 0)
      timersRef.current.push(id)
      return () => {
        disposed = true
        window.clearTimeout(id)
      }
    }

    const REVERSE_RATE = -1.3
    let maxCurrentTime = 0
    const reversedPromises: Promise<unknown>[] = []

    for (const anim of anims) {
      try {
        const timing = anim.effect?.getTiming()
        const rawDur = timing?.duration
        const dur = typeof rawDur === 'number' && Number.isFinite(rawDur) ? rawDur : COVER_AT_MS
        const rawCt = anim.currentTime
        const ct =
          typeof rawCt === 'number' && Number.isFinite(rawCt)
            ? Math.min(dur, Math.max(0, rawCt))
            : dur
        if (ct > maxCurrentTime) maxCurrentTime = ct
        if (ct <= 1) continue

        if (anim.playState === 'running') {
          if (typeof anim.updatePlaybackRate === 'function') {
            anim.updatePlaybackRate(REVERSE_RATE)
          } else {
            anim.playbackRate = REVERSE_RATE
          }
        } else {
          anim.currentTime = ct
          anim.playbackRate = REVERSE_RATE
          anim.play()
        }
        if (anim.finished) {
          reversedPromises.push(anim.finished.catch(() => {}))
        }
      } catch {
        // 忽略单个轨道异常
      }
    }

    if (maxCurrentTime <= 8) {
      const id = window.setTimeout(finishAbort, 0)
      timersRef.current.push(id)
      return () => {
        disposed = true
        window.clearTimeout(id)
      }
    }

    const estimatedMs = Math.ceil(maxCurrentTime / Math.abs(REVERSE_RATE))
    if (reversedPromises.length > 0) {
      void Promise.allSettled(reversedPromises).then(() => {
        if (disposed) return
        settleRaf = window.requestAnimationFrame(() => finishAbort())
      })
    }
    const fallbackId = window.setTimeout(finishAbort, estimatedMs + 64)
    timersRef.current.push(fallbackId)

    return () => {
      disposed = true
      if (settleRaf) window.cancelAnimationFrame(settleRaf)
      window.clearTimeout(fallbackId)
    }
  }, [aborting, phase, reduced])

  useLayoutEffect(() => {
    if (phase === 'enter' && ready && coveredRef.current && !abortingRef.current) {
      startReveal()
    }
  }, [phase, ready, startReveal])

  const isPassive = passive || aborting || phase === 'leave'
  const showDeck = !reduced && (phase === 'enter' || hasCardRect)

  return (
    <div
      ref={rootRef}
      className={`review-trans${phase === 'leave' ? ' review-trans--leave' : ''}${
        isPassive ? ' review-trans--passive' : ''
      }${reduced ? ' review-trans--reduced' : ''}`}
      aria-hidden="true"
    >
      <div ref={scrimRef} className="review-trans__scrim" />
      <div ref={veilRef} className="review-trans__veil" />
      <div ref={haloRef} className="review-trans__halo" />
      {showDeck && (
        <div ref={deckRef} className="review-trans__deck">
          <div ref={backCardRef} className="review-trans__card review-trans__card--back" />
          <div ref={frontCardRef} className="review-trans__card review-trans__card--front">
            <span className="review-trans__sparkle">
              <Icon name="sparkles" size={20} />
            </span>
          </div>
        </div>
      )}
    </div>
  )
}
