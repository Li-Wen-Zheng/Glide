import { useEffect, useLayoutEffect, useRef } from 'react'
import { prefersReducedMotion } from './reduced-motion'

interface GridPos {
  left: number
  top: number
}

const FLIP_DURATION_MS = 220
const FLIP_EASING = 'cubic-bezier(0.16, 1, 0.3, 1)'
const VIEWPORT_BUFFER_PX = 420

function currentTranslate(el: HTMLElement): { tx: number; ty: number } {
  const raw = window.getComputedStyle(el).transform
  if (!raw || raw === 'none') return { tx: 0, ty: 0 }
  try {
    const matrix = new DOMMatrixReadOnly(raw)
    return { tx: matrix.m41, ty: matrix.m42 }
  } catch {
    return { tx: 0, ty: 0 }
  }
}

/**
 * 书卡列表换位 / 增删补间（仅在 orderKey 变化时按网格内容坐标做 FLIP）。
 *
 * 相比通用 auto-animate：不给每张书卡挂 IntersectionObserver、ResizeObserver 与
 * 2 秒轮询定时器，滚动期间零观察器触发、零 getBoundingClientRect、零 JS 开销。
 */
export function useGridFlip(
  gridRef: React.RefObject<HTMLUListElement | null>,
  orderKey: string,
  scopeKey = ''
): void {
  const prevPositionsRef = useRef<Map<string, GridPos>>(new Map())
  const prevScopeRef = useRef(scopeKey)
  const activeAnimsRef = useRef<Map<string, Animation>>(new Map())
  const observedGridRef = useRef<HTMLUListElement | null>(null)
  const resizeObserverRef = useRef<ResizeObserver | null>(null)

  const measurePositions = (grid: HTMLUListElement): Map<string, GridPos> => {
    const next = new Map<string, GridPos>()
    const cards = grid.querySelectorAll<HTMLElement>('.book-card[data-book-id]')
    for (const el of cards) {
      const id = el.dataset.bookId
      if (!id) continue
      next.set(id, { left: el.offsetLeft, top: el.offsetTop })
    }
    return next
  }

  useEffect(() => {
    return () => {
      resizeObserverRef.current?.disconnect()
      resizeObserverRef.current = null
      observedGridRef.current = null
      for (const anim of activeAnimsRef.current.values()) {
        try {
          anim.cancel()
        } catch {
          // 忽略
        }
      }
      activeAnimsRef.current.clear()
    }
  }, [])

  useLayoutEffect(() => {
    const grid = gridRef.current
    if (!grid) {
      resizeObserverRef.current?.disconnect()
      resizeObserverRef.current = null
      observedGridRef.current = null
      prevPositionsRef.current = new Map()
      return
    }

    // 仅在容器挂载/替换时挂单个 ResizeObserver，窗口宽度变化重算基线、不播补间
    if (observedGridRef.current !== grid && typeof ResizeObserver !== 'undefined') {
      resizeObserverRef.current?.disconnect()
      let skipFirst = true
      const observer = new ResizeObserver(() => {
        if (skipFirst) {
          skipFirst = false
          return
        }
        for (const anim of activeAnimsRef.current.values()) {
          try {
            anim.cancel()
          } catch {
            // 忽略已结束动画
          }
        }
        activeAnimsRef.current.clear()
        prevPositionsRef.current = measurePositions(grid)
      })
      observer.observe(grid)
      resizeObserverRef.current = observer
      observedGridRef.current = grid
    }

    if (prevScopeRef.current !== scopeKey) {
      prevScopeRef.current = scopeKey
      for (const anim of activeAnimsRef.current.values()) {
        try {
          anim.cancel()
        } catch {
          // 忽略
        }
      }
      activeAnimsRef.current.clear()
      prevPositionsRef.current = measurePositions(grid)
      return
    }

    const prevMap = prevPositionsRef.current
    const reduced = prefersReducedMotion()
    if (prevMap.size === 0 || reduced || typeof Element.prototype.animate !== 'function') {
      prevPositionsRef.current = measurePositions(grid)
      return
    }

    const cards = grid.querySelectorAll<HTMLElement>('.book-card[data-book-id]')
    const nextMap = new Map<string, GridPos>()
    const scrollTop = grid.scrollTop
    const viewBottom = scrollTop + grid.clientHeight
    const pendingFlips: Array<{ id: string; el: HTMLElement; dx: number; dy: number }> = []

    for (const el of cards) {
      const id = el.dataset.bookId
      if (!id) continue
      const cur = { left: el.offsetLeft, top: el.offsetTop }
      nextMap.set(id, cur)

      const prev = prevMap.get(id)
      if (!prev) continue

      const running = activeAnimsRef.current.get(id)
      const { tx, ty } = running ? currentTranslate(el) : { tx: 0, ty: 0 }
      if (running) {
        try {
          running.cancel()
        } catch {
          // 忽略
        }
        activeAnimsRef.current.delete(id)
      }

      const dx = prev.left + tx - cur.left
      const dy = prev.top + ty - cur.top
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue

      const minTop = Math.min(prev.top, cur.top)
      const maxTop = Math.max(prev.top, cur.top) + el.offsetHeight
      const nearViewport =
        maxTop >= scrollTop - VIEWPORT_BUFFER_PX && minTop <= viewBottom + VIEWPORT_BUFFER_PX
      if (!nearViewport) continue

      pendingFlips.push({ id, el, dx, dy })
    }

    for (const item of pendingFlips) {
      const anim = item.el.animate(
        [
          { transform: `translate3d(${item.dx.toFixed(1)}px, ${item.dy.toFixed(1)}px, 0)` },
          { transform: 'translate3d(0, 0, 0)' }
        ],
        {
          duration: FLIP_DURATION_MS,
          easing: FLIP_EASING
        }
      )
      activeAnimsRef.current.set(item.id, anim)
      const clearIfSame = (): void => {
        if (activeAnimsRef.current.get(item.id) === anim) {
          activeAnimsRef.current.delete(item.id)
        }
      }
      anim.onfinish = clearIfSame
      anim.oncancel = clearIfSame
    }

    prevPositionsRef.current = nextMap
  }, [gridRef, orderKey, scopeKey])
}
