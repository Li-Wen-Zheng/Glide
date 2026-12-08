import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Book } from '@core/types'
import { clamp } from '@core/utils'
import { prefersReducedMotion } from './reduced-motion'

export interface ShelfDragGhost {
  book: Book
  coverSrc: string | null
  width: number
  height: number
  initialX: number
  initialY: number
  landing: boolean
}

interface UseShelfDragOptions {
  gridRef: React.RefObject<HTMLUListElement | null>
  books: Book[]
  disabled?: boolean
  onReorderCommit: (orderedVisibleIds: string[]) => void
}

interface UseShelfDragResult {
  orderedBooks: Book[]
  holdingId: string | null
  draggingId: string | null
  droppingId: string | null
  justDroppedId: string | null
  ghost: ShelfDragGhost | null
  ghostRef: React.RefObject<HTMLDivElement | null>
  isActive: boolean
  onCardPointerDown: (
    book: Book,
    coverSrc: string | null,
    event: React.PointerEvent<HTMLLIElement>
  ) => void
  onGridClickCapture: (event: React.MouseEvent<HTMLUListElement>) => void
}

const HOLD_VISUAL_DELAY_MS = 85
const LONG_PRESS_MS = 280
const MOVE_CANCEL_PX = 9
const SWAP_COOLDOWN_MS = 85
const LANDING_DURATION_MS = 230
const SETTLE_DURATION_MS = 440
const EDGE_SCROLL_ZONE_PX = 64

function escapeAttr(value: string): string {
  return typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
    ? CSS.escape(value)
    : value
}

/**
 * 书架长按拖拽排序（物理晃动悬浮 + 网格实时换位 + 边缘自动滚动 + 飞回落位）。
 *
 * 全程只用 Pointer Events，不碰 HTML5 `draggable`——不会和 Library 的文件拖入导入抢事件；
 * 高频位置与姿态通过 RAF 直接写悬浮替身的 `transform`，不触发 React 重渲染。
 */
