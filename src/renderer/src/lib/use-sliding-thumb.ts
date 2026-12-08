import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState
} from 'react'
import { prefersReducedMotion } from './reduced-motion'

export type SlidingThumbOrientation = 'horizontal' | 'vertical' | 'auto'

export interface UseSlidingThumbOptions<T extends string> {
  value: T
  order: readonly T[]
  onChange: (next: T) => void
  /** Extra key (e.g. dynamic counts) to re-measure thumb when item labels change */
  layoutKey?: string | number
  /** Reset key (e.g. parent tab id) to suppress cross-context flight animation */
  resetKey?: string | number
  /** Axis orientation: horizontal (default), vertical, or auto via CSS flex-direction */
  orientation?: SlidingThumbOrientation
  /** Enable pointer press-and-drag scrubbing across segments (default true) */
  scrub?: boolean
  /** Handle Arrow/Home/End keyboard navigation on the track (default true) */
  handleKeyboard?: boolean
}

export interface SlidingThumbRefs {
  thumbRef: React.RefObject<HTMLSpanElement | null>
  bodyRef: React.RefObject<HTMLSpanElement | null>
  sheenRef: React.RefObject<HTMLSpanElement | null>
  accentRef: React.RefObject<HTMLSpanElement | null>
  ready: boolean
  scrubbing: boolean
  axis: 'x' | 'y'
}

/**
 * 通用分段滑块动效 Hook：
 * - 支持横向（horizontal）、纵向（vertical）以及随响应式布局自动切换（auto）；
 * - 动态测量当前选中项的 offsetLeft / offsetTop / offsetWidth / offsetHeight；
 * - 切换时同步驱动弹性拉伸（WAAPI）、方向性扫光与琥珀指示条脉冲；
 * - 支持按住拖拽滑动（scrub）与方向键切换；
 * - 首帧无飞入闪动，prefers-reduced-motion 下退化为静态切换。
 */
