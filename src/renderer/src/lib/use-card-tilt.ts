import { useCallback, useEffect, useRef } from 'react'
import type { PointerEvent, RefObject } from 'react'
import { clamp } from '@core/utils'
import { prefersReducedMotion } from './reduced-motion'
export { prefersReducedMotion }

/** 悬浮 3D 交互参数：悬停微微浮起放大，光标所在一侧向下凹去 */
export const CARD_TILT_MAX_X = 4.2
export const CARD_TILT_MAX_Y = 4.2
export const CARD_HOVER_SCALE = 1.018
export const CARD_HOVER_LIFT_Y = -3

interface TiltState {
  rx: number
  ry: number
  scale: number
  ty: number
  lift: number
  sx: number
  sy: number
  mx: number
  my: number
}

const REST_STATE: TiltState = {
  rx: 0,
  ry: 0,
  scale: 1,
  ty: 0,
  lift: 0,
  sx: 0,
  sy: 6,
  mx: 50,
  my: 50
}

interface UseCardTiltOptions<S extends HTMLElement, C extends HTMLElement> {
  sceneRef: RefObject<S | null>
  cardRef: RefObject<C | null>
  /** 禁用跟手倾斜（例如退场动画、拖拽移动或缩放窗口期间） */
  disabled?: boolean
}

/**
 * 复习卡片与查词浮窗共用的 3D 悬浮倾斜动效。
 *
 * 指针进入时轻微上浮放大、光标所在一侧下凹并带出局部纸面微光；
 * 用指数插值 rAF 追随目标姿态，回到静止态后清理所有内联样式。
 */
