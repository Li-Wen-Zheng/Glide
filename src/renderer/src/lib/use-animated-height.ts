import { useEffect, useLayoutEffect, useRef } from 'react'
import type { DependencyList, RefObject } from 'react'
import { prefersReducedMotion } from './reduced-motion'

export interface UseAnimatedHeightOptions {
  /** Class added to the element while a height animation is active (default: 'is-resizing') */
  resizingClass?: string
  /** Minimum pixel change required to trigger an animation (default: 1) */
  threshold?: number
  /** Duration bounds and per-pixel scaling (ms) */
  minDuration?: number
  maxDuration?: number
  baseDuration?: number
  durationPerPx?: number
  /** CSS timing function for height interpolation */
  easing?: string
  /** Disable animation (e.g. during manual pointer resize) */
  disabled?: boolean
}

/**
 * Smoothly animates an element's layout height across React commits using WAAPI.
 *
 * - Skips animation on the element's initial mount (including conditional mounts).
 * - Preserves continuity when interrupted mid-flight by reading the live offsetHeight.
 * - Keeps baseline height synced with external resizes via ResizeObserver when idle.
 * - Degrades cleanly to instant updates under prefers-reduced-motion.
 */
export function useAnimatedHeight(
  ref: RefObject<HTMLElement | null>,
  deps: DependencyList,
  options?: UseAnimatedHeightOptions
): void {
  const resizingClass = options?.resizingClass ?? 'is-resizing'
  const threshold = options?.threshold ?? 1
  const minDuration = options?.minDuration ?? 220
  const maxDuration = options?.maxDuration ?? 340
  const baseDuration = options?.baseDuration ?? 200
  const durationPerPx = options?.durationPerPx ?? 0.55
  const easing = options?.easing ?? 'cubic-bezier(0.22, 1, 0.36, 1)'
  const disabled = Boolean(options?.disabled)

  const observedElRef = useRef<HTMLElement | null>(null)
  const observerRef = useRef<ResizeObserver | null>(null)
  const prevHeightRef = useRef<number | null>(null)
  const animRef = useRef<Animation | null>(null)
  const justMountedRef = useRef(false)

  const cancelActiveAnim = (el: HTMLElement | null): void => {
    if (animRef.current) {
      animRef.current.cancel()
      animRef.current = null
    }
    if (el) el.classList.remove(resizingClass)
  }

  useEffect(() => {
    return () => {
      observerRef.current?.disconnect()
      observerRef.current = null
      cancelActiveAnim(observedElRef.current)
      observedElRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Track conditional mounts/unmounts on every commit so newly mounted elements
  // record their initial baseline height even if `deps` did not change.
  useLayoutEffect(() => {
    const el = ref.current
    if (el === observedElRef.current) {
      justMountedRef.current = false
      return
    }

    observerRef.current?.disconnect()
    observerRef.current = null
    cancelActiveAnim(observedElRef.current)
    observedElRef.current = el
    justMountedRef.current = true

    if (!el) {
      prevHeightRef.current = null
      return
    }

    prevHeightRef.current = el.offsetHeight
    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(() => {
        if (!animRef.current && observedElRef.current === el) {
          prevHeightRef.current = el.offsetHeight
        }
      })
      observer.observe(el)
      observerRef.current = observer
    }
  })

  useLayoutEffect(() => {
    const el = ref.current
    if (!el || justMountedRef.current) {
      justMountedRef.current = false
      return
    }

    if (disabled || prefersReducedMotion() || typeof el.animate !== 'function') {
      cancelActiveAnim(el)
      prevHeightRef.current = el.offsetHeight
      return
    }

    let fromHeight: number | null = null
    if (animRef.current) {
      fromHeight = el.offsetHeight
      cancelActiveAnim(el)
    } else {
      fromHeight = prevHeightRef.current
    }

    const toHeight = el.offsetHeight
    prevHeightRef.current = toHeight

    if (fromHeight === null || Math.abs(toHeight - fromHeight) < threshold) {
      return
    }

    el.classList.add(resizingClass)
    const delta = Math.abs(toHeight - fromHeight)
    const duration = Math.min(
      maxDuration,
      Math.max(minDuration, Math.round(baseDuration + delta * durationPerPx))
    )

    const anim = el.animate(
      [{ height: `${fromHeight}px` }, { height: `${toHeight}px` }],
      { duration, easing }
    )
    animRef.current = anim

    const cleanup = (): void => {
      if (animRef.current !== anim) return
      animRef.current = null
      el.classList.remove(resizingClass)
      prevHeightRef.current = el.offsetHeight
    }
    anim.onfinish = cleanup
    anim.oncancel = cleanup
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps)
}