export function useShelfDrag({
  gridRef,
  books,
  disabled = false,
  onReorderCommit
}: UseShelfDragOptions): UseShelfDragResult {
  const [holdingId, setHoldingId] = useState<string | null>(null)
  const [draggingId, setDraggingId] = useState<string | null>(null)
  const [droppingId, setDroppingId] = useState<string | null>(null)
  const [justDroppedId, setJustDroppedId] = useState<string | null>(null)
  const [liveOrderIds, setLiveOrderIds] = useState<string[] | null>(null)
  const [ghost, setGhost] = useState<ShelfDragGhost | null>(null)

  const ghostRef = useRef<HTMLDivElement | null>(null)
  const booksRef = useRef(books)
  booksRef.current = books
  const onReorderCommitRef = useRef(onReorderCommit)
  onReorderCommitRef.current = onReorderCommit

  const onCardPointerDownRef = useRef<
    (book: Book, coverSrc: string | null, event: React.PointerEvent<HTMLLIElement>) => void
  >(() => {})

  const liveOrderIdsRef = useRef<string[] | null>(null)
  const suppressClickRef = useRef(false)
  const suppressTimerRef = useRef<number | null>(null)
  const settleTimerRef = useRef<number | null>(null)
  const landingTimerRef = useRef<number | null>(null)
  const cleanupSessionRef = useRef<(() => void) | null>(null)

  const clearTimers = useCallback(() => {
    if (suppressTimerRef.current) {
      window.clearTimeout(suppressTimerRef.current)
      suppressTimerRef.current = null
    }
    if (settleTimerRef.current) {
      window.clearTimeout(settleTimerRef.current)
      settleTimerRef.current = null
    }
    if (landingTimerRef.current) {
      window.clearTimeout(landingTimerRef.current)
      landingTimerRef.current = null
    }
  }, [])

  useEffect(() => {
    return () => {
      cleanupSessionRef.current?.()
      clearTimers()
      document.body.classList.remove('is-shelf-dragging')
    }
  }, [clearTimers])

  // 当外层因禁用或书籍被删导致正在拖拽的书不存在时兜底清理
  useEffect(() => {
    if (!disabled) return
    cleanupSessionRef.current?.()
  }, [disabled])

  const orderedBooks = useMemo(() => {
    if (!liveOrderIds) return books
    const byId = new Map(books.map((book) => [book.id, book]))
    const ordered: Book[] = []
    for (const id of liveOrderIds) {
      const found = byId.get(id)
      if (found) {
        ordered.push(found)
        byId.delete(id)
      }
    }
    // 防御：拖拽期间若有新书插入（极罕见），追到末尾不丢
    for (const rest of byId.values()) ordered.push(rest)
    return ordered
  }, [books, liveOrderIds])

  const scheduleClickUnsuppress = useCallback(() => {
    if (suppressTimerRef.current) window.clearTimeout(suppressTimerRef.current)
    suppressTimerRef.current = window.setTimeout(() => {
      suppressClickRef.current = false
      suppressTimerRef.current = null
    }, 100)
  }, [])

  const onGridClickCapture = useCallback((event: React.MouseEvent<HTMLUListElement>) => {
    if (!suppressClickRef.current) return
    event.preventDefault()
    event.stopPropagation()
  }, [])

  const onCardPointerDown = useCallback(
    (book: Book, coverSrc: string | null, event: React.PointerEvent<HTMLLIElement>) => {
      if (disabled) return
      if (!event.isPrimary) return
      if (event.ctrlKey || event.metaKey || event.shiftKey) return
      if (event.pointerType === 'mouse' && event.button !== 0) return
      if (booksRef.current.length < 2) return
      if (draggingId || droppingId) return

      const target = event.target as HTMLElement | null
      if (target?.closest('[data-no-drag="true"]')) return

      const cardEl = event.currentTarget
      const frameEl = cardEl.querySelector<HTMLElement>('.book-card__frame')
      if (!frameEl) return

      // 清理残留会话
      cleanupSessionRef.current?.()

      const startX = event.clientX
      const startY = event.clientY
      let pointerX = startX
      let pointerY = startY
      let active = false
      let disposed = false
      let rafId = 0
      let holdVisualTimer = 0
      let activateTimer = 0
      let lastSwapAt = 0

      let initialOrderIds: string[] = []
      let grabOffsetX = 0
      let grabOffsetY = 0
      let x = 0
      let y = 0
      let lastTargetX = 0
      let lastTargetY = 0
      let smoothVx = 0
      let smoothVy = 0
      let scale = 1
      let scaleVel = 0
      let rotZ = 0
      let rotZVel = 0
      let rotX = 0
      let rotY = 0
      let startTime = 0
      let lastTime = 0
      let floatY = 0
      let swayZ = 0
      let swayY = 0
      const reduced = prefersReducedMotion()

      const updateTargetSlot = (): void => {
        const grid = gridRef.current
        const order = liveOrderIdsRef.current
        if (!grid || !order) return
        const now = performance.now()
        if (now - lastSwapAt < SWAP_COOLDOWN_MS) return

        const currentIndex = order.indexOf(book.id)
        if (currentIndex < 0) return

        const gridRect = grid.getBoundingClientRect()
        const px = pointerX - gridRect.left + grid.scrollLeft
        const py = pointerY - gridRect.top + grid.scrollTop

        const cards = grid.querySelectorAll<HTMLElement>('.book-card[data-book-id]')
        const slotMap = new Map<
          string,
          { left: number; top: number; w: number; h: number; cx: number; cy: number }
        >()

        for (const el of cards) {
          const id = el.dataset.bookId
          if (!id) continue
          const left =
            el.offsetParent === grid
              ? el.offsetLeft
              : el.getBoundingClientRect().left - gridRect.left + grid.scrollLeft
          const top =
            el.offsetParent === grid
              ? el.offsetTop
              : el.getBoundingClientRect().top - gridRect.top + grid.scrollTop
          const w = el.offsetWidth
          const h = el.offsetHeight
          slotMap.set(id, { left, top, w, h, cx: left + w / 2, cy: top + h / 2 })
        }

        const slots = order.map((id) => slotMap.get(id))
        if (slots.some((slot) => !slot)) return

        let bestIndex = -1
        for (let i = 0; i < slots.length; i += 1) {
          const s = slots[i]!
          if (
            px >= s.left - 10 &&
            px <= s.left + s.w + 10 &&
            py >= s.top - 12 &&
            py <= s.top + s.h + 12
          ) {
            bestIndex = i
            break
          }
        }

        if (bestIndex < 0) {
          let minScore = Number.POSITIVE_INFINITY
          for (let i = 0; i < slots.length; i += 1) {
            const s = slots[i]!
            const dx = px - s.cx
            const dy = (py - s.cy) * 1.45
            const score = dx * dx + dy * dy
            if (score < minScore) {
              minScore = score
              bestIndex = i
            }
          }
        }

        if (bestIndex < 0 || bestIndex === currentIndex) return

        const cur = slots[currentIndex]!
        const cand = slots[bestIndex]!
        const dCur = Math.hypot(px - cur.cx, (py - cur.cy) * 1.25)
        const dCand = Math.hypot(px - cand.cx, (py - cand.cy) * 1.25)
        if (dCand + 12 >= dCur) return

        const nextOrder = [...order]
        const [moved] = nextOrder.splice(currentIndex, 1)
        nextOrder.splice(bestIndex, 0, moved)
        liveOrderIdsRef.current = nextOrder
        setLiveOrderIds(nextOrder)
        lastSwapAt = now
      }

      const tick = (now: number): void => {
        if (disposed || !active) return
        const dt = Math.min(Math.max((now - lastTime) / 1000, 0.001), 0.05)
        lastTime = now

        // 靠近书架上下边缘时自动平滑滚动
        const grid = gridRef.current
        if (grid) {
          const rect = grid.getBoundingClientRect()
          if (pointerX >= rect.left - 48 && pointerX <= rect.right + 48) {
            let scrollDelta = 0
            if (pointerY < rect.top + EDGE_SCROLL_ZONE_PX && grid.scrollTop > 0) {
              const ratio = clamp((rect.top + EDGE_SCROLL_ZONE_PX - pointerY) / EDGE_SCROLL_ZONE_PX, 0, 1)
              scrollDelta = -ratio * ratio * 760 * dt
            } else if (
              pointerY > rect.bottom - EDGE_SCROLL_ZONE_PX &&
              grid.scrollTop + grid.clientHeight < grid.scrollHeight
            ) {
              const ratio = clamp(
                (pointerY - (rect.bottom - EDGE_SCROLL_ZONE_PX)) / EDGE_SCROLL_ZONE_PX,
                0,
                1
              )
              scrollDelta = ratio * ratio * 760 * dt
            }
            if (Math.abs(scrollDelta) > 0.2) {
              grid.scrollTop += scrollDelta
              updateTargetSlot()
            }
          }
        }

        const targetX = pointerX - grabOffsetX
        const targetY = pointerY - grabOffsetY
        const follow = 1 - Math.exp(-32 * dt)
        x += (targetX - x) * follow
        y += (targetY - y) * follow

        const rawVx = (targetX - lastTargetX) / Math.max(dt, 0.004)
        const rawVy = (targetY - lastTargetY) / Math.max(dt, 0.004)
        lastTargetX = targetX
        lastTargetY = targetY

        const velEma = 1 - Math.exp(-16 * dt)
        smoothVx += (clamp(rawVx, -2200, 2200) - smoothVx) * velEma
        smoothVy += (clamp(rawVy, -2200, 2200) - smoothVy) * velEma

        // 升空放大弹簧
        const targetScale = reduced ? 1.04 : 1.12
        const scaleForce = (targetScale - scale) * 290 - scaleVel * 21
        scaleVel += scaleForce * dt
        scale += scaleVel * dt

        if (reduced) {
          floatY = 0
          swayZ = 0
          swayY = 0
          rotX = 0
          rotY = 0
          rotZ = 0
        } else {
          // 速度驱动摆动弹簧：左右移动时轻倾斜，停下时有柔和余震回正
          const targetRotZ = clamp(smoothVx * 0.0058, -7.5, 7.5)
          const rotZForce = (targetRotZ - rotZ) * 190 - rotZVel * 12.5
          rotZVel += rotZForce * dt
          rotZ += rotZVel * dt

          const tiltEma = 1 - Math.exp(-15 * dt)
          const targetRotY = clamp(smoothVx * 0.0085, -8.5, 8.5)
          const targetRotX = clamp(-smoothVy * 0.007, -6.5, 6.5)
          rotY += (targetRotY - rotY) * tiltEma
          rotX += (targetRotX - rotX) * tiltEma

          // 悬空时轻微呼吸漂浮感
          const elapsed = (now - startTime) / 1000
          floatY = Math.sin(elapsed * 2.5) * 2.4
          swayZ = Math.sin(elapsed * 1.85) * 1.25
          swayY = Math.cos(elapsed * 1.45) * 1.9
        }

        const ghostEl = ghostRef.current
        if (ghostEl) {
          ghostEl.style.transform = reduced
            ? `translate3d(${x.toFixed(2)}px, ${y.toFixed(2)}px, 0) scale(${scale.toFixed(4)})`
            : `translate3d(${x.toFixed(2)}px, ${(y + floatY).toFixed(2)}px, 0) perspective(900px) rotateX(${rotX.toFixed(2)}deg) rotateY(${(rotY + swayY).toFixed(2)}deg) rotateZ(${(rotZ + swayZ).toFixed(2)}deg) scale(${scale.toFixed(4)})`
          const glareMx = clamp(50 + (rotY + swayY) * 4.5, 8, 92)
          ghostEl.style.setProperty('--drag-mx', `${glareMx.toFixed(1)}%`)
        }

        rafId = window.requestAnimationFrame(tick)
      }

      const removeListeners = (): void => {
        window.removeEventListener('pointermove', onPointerMove)
        window.removeEventListener('pointerup', onPointerUp)
        window.removeEventListener('pointercancel', onPointerCancel)
        window.removeEventListener('blur', onWindowBlur)
        window.removeEventListener('keydown', onKeyDown, true)
        window.removeEventListener('contextmenu', onContextMenu)
      }

      const clearCurrentCleanup = (): void => {
        if (
          cleanupSessionRef.current === disposePreDrag ||
          cleanupSessionRef.current === cancelActiveSession
        ) {
          cleanupSessionRef.current = null
        }
      }

      const disposePreDrag = (): void => {
        if (disposed) return
        disposed = true
        active = false
        window.clearTimeout(holdVisualTimer)
        window.clearTimeout(activateTimer)
        if (rafId) window.cancelAnimationFrame(rafId)
        removeListeners()
        setHoldingId((cur) => (cur === book.id ? null : cur))
        document.body.classList.remove('is-shelf-dragging')
        clearCurrentCleanup()
      }

      const finishDrag = (canceled: boolean): void => {
        if (disposed) return
        disposed = true
        const wasActive = active
        active = false
        window.clearTimeout(holdVisualTimer)
        window.clearTimeout(activateTimer)
        if (rafId) window.cancelAnimationFrame(rafId)
        removeListeners()
        document.body.classList.remove('is-shelf-dragging')
        clearCurrentCleanup()

        if (!wasActive) {
          setHoldingId((cur) => (cur === book.id ? null : cur))
          return
        }

        const currentOrder = liveOrderIdsRef.current ?? initialOrderIds
        const finalOrder = canceled ? initialOrderIds : currentOrder
        const changed =
          !canceled && finalOrder.some((id, index) => id !== initialOrderIds[index])

        if (canceled) {
          liveOrderIdsRef.current = initialOrderIds
          setLiveOrderIds(initialOrderIds)
        } else if (changed) {
          onReorderCommitRef.current(finalOrder)
        }

        setDraggingId(null)
        setDroppingId(book.id)
        setGhost((prev) => (prev ? { ...prev, landing: true } : null))
        scheduleClickUnsuppress()

        const currentTransform = reduced
          ? `translate3d(${x.toFixed(2)}px, ${y.toFixed(2)}px, 0) scale(${scale.toFixed(4)})`
          : `translate3d(${x.toFixed(2)}px, ${(y + floatY).toFixed(2)}px, 0) perspective(900px) rotateX(${rotX.toFixed(2)}deg) rotateY(${(rotY + swayY).toFixed(2)}deg) rotateZ(${(rotZ + swayZ).toFixed(2)}deg) scale(${scale.toFixed(4)})`

        window.requestAnimationFrame(() => {
          const grid = gridRef.current
          const ghostEl = ghostRef.current
          const cardSelector = `.book-card[data-book-id="${escapeAttr(book.id)}"]`
          const destCard = grid?.querySelector<HTMLElement>(cardSelector) ?? null
          const destFrame = destCard?.querySelector<HTMLElement>('.book-card__frame') ?? null

          let destX = x
          let destY = y
          if (grid && destCard && destFrame) {
            const gridRect = grid.getBoundingClientRect()
            const frameOffsetLeft =
              (destCard.offsetParent === grid
                ? destCard.offsetLeft
                : destCard.getBoundingClientRect().left - gridRect.left + grid.scrollLeft) +
              destFrame.offsetLeft
            const frameOffsetTop =
              (destCard.offsetParent === grid
                ? destCard.offsetTop
                : destCard.getBoundingClientRect().top - gridRect.top + grid.scrollTop) +
              destFrame.offsetTop
            destX = gridRect.left + frameOffsetLeft - grid.scrollLeft
            destY = gridRect.top + frameOffsetTop - grid.scrollTop
          }

          const endTransform = reduced
            ? `translate3d(${destX.toFixed(2)}px, ${destY.toFixed(2)}px, 0) scale(1)`
            : `translate3d(${destX.toFixed(2)}px, ${destY.toFixed(2)}px, 0) perspective(900px) rotateX(0deg) rotateY(0deg) rotateZ(0deg) scale(1)`

          const finishLanding = (): void => {
            if (landingTimerRef.current) {
              window.clearTimeout(landingTimerRef.current)
              landingTimerRef.current = null
            }
            liveOrderIdsRef.current = null
            setLiveOrderIds(null)
            setDroppingId(null)
            setGhost(null)
            if (changed && !reduced) {
              setJustDroppedId(book.id)
              if (settleTimerRef.current) window.clearTimeout(settleTimerRef.current)
              settleTimerRef.current = window.setTimeout(() => {
                setJustDroppedId((cur) => (cur === book.id ? null : cur))
                settleTimerRef.current = null
              }, SETTLE_DURATION_MS)
            }
          }

          if (ghostEl && typeof ghostEl.animate === 'function') {
            const anim = ghostEl.animate(
              [{ transform: currentTransform }, { transform: endTransform }],
              {
                duration: reduced ? 120 : LANDING_DURATION_MS,
                easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
                fill: 'forwards'
              }
            )
            anim.onfinish = finishLanding
            landingTimerRef.current = window.setTimeout(
              finishLanding,
              (reduced ? 120 : LANDING_DURATION_MS) + 60
            )
          } else {
            finishLanding()
          }
        })
      }

      const activateDrag = (): void => {
        if (disposed || active) return
        const rect = frameEl.getBoundingClientRect()
        if (rect.width < 8 || rect.height < 8) {
          disposePreDrag()
          return
        }

        active = true
        suppressClickRef.current = true
        setHoldingId(null)

        initialOrderIds = booksRef.current.map((item) => item.id)
        liveOrderIdsRef.current = [...initialOrderIds]
        setLiveOrderIds(liveOrderIdsRef.current)

        grabOffsetX = pointerX - rect.left
        grabOffsetY = pointerY - rect.top
        x = rect.left
        y = rect.top
        lastTargetX = x
        lastTargetY = y
        startTime = performance.now()
        lastTime = startTime

        const imgEl = frameEl.querySelector<HTMLImageElement>('img.book-cover')
        const resolvedCover = coverSrc ?? imgEl?.currentSrc ?? (imgEl?.src || null)

        document.body.classList.add('is-shelf-dragging')
        setDraggingId(book.id)
        setGhost({
          book,
          coverSrc: resolvedCover,
          width: rect.width,
          height: rect.height,
          initialX: rect.left,
          initialY: rect.top,
          landing: false
        })

        rafId = window.requestAnimationFrame(tick)
      }

      const onPointerMove = (moveEvent: PointerEvent): void => {
        if (disposed) return
        pointerX = moveEvent.clientX
        pointerY = moveEvent.clientY

        if (!active) {
          if (Math.hypot(pointerX - startX, pointerY - startY) > MOVE_CANCEL_PX) {
            disposePreDrag()
          }
          return
        }

        if (moveEvent.pointerType !== 'mouse' && moveEvent.cancelable) {
          moveEvent.preventDefault()
        }
        updateTargetSlot()
      }

      const onPointerUp = (): void => {
        if (!active) {
          disposePreDrag()
          return
        }
        finishDrag(false)
      }

      const onPointerCancel = (): void => {
        if (!active) {
          disposePreDrag()
          return
        }
        finishDrag(true)
      }

      const onWindowBlur = (): void => {
        if (!active) {
          disposePreDrag()
          return
        }
        finishDrag(true)
      }

      const onKeyDown = (keyEvent: KeyboardEvent): void => {
        if (!disposed && active && keyEvent.key === 'Escape') {
          keyEvent.preventDefault()
          keyEvent.stopPropagation()
          finishDrag(true)
        }
      }

      const onContextMenu = (ctxEvent: MouseEvent): void => {
        if (active) ctxEvent.preventDefault()
      }

      const cancelActiveSession = (): void => finishDrag(true)
      cleanupSessionRef.current = cancelActiveSession

      window.addEventListener('pointermove', onPointerMove, { passive: false })
      window.addEventListener('pointerup', onPointerUp)
      window.addEventListener('pointercancel', onPointerCancel)
      window.addEventListener('blur', onWindowBlur)
      window.addEventListener('keydown', onKeyDown, true)
      window.addEventListener('contextmenu', onContextMenu)

      holdVisualTimer = window.setTimeout(() => {
        if (!disposed && !active) setHoldingId(book.id)
      }, HOLD_VISUAL_DELAY_MS)

      activateTimer = window.setTimeout(activateDrag, LONG_PRESS_MS)
    },
    [disabled, draggingId, droppingId, gridRef, scheduleClickUnsuppress]
  )

  onCardPointerDownRef.current = onCardPointerDown
  // 引用固定：书卡已 memo 化，拖拽状态变化不该让整面书架重渲染
  const stableCardPointerDown = useCallback(
    (book: Book, coverSrc: string | null, event: React.PointerEvent<HTMLLIElement>) => {
      onCardPointerDownRef.current(book, coverSrc, event)
    },
    []
  )

  return {
    orderedBooks,
    holdingId,
    draggingId,
    droppingId,
    justDroppedId,
    ghost,
    ghostRef,
    isActive: Boolean(draggingId || droppingId),
    onCardPointerDown: stableCardPointerDown,
    onGridClickCapture
  }
}