export function useCardTilt<S extends HTMLElement, C extends HTMLElement>({
  sceneRef,
  cardRef,
  disabled = false
}: UseCardTiltOptions<S, C>): {
  resetTilt: () => void
  pointerHandlers: {
    onPointerEnter: (event: PointerEvent<HTMLElement>) => void
    onPointerMove: (event: PointerEvent<HTMLElement>) => void
    onPointerLeave: () => void
  }
} {
  const disabledRef = useRef(disabled)
  disabledRef.current = disabled

  const tiltRef = useRef<{
    hovered: boolean
    raf: number
    lastTs: number
    cur: TiltState
    target: TiltState
  }>({
    hovered: false,
    raf: 0,
    lastTs: 0,
    cur: { ...REST_STATE },
    target: { ...REST_STATE }
  })

  const applyTiltStyles = useCallback(
    (resetToRest: boolean) => {
      const el = cardRef.current
      if (!el) return
      if (resetToRest) {
        el.style.transform = ''
        el.style.willChange = ''
        el.style.removeProperty('--card-lift')
        el.style.removeProperty('--card-sx')
        el.style.removeProperty('--card-sy')
        el.style.removeProperty('--card-mx')
        el.style.removeProperty('--card-my')
        return
      }
      const { rx, ry, scale, ty, lift, sx, sy, mx, my } = tiltRef.current.cur
      el.style.willChange = 'transform'
      el.style.transform = `perspective(1100px) translate3d(0, ${ty.toFixed(2)}px, 0) scale(${scale.toFixed(4)}) rotateX(${rx.toFixed(2)}deg) rotateY(${ry.toFixed(2)}deg)`
      el.style.setProperty('--card-lift', lift.toFixed(3))
      el.style.setProperty('--card-sx', `${sx.toFixed(2)}px`)
      el.style.setProperty('--card-sy', `${sy.toFixed(2)}px`)
      el.style.setProperty('--card-mx', `${mx.toFixed(1)}%`)
      el.style.setProperty('--card-my', `${my.toFixed(1)}%`)
    },
    [cardRef]
  )

  const scheduleTiltLoop = useCallback(() => {
    const tilt = tiltRef.current
    if (tilt.raf) return
    tilt.lastTs = performance.now()

    const step = (now: number): void => {
      const dt = Math.min(32, Math.max(4, now - tilt.lastTs))
      tilt.lastTs = now
      const alpha = 1 - Math.exp(-dt * 0.016)
      const { cur, target } = tilt

      cur.rx += (target.rx - cur.rx) * alpha
      cur.ry += (target.ry - cur.ry) * alpha
      cur.scale += (target.scale - cur.scale) * alpha
      cur.ty += (target.ty - cur.ty) * alpha
      cur.lift += (target.lift - cur.lift) * alpha
      cur.sx += (target.sx - cur.sx) * alpha
      cur.sy += (target.sy - cur.sy) * alpha
      cur.mx += (target.mx - cur.mx) * alpha
      cur.my += (target.my - cur.my) * alpha

      const settled =
        !tilt.hovered &&
        cur.lift < 0.004 &&
        Math.abs(cur.rx) < 0.02 &&
        Math.abs(cur.ry) < 0.02 &&
        Math.abs(cur.scale - 1) < 0.0003 &&
        Math.abs(cur.ty) < 0.03

      if (settled) {
        Object.assign(cur, REST_STATE)
        applyTiltStyles(true)
        tilt.raf = 0
        return
      }

      const closeToTarget =
        tilt.hovered &&
        Math.abs(target.rx - cur.rx) < 0.015 &&
        Math.abs(target.ry - cur.ry) < 0.015 &&
        Math.abs(target.scale - cur.scale) < 0.0002 &&
        Math.abs(target.lift - cur.lift) < 0.003

      if (closeToTarget) {
        Object.assign(cur, target)
        applyTiltStyles(false)
        tilt.raf = 0
        return
      }

      applyTiltStyles(false)
      tilt.raf = window.requestAnimationFrame(step)
    }

    tilt.raf = window.requestAnimationFrame(step)
  }, [applyTiltStyles])

  const canHoverTilt = useCallback((): boolean => {
    if (disabledRef.current || prefersReducedMotion()) return false
    try {
      return window.matchMedia('(hover: hover) and (pointer: fine)').matches
    } catch {
      return true
    }
  }, [])

  const updateTiltFromPointer = useCallback(
    (clientX: number, clientY: number, buttons: number) => {
      if (!canHoverTilt()) return
      // 拖选文字时不晃动卡面，选完松开后恢复跟手倾斜
      if (buttons === 1 && (window.getSelection()?.toString().length ?? 0) > 0) return
      const scene = sceneRef.current
      if (!scene) return
      const rect = scene.getBoundingClientRect()
      if (rect.width < 20 || rect.height < 20) return
      const nx = clamp(((clientX - rect.left) / rect.width) * 2 - 1, -1, 1)
      const ny = clamp(((clientY - rect.top) / rect.height) * 2 - 1, -1, 1)

      const tilt = tiltRef.current
      const mx = (nx + 1) * 50
      const my = (ny + 1) * 50
      if (!tilt.hovered && tilt.cur.lift < 0.04) {
        // 初次移入时立刻把高光焦点对准指针落点，不从卡片正中拖影过去
        tilt.cur.mx = mx
        tilt.cur.my = my
      }
      tilt.hovered = true
      tilt.target = {
        // 光标在上方 (ny<0) → 正 rotateX 让上缘往屏幕里压（向下凹）；光标在右侧 (nx>0) → 正 rotateY 让右缘往里压
        rx: -ny * CARD_TILT_MAX_X,
        ry: nx * CARD_TILT_MAX_Y,
        scale: CARD_HOVER_SCALE,
        ty: CARD_HOVER_LIFT_Y,
        lift: 1,
        sx: -nx * 8,
        sy: 14 - ny * 4,
        mx,
        my
      }
      scheduleTiltLoop()
    },
    [canHoverTilt, sceneRef, scheduleTiltLoop]
  )

  const resetTilt = useCallback(() => {
    const tilt = tiltRef.current
    tilt.hovered = false
    tilt.target = {
      ...REST_STATE,
      mx: tilt.cur.mx,
      my: tilt.cur.my
    }
    if (prefersReducedMotion()) {
      if (tilt.raf) {
        window.cancelAnimationFrame(tilt.raf)
        tilt.raf = 0
      }
      applyTiltStyles(true)
      return
    }
    scheduleTiltLoop()
  }, [applyTiltStyles, scheduleTiltLoop])

  useEffect(() => {
    if (disabled) resetTilt()
  }, [disabled, resetTilt])

  useEffect(() => {
    const tilt = tiltRef.current
    return () => {
      if (tilt.raf) {
        window.cancelAnimationFrame(tilt.raf)
        tilt.raf = 0
      }
    }
  }, [])

  const onPointerEnter = useCallback(
    (event: PointerEvent<HTMLElement>) => {
      if (event.pointerType === 'touch') return
      updateTiltFromPointer(event.clientX, event.clientY, event.buttons)
    },
    [updateTiltFromPointer]
  )

  const onPointerMove = useCallback(
    (event: PointerEvent<HTMLElement>) => {
      if (event.pointerType === 'touch') return
      updateTiltFromPointer(event.clientX, event.clientY, event.buttons)
    },
    [updateTiltFromPointer]
  )

  const onPointerLeave = useCallback(() => {
    resetTilt()
  }, [resetTilt])

  return {
    resetTilt,
    pointerHandlers: {
      onPointerEnter,
      onPointerMove,
      onPointerLeave
    }
  }
}