export function useSlidingThumb<T extends string>({
  value,
  order,
  onChange,
  layoutKey,
  resetKey,
  orientation = 'horizontal',
  scrub = true,
  handleKeyboard = true
}: UseSlidingThumbOptions<T>) {
  const trackNodeRef = useRef<HTMLElement | null>(null)
  const [trackNode, setTrackNode] = useState<HTMLElement | null>(null)
  const thumbRef = useRef<HTMLSpanElement | null>(null)
  const bodyRef = useRef<HTMLSpanElement | null>(null)
  const sheenRef = useRef<HTMLSpanElement | null>(null)
  const accentRef = useRef<HTMLSpanElement | null>(null)
  const itemRefs = useRef<Map<T, HTMLButtonElement>>(new Map())

  const [ready, setReady] = useState(false)
  const [scrubbing, setScrubbing] = useState(false)
  const [axis, setAxis] = useState<'x' | 'y'>(orientation === 'vertical' ? 'y' : 'x')

  const valueRef = useRef(value)
  valueRef.current = value
  const orderRef = useRef(order)
  orderRef.current = order
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange
  const orientationRef = useRef(orientation)
  orientationRef.current = orientation

  const prevValueRef = useRef<T | null>(null)
  const prevResetKeyRef = useRef<string | number | undefined>(resetKey)
  const scrubbingRef = useRef(false)
  const suppressClickRef = useRef(false)
  const activeAnimsRef = useRef<Animation[]>([])

  const trackRef = useCallback((node: HTMLElement | null) => {
    trackNodeRef.current = node
    setTrackNode(node)
    if (!node) {
      setReady(false)
    }
  }, [])

  const resolveAxis = useCallback((track: HTMLElement | null): 'x' | 'y' => {
    const mode = orientationRef.current
    if (mode === 'vertical') return 'y'
    if (mode === 'horizontal') return 'x'
    if (!track) return 'x'
    const flexDir = window.getComputedStyle(track).flexDirection
    return flexDir === 'column' || flexDir === 'column-reverse' ? 'y' : 'x'
  }, [])

  const cancelAnimations = useCallback(() => {
    for (const anim of activeAnimsRef.current) {
      try {
        anim.cancel()
      } catch {
        // 忽略已结束或未挂载元素的动画异常
      }
    }
    activeAnimsRef.current = []
  }, [])

  const measureToValue = useCallback(
    (target: T): { btn: HTMLButtonElement; axis: 'x' | 'y' } | null => {
      const thumb = thumbRef.current
      const btn = itemRefs.current.get(target)
      const track = trackNodeRef.current
      const nextAxis = resolveAxis(track)
      setAxis((prev) => (prev === nextAxis ? prev : nextAxis))
      if (!thumb || !btn) {
        if (thumb) thumb.style.opacity = '0'
        return null
      }
      const x = btn.offsetLeft
      const y = btn.offsetTop
      const w = btn.offsetWidth
      const h = btn.offsetHeight
      if (w <= 0 || h <= 0) return null
      thumb.style.transform = `translate3d(${x}px, ${y}px, 0)`
      thumb.style.width = `${w}px`
      thumb.style.height = `${h}px`
      thumb.style.opacity = '1'
      return { btn, axis: nextAxis }
    },
    [resolveAxis]
  )

  const playFlightMotion = useCallback(
    (prevIndex: number, nextIndex: number, activeBtn: HTMLButtonElement, flightAxis: 'x' | 'y') => {
      if (prefersReducedMotion()) return
      const body = bodyRef.current
      if (!body || typeof body.animate !== 'function') return

      cancelAnimations()

      const delta = Math.abs(nextIndex - prevIndex)
      const dir = nextIndex > prevIndex ? 1 : -1
      const anims: Animation[] = []

      if (flightAxis === 'y') {
        const stretchY = 1 + Math.min(delta, 2.6) * 0.05
        const squashX = 1 - Math.min(delta, 2.2) * 0.026
        anims.push(
          body.animate(
            [
              { offset: 0, transform: 'scaleX(1) scaleY(1)' },
              { offset: 0.28, transform: `scaleX(${squashX.toFixed(3)}) scaleY(${stretchY.toFixed(3)})` },
              { offset: 0.68, transform: 'scaleX(1.018) scaleY(0.974)' },
              { offset: 1, transform: 'scaleX(1) scaleY(1)' }
            ],
            {
              duration: 380,
              easing: 'cubic-bezier(0.22, 1, 0.36, 1)'
            }
          )
        )

        const sheen = sheenRef.current
        if (sheen && typeof sheen.animate === 'function') {
          const fromY = dir > 0 ? '-125%' : '125%'
          const toY = dir > 0 ? '125%' : '-125%'
          anims.push(
            sheen.animate(
              [
                { offset: 0, opacity: 0, transform: `translateY(${fromY})` },
                { offset: 0.35, opacity: 0.92 },
                { offset: 1, opacity: 0, transform: `translateY(${toY})` }
              ],
              {
                duration: 460,
                easing: 'cubic-bezier(0.16, 1, 0.3, 1)'
              }
            )
          )
        }

        const accent = accentRef.current
        if (accent && typeof accent.animate === 'function') {
          anims.push(
            accent.animate(
              [
                { offset: 0, transform: 'scaleY(0.74)', opacity: 0.6 },
                { offset: 0.34, transform: 'scaleY(1.42)', opacity: 1 },
                { offset: 0.72, transform: 'scaleY(0.93)', opacity: 0.94 },
                { offset: 1, transform: 'scaleY(1)', opacity: 0.9 }
              ],
              {
                duration: 400,
                easing: 'cubic-bezier(0.22, 1, 0.36, 1)'
              }
            )
          )
        }

        const labelEl = activeBtn.firstElementChild as HTMLElement | null
        if (labelEl && typeof labelEl.animate === 'function') {
          anims.push(
            labelEl.animate(
              [
                { offset: 0, transform: `translateY(${-dir * 2.5}px) scale(0.975)` },
                { offset: 0.54, transform: `translateY(${dir * 0.7}px) scale(1.018)` },
                { offset: 1, transform: 'translateY(0) scale(1)' }
              ],
              {
                duration: 300,
                easing: 'cubic-bezier(0.22, 1, 0.36, 1)'
              }
            )
          )
        }
      } else {
        const stretchX = 1 + Math.min(delta, 2.6) * 0.055
        const squashY = 1 - Math.min(delta, 2.2) * 0.032
        const skewDeg = dir * Math.min(delta, 2) * -2.2

        anims.push(
          body.animate(
            [
              { offset: 0, transform: 'scaleX(1) scaleY(1) skewX(0deg)' },
              {
                offset: 0.28,
                transform: `scaleX(${stretchX.toFixed(3)}) scaleY(${squashY.toFixed(3)}) skewX(${skewDeg.toFixed(2)}deg)`
              },
              {
                offset: 0.68,
                transform: `scaleX(0.974) scaleY(1.022) skewX(${(-skewDeg * 0.35).toFixed(2)}deg)`
              },
              { offset: 1, transform: 'scaleX(1) scaleY(1) skewX(0deg)' }
            ],
            {
              duration: 380,
              easing: 'cubic-bezier(0.22, 1, 0.36, 1)'
            }
          )
        )

        const sheen = sheenRef.current
        if (sheen && typeof sheen.animate === 'function') {
          const fromX = dir > 0 ? '-125%' : '125%'
          const toX = dir > 0 ? '125%' : '-125%'
          anims.push(
            sheen.animate(
              [
                { offset: 0, opacity: 0, transform: `translateX(${fromX})` },
                { offset: 0.35, opacity: 0.95 },
                { offset: 1, opacity: 0, transform: `translateX(${toX})` }
              ],
              {
                duration: 460,
                easing: 'cubic-bezier(0.16, 1, 0.3, 1)'
              }
            )
          )
        }

        const accent = accentRef.current
        if (accent && typeof accent.animate === 'function') {
          anims.push(
            accent.animate(
              [
                { offset: 0, transform: 'scaleX(0.75)', opacity: 0.6 },
                { offset: 0.34, transform: 'scaleX(1.4)', opacity: 1 },
                { offset: 0.72, transform: 'scaleX(0.94)', opacity: 0.92 },
                { offset: 1, transform: 'scaleX(1)', opacity: 0.85 }
              ],
              {
                duration: 400,
                easing: 'cubic-bezier(0.22, 1, 0.36, 1)'
              }
            )
          )
        }

        const labelEl = activeBtn.firstElementChild as HTMLElement | null
        if (labelEl && typeof labelEl.animate === 'function') {
          anims.push(
            labelEl.animate(
              [
                { offset: 0, transform: `translateX(${-dir * 2.5}px) scale(0.95)` },
                { offset: 0.52, transform: `translateX(${dir * 0.8}px) scale(1.035)` },
                { offset: 1, transform: 'translateX(0) scale(1)' }
              ],
              {
                duration: 300,
                easing: 'cubic-bezier(0.22, 1, 0.36, 1)'
              }
            )
          )
        }
      }

      activeAnimsRef.current = anims
    },
    [cancelAnimations]
  )

  const playSettleMotion = useCallback(() => {
    if (prefersReducedMotion()) return
    const body = bodyRef.current
    if (!body || typeof body.animate !== 'function') return
    cancelAnimations()
    activeAnimsRef.current = [
      body.animate(
        [
          { offset: 0, transform: 'scaleX(0.96) scaleY(0.94)' },
          { offset: 0.55, transform: 'scaleX(1.02) scaleY(1.015)' },
          { offset: 1, transform: 'scaleX(1) scaleY(1)' }
        ],
        {
          duration: 240,
          easing: 'cubic-bezier(0.22, 1, 0.36, 1)'
        }
      )
    ]
  }, [cancelAnimations])

  useLayoutEffect(() => {
    if (!trackNode) return undefined

    if (prevResetKeyRef.current !== resetKey) {
      prevResetKeyRef.current = resetKey
      prevValueRef.current = null
      cancelAnimations()
      if (ready) setReady(false)
    }

    const measured = measureToValue(value)
    if (!measured) {
      if (ready) setReady(false)
      return undefined
    }

    const prevValue = prevValueRef.current
    prevValueRef.current = value

    if (prevValue !== null && prevValue !== value && !scrubbingRef.current) {
      const prevIndex = order.indexOf(prevValue)
      const nextIndex = order.indexOf(value)
      if (prevIndex !== -1 && nextIndex !== -1) {
        playFlightMotion(prevIndex, nextIndex, measured.btn, measured.axis)
      }
    }

    if (!ready) {
      let raf2 = 0
      const raf1 = window.requestAnimationFrame(() => {
        raf2 = window.requestAnimationFrame(() => setReady(true))
      })
      return () => {
        window.cancelAnimationFrame(raf1)
        if (raf2) window.cancelAnimationFrame(raf2)
      }
    }
    return undefined
  }, [trackNode, value, order, layoutKey, resetKey, ready, cancelAnimations, measureToValue, playFlightMotion])

  // 监听轨道与各按钮尺寸变化（如字号/字体加载完成、窗口缩放、响应式换行、角标变化）
  useEffect(() => {
    if (!trackNode || typeof ResizeObserver === 'undefined') return

    const observer = new ResizeObserver(() => {
      if (!scrubbingRef.current) {
        measureToValue(valueRef.current)
      }
    })
    observer.observe(trackNode)
    for (const btn of itemRefs.current.values()) {
      observer.observe(btn)
    }

    let cancelled = false
    void document.fonts?.ready?.then(() => {
      if (!cancelled && !scrubbingRef.current) {
        measureToValue(valueRef.current)
      }
    })

    return () => {
      cancelled = true
      observer.disconnect()
    }
  }, [trackNode, order, layoutKey, resetKey, measureToValue])

  useEffect(() => () => cancelAnimations(), [cancelAnimations])

  const setItemRef = useCallback(
    (id: T) => (el: HTMLButtonElement | null) => {
      if (el) {
        itemRefs.current.set(id, el)
      } else {
        itemRefs.current.delete(id)
      }
    },
    []
  )

  const onTrackPointerDown = useCallback(
    (event: React.PointerEvent<HTMLElement>) => {
      if (!scrub) return
      if (event.pointerType === 'mouse' && event.button !== 0) return
      const track = trackNodeRef.current
      if (!track) return

      const activeAxis = resolveAxis(track)
      // 轨道自身存在滚动条时不截获拖拽，以免与原生滚动手势冲突
      if (activeAxis === 'y' && track.scrollHeight > track.clientHeight + 2) return
      if (activeAxis === 'x' && track.scrollWidth > track.clientWidth + 2) return

      const startPos = activeAxis === 'y' ? event.clientY : event.clientX
      const pointerId = event.pointerId
      let grabbed = false

      const updateScrubPosition = (clientPos: number): void => {
        const currentOrder = orderRef.current
        if (currentOrder.length === 0) return
        const rect = track.getBoundingClientRect()
        const buttons = currentOrder
          .map((id) => ({ id, el: itemRefs.current.get(id) }))
          .filter((entry): entry is { id: T; el: HTMLButtonElement } => Boolean(entry.el))
        if (buttons.length === 0) return

        if (activeAxis === 'y') {
          if (rect.height <= 0 || track.clientHeight <= 0) return
          const localY = ((clientPos - rect.top) / rect.height) * track.clientHeight + track.scrollTop

          let matched = buttons[buttons.length - 1]
          for (const entry of buttons) {
            const top = entry.el.offsetTop
            const bottom = top + entry.el.offsetHeight
            if (localY <= bottom) {
              matched = entry
              break
            }
          }
          if (localY < buttons[0].el.offsetTop) {
            matched = buttons[0]
          }

          if (matched.id !== valueRef.current) {
            onChangeRef.current(matched.id)
          }

          const thumb = thumbRef.current
          if (thumb) {
            const first = buttons[0].el
            const last = buttons[buttons.length - 1].el
            const w = matched.el.offsetWidth
            const h = matched.el.offsetHeight
            const minY = first.offsetTop
            const maxY = Math.max(minY, last.offsetTop + last.offsetHeight - h)
            const clampedY = Math.max(minY, Math.min(maxY, localY - h / 2))
            const magneticY = clampedY * 0.48 + matched.el.offsetTop * 0.52
            thumb.style.transform = `translate3d(${matched.el.offsetLeft}px, ${magneticY}px, 0)`
            thumb.style.width = `${w}px`
            thumb.style.height = `${h}px`
          }
          return
        }

        if (rect.width <= 0 || track.clientWidth <= 0) return
        const localX = ((clientPos - rect.left) / rect.width) * track.clientWidth + track.scrollLeft

        let matched = buttons[buttons.length - 1]
        for (const entry of buttons) {
          const left = entry.el.offsetLeft
          const right = left + entry.el.offsetWidth
          if (localX <= right) {
            matched = entry
            break
          }
        }
        if (localX < buttons[0].el.offsetLeft) {
          matched = buttons[0]
        }

        if (matched.id !== valueRef.current) {
          onChangeRef.current(matched.id)
        }

        const thumb = thumbRef.current
        if (thumb) {
          const first = buttons[0].el
          const last = buttons[buttons.length - 1].el
          const w = matched.el.offsetWidth
          const h = matched.el.offsetHeight
          const minX = first.offsetLeft
          const maxX = Math.max(minX, last.offsetLeft + last.offsetWidth - w)
          const clampedX = Math.max(minX, Math.min(maxX, localX - w / 2))
          const magneticX = clampedX * 0.48 + matched.el.offsetLeft * 0.52
          thumb.style.transform = `translate3d(${magneticX}px, ${matched.el.offsetTop}px, 0)`
          thumb.style.width = `${w}px`
          thumb.style.height = `${h}px`
        }
      }

      const onPointerMove = (moveEvent: PointerEvent): void => {
        if (moveEvent.pointerId !== pointerId) return
        const clientPos = activeAxis === 'y' ? moveEvent.clientY : moveEvent.clientX
        if (!grabbed) {
          if (Math.abs(clientPos - startPos) < 5) return
          grabbed = true
          scrubbingRef.current = true
          suppressClickRef.current = true
          setScrubbing(true)
          cancelAnimations()
        }
        updateScrubPosition(clientPos)
      }

      const finishScrub = (endEvent: PointerEvent): void => {
        if (endEvent.pointerId !== pointerId) return
        window.removeEventListener('pointermove', onPointerMove)
        window.removeEventListener('pointerup', finishScrub)
        window.removeEventListener('pointercancel', finishScrub)

        if (!grabbed) return
        scrubbingRef.current = false
        setScrubbing(false)
        measureToValue(valueRef.current)
        playSettleMotion()
        window.setTimeout(() => {
          suppressClickRef.current = false
        }, 0)
      }

      window.addEventListener('pointermove', onPointerMove)
      window.addEventListener('pointerup', finishScrub)
      window.addEventListener('pointercancel', finishScrub)
    },
    [scrub, resolveAxis, cancelAnimations, measureToValue, playSettleMotion]
  )

  const onTrackKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLElement>) => {
      if (!handleKeyboard) return
      const currentOrder = orderRef.current
      if (currentOrder.length === 0) return
      const index = currentOrder.indexOf(valueRef.current)
      if (index === -1) return

      const activeAxis = resolveAxis(trackNodeRef.current)
      const forwardKey = activeAxis === 'y' ? 'ArrowDown' : 'ArrowRight'
      const backwardKey = activeAxis === 'y' ? 'ArrowUp' : 'ArrowLeft'

      let nextIndex: number | null = null
      if (event.key === forwardKey) {
        nextIndex = (index + 1) % currentOrder.length
      } else if (event.key === backwardKey) {
        nextIndex = (index - 1 + currentOrder.length) % currentOrder.length
      } else if (event.key === 'Home') {
        nextIndex = 0
      } else if (event.key === 'End') {
        nextIndex = currentOrder.length - 1
      }

      if (nextIndex === null) return
      event.preventDefault()
      const nextId = currentOrder[nextIndex]
      onChangeRef.current(nextId)
      itemRefs.current.get(nextId)?.focus()
    },
    [handleKeyboard, resolveAxis]
  )

  const shouldSuppressClick = useCallback((): boolean => suppressClickRef.current, [])

  const thumbProps: SlidingThumbRefs = {
    thumbRef,
    bodyRef,
    sheenRef,
    accentRef,
    ready,
    scrubbing,
    axis
  }

  return {
    trackRef,
    thumbProps,
    scrubbing,
    axis,
    setItemRef,
    shouldSuppressClick,
    trackProps: {
      onPointerDown: onTrackPointerDown,
      ...(handleKeyboard ? { onKeyDown: onTrackKeyDown } : {})
    }
  }
}
