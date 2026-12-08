/**
 * 浮窗面板的定位（@floating-ui/dom 或右缘停靠）、顶栏拖拽移动、四边/四角缩放（含宽度记忆）
 * 与拖出主窗口边界撕离成独立伴读窗。
 *
 * 供 `DictPanel`、`AiPanel` 共用：
 * - `pinned = true`（窗内右侧固定分栏）时交回外部 dock 排版，但仍允许按住顶栏拖出主窗口边界撕离；
 * - `disabled = true`（已在独立伴读窗中渲染）时完全静默。
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent, RefObject } from 'react'
import {
  autoUpdate,
  computePosition,
  flip,
  offset,
  shift,
  size,
  type VirtualElement
} from '@floating-ui/dom'
import { clamp } from '@core/utils'

const DEFAULT_MIN_WIDTH = 280
const MIN_HEIGHT = 200
const STAGE_PADDING = 12
const DRAG_OUT_MARGIN = 10
const DRAG_BACK_INSET = 24

export type FloatingResizeDir = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw'
export const FLOATING_RESIZE_DIRS: readonly FloatingResizeDir[] = [
  'n',
  's',
  'e',
  'w',
  'ne',
  'nw',
  'se',
  'sw'
]

export interface DragOutAnchor {
  offsetX: number
  offsetY: number
  width: number
  height: number
}

interface StageBounds {
  left: number
  top: number
  right: number
  bottom: number
}

function getStageBounds(el: HTMLElement | null): StageBounds {
  const stage = el?.closest('.reader__stage')
  if (stage) {
    const r = stage.getBoundingClientRect()
    // 有停靠分栏时，浮窗的可用边界是正文页区域：不许压到右侧固定的那张卡片上
    const dock = stage.querySelector<HTMLElement>('.reader__dock')
    const right = dock ? dock.getBoundingClientRect().left : r.right
    return {
      left: r.left + STAGE_PADDING,
      top: r.top + STAGE_PADDING,
      right: right - STAGE_PADDING,
      bottom: r.bottom - STAGE_PADDING
    }
  }
  return {
    left: STAGE_PADDING,
    top: STAGE_PADDING,
    right: window.innerWidth - STAGE_PADDING,
    bottom: window.innerHeight - STAGE_PADDING
  }
}

function readStoredSize(
  key: string | undefined,
  minWidth: number
): { width: number; height?: number } | null {
  if (!key) return null
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return null
    const parsed = JSON.parse(raw) as { width?: unknown; height?: unknown }
    const width = Number(parsed?.width)
    if (!Number.isFinite(width) || width < minWidth) return null
    const height = Number(parsed?.height)
    return {
      width: Math.round(width),
      height: Number.isFinite(height) && height >= MIN_HEIGHT ? Math.round(height) : undefined
    }
  } catch {
    return null
  }
}

function writeStoredSize(key: string | undefined, width: number, height?: number): void {
  if (!key) return
  try {
    localStorage.setItem(
      key,
      JSON.stringify({
        width: Math.round(width),
        ...(typeof height === 'number' && Number.isFinite(height)
          ? { height: Math.round(height) }
          : {})
      })
    )
  } catch {
    // 隐私模式或配额满时忽略，不影响当次会话
  }
}

type DragSession =
  | {
      kind: 'move'
      pointerId: number
      startX: number
      startY: number
      offsetX: number
      offsetY: number
      startRect: DOMRect
      bounds: StageBounds
      fromPinned: boolean
      draggedOut: boolean
    }
  | {
      kind: 'resize'
      dir: FloatingResizeDir
      pointerId: number
      startX: number
      startY: number
      startRect: DOMRect
      bounds: StageBounds
    }

export interface UseFloatingPanelOptions {
  sceneRef: RefObject<HTMLDivElement | null>
  x?: number
  y?: number
  pinned: boolean
  /** 在独立伴读窗口中渲染时关闭窗内浮窗定位与缩放 */
  disabled?: boolean
  /** anchor：贴着划词坐标弹（查词用）；right-edge：默认靠舞台右上角（AI/机翻用） */
  placement?: 'anchor' | 'right-edge'
  minWidth?: number
  defaultWidth?: number
  /** 记住用户调宽后的偏好 */
  storageKey?: string
  /** 允许按住顶栏拖出主窗口边界撕成独立伴读窗 */
  canDragOut?: boolean
  onDragOutStart?: (anchor: DragOutAnchor) => void
  onDragOutMove?: () => void
  onDragOutEnd?: (commit: boolean) => void
}

export function useFloatingPanel({
  sceneRef,
  x = 0,
  y = 0,
  pinned,
  disabled = false,
  placement = 'anchor',
  minWidth = DEFAULT_MIN_WIDTH,
  defaultWidth = 440,
  storageKey,
  canDragOut = false,
  onDragOutStart,
  onDragOutMove,
  onDragOutEnd
}: UseFloatingPanelOptions) {
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)
  const [customSize, setCustomSize] = useState<{ width: number; height?: number } | null>(() =>
    readStoredSize(storageKey, minWidth)
  )
  const customSizeRef = useRef(customSize)
  customSizeRef.current = customSize
  const [autoMaxHeight, setAutoMaxHeight] = useState<number | null>(null)
  const manualPosRef = useRef(false)
  const dragRef = useRef<DragSession | null>(null)
  const dragOutRafRef = useRef<number | null>(null)
  const [dragging, setDragging] = useState(false)
  const [resizing, setResizing] = useState(false)
  const [draggingOut, setDraggingOut] = useState(false)

  const pinnedRef = useRef(pinned)
  pinnedRef.current = pinned
  const disabledRef = useRef(disabled)
  disabledRef.current = disabled
  const canDragOutRef = useRef(canDragOut)
  canDragOutRef.current = canDragOut
  const callbacksRef = useRef({ onDragOutStart, onDragOutMove, onDragOutEnd })
  callbacksRef.current = { onDragOutStart, onDragOutMove, onDragOutEnd }

  useEffect(() => {
    return () => {
      if (dragOutRafRef.current !== null) {
        cancelAnimationFrame(dragOutRafRef.current)
        dragOutRafRef.current = null
      }
    }
  }, [])

  useEffect(() => {
    if (!pinned && !disabled) return
    manualPosRef.current = false
    dragRef.current = null
    setDragging(false)
    setResizing(false)
    setDraggingOut(false)
    setAutoMaxHeight(null)
    setPos(null)
  }, [pinned, disabled])

  useLayoutEffect(() => {
    if (pinned || disabled) return
    const scene = sceneRef.current
    if (!scene) return
    manualPosRef.current = false

    if (placement === 'right-edge') {
      const updateRightEdge = (): void => {
        if (manualPosRef.current || dragRef.current) return
        const bounds = getStageBounds(scene)
        const availW = Math.max(minWidth, Math.floor(bounds.right - bounds.left))
        const availH = Math.max(MIN_HEIGHT, Math.floor(bounds.bottom - bounds.top))
        const stored = customSizeRef.current
        const w = Math.round(clamp(stored?.width ?? defaultWidth, minWidth, availW))
        const h = Math.round(clamp(stored?.height ?? availH, MIN_HEIGHT, availH))
        setCustomSize((prev) => {
          if (prev && prev.width === w && prev.height === h) return prev
          return { width: w, height: h }
        })
        setAutoMaxHeight(null)
        setPos({
          left: Math.round(Math.max(bounds.left, bounds.right - w)),
          top: Math.round(bounds.top)
        })
      }
      updateRightEdge()
      const stage = scene.closest('.reader__stage')
      if (!stage || typeof ResizeObserver === 'undefined') return
      const ro = new ResizeObserver(updateRightEdge)
      ro.observe(stage)
      return () => ro.disconnect()
    }

    const reference: VirtualElement = {
      getBoundingClientRect: () => ({
        x,
        y,
        width: 0,
        height: 0,
        top: y,
        left: x,
        right: x,
        bottom: y
      })
    }
    const stage = scene.closest('.reader__stage')
    const boundary =
      (stage?.querySelector<HTMLElement>('.reader__dock')
        ? (stage.querySelector<HTMLElement>('.reader__host') ?? stage)
        : stage) ?? undefined
    const update = (): void => {
      if (manualPosRef.current || dragRef.current) return
      void computePosition(reference, scene, {
        placement: 'bottom-start',
        strategy: 'fixed',
        middleware: [
          offset(10),
          flip({ padding: STAGE_PADDING, boundary }),
          shift({ padding: STAGE_PADDING, boundary }),
          size({
            padding: STAGE_PADDING,
            boundary,
            apply({ availableWidth, availableHeight }) {
              if (manualPosRef.current || dragRef.current) return
              const sized = customSizeRef.current
              const maxW = Math.max(minWidth, Math.round(availableWidth))
              const maxH = Math.max(MIN_HEIGHT, Math.round(availableHeight))
              if (sized) {
                const nextW = clamp(sized.width, minWidth, maxW)
                const nextH =
                  typeof sized.height === 'number'
                    ? clamp(sized.height, MIN_HEIGHT, maxH)
                    : undefined
                if (nextW !== sized.width || nextH !== sized.height) {
                  setCustomSize({ width: nextW, height: nextH })
                }
                setAutoMaxHeight(typeof nextH === 'number' ? null : Math.max(180, maxH))
              } else {
                setAutoMaxHeight(Math.max(180, maxH))
              }
            }
          })
        ]
      }).then((next) => {
        if (manualPosRef.current || dragRef.current) return
        setPos({ left: next.x, top: next.y })
      })
    }
    return autoUpdate(reference, scene, update)
  }, [sceneRef, x, y, pinned, disabled, placement, minWidth, defaultWidth])

  useEffect(() => {
    const onResize = (): void => {
      const scene = sceneRef.current
      if (!scene || pinnedRef.current || disabledRef.current) return
      if (!manualPosRef.current && !customSizeRef.current) return
      const bounds = getStageBounds(scene)
      const availW = Math.max(minWidth, Math.floor(bounds.right - bounds.left))
      const availH = Math.max(MIN_HEIGHT, Math.floor(bounds.bottom - bounds.top))
      const rect = scene.getBoundingClientRect()
      let w = rect.width
      let h = rect.height
      if (customSizeRef.current) {
        w = clamp(customSizeRef.current.width, minWidth, availW)
        const nextH =
          typeof customSizeRef.current.height === 'number'
            ? clamp(customSizeRef.current.height, MIN_HEIGHT, availH)
            : undefined
        if (typeof nextH === 'number') h = nextH
        setCustomSize({ width: Math.round(w), height: nextH ? Math.round(nextH) : undefined })
      }
      setPos((prev) => {
        if (!prev) return prev
        const nextTop = Math.round(
          clamp(prev.top, bounds.top, Math.max(bounds.top, bounds.bottom - h))
        )
        if (typeof customSizeRef.current?.height !== 'number') {
          setAutoMaxHeight(Math.max(180, Math.floor(bounds.bottom - nextTop)))
        }
        return {
          left: Math.round(clamp(prev.left, bounds.left, Math.max(bounds.left, bounds.right - w))),
          top: nextTop
        }
      })
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [sceneRef, minWidth])

  const clampAutoHeightForManualMove = useCallback(() => {
    if (typeof customSizeRef.current?.height !== 'number' && manualPosRef.current && sceneRef.current) {
      const bounds = getStageBounds(sceneRef.current)
      const rect = sceneRef.current.getBoundingClientRect()
      setAutoMaxHeight(Math.max(180, Math.floor(bounds.bottom - rect.top)))
    }
  }, [sceneRef])

  const onHeaderPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      if (disabledRef.current) return
      // 停靠态只在允许拖出主窗口时响应顶栏拖拽
      if (pinnedRef.current && !canDragOutRef.current) return
      if (event.pointerType === 'mouse' && event.button !== 0) return
      const target = event.target as Element | null
      if (target?.closest('button, a, input, [role="button"]')) return
      const scene = sceneRef.current
      if (!scene) return
      event.preventDefault()
      event.stopPropagation()
      try {
        event.currentTarget.setPointerCapture(event.pointerId)
      } catch {
        // 个别测试环境未实现 Pointer Capture
      }
      const rect = scene.getBoundingClientRect()
      dragRef.current = {
        kind: 'move',
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        offsetX: event.clientX - rect.left,
        offsetY: event.clientY - rect.top,
        startRect: rect,
        bounds: getStageBounds(scene),
        fromPinned: pinnedRef.current,
        draggedOut: false
      }
      setDragging(true)
    },
    [sceneRef]
  )

  const onResizePointerDown = useCallback(
    (dir: FloatingResizeDir, event: ReactPointerEvent<HTMLDivElement>) => {
      if (pinnedRef.current || disabledRef.current) return
      if (event.pointerType === 'mouse' && event.button !== 0) return
      const scene = sceneRef.current
      if (!scene) return
      event.preventDefault()
      event.stopPropagation()
      try {
        event.currentTarget.setPointerCapture(event.pointerId)
      } catch {
        // 个别测试环境未实现 Pointer Capture
      }
      dragRef.current = {
        kind: 'resize',
        dir,
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        startRect: scene.getBoundingClientRect(),
        bounds: getStageBounds(scene)
      }
      setResizing(true)
    },
    [sceneRef]
  )

  const scheduleDragOutStep = useCallback(() => {
    if (dragOutRafRef.current !== null) return
    dragOutRafRef.current = requestAnimationFrame(() => {
      dragOutRafRef.current = null
      callbacksRef.current.onDragOutMove?.()
    })
  }, [])

  const onDragPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      const session = dragRef.current
      if (!session || event.pointerId !== session.pointerId) return
      const dx = event.clientX - session.startX
      const dy = event.clientY - session.startY
      const { startRect, bounds } = session

      if (session.kind === 'move') {
        if (canDragOutRef.current) {
          const outside =
            event.clientX < -DRAG_OUT_MARGIN ||
            event.clientX > window.innerWidth + DRAG_OUT_MARGIN ||
            event.clientY < -DRAG_OUT_MARGIN ||
            event.clientY > window.innerHeight + DRAG_OUT_MARGIN

          const backInside =
            event.clientX >= DRAG_BACK_INSET &&
            event.clientX <= window.innerWidth - DRAG_BACK_INSET &&
            event.clientY >= DRAG_BACK_INSET &&
            event.clientY <= window.innerHeight - DRAG_BACK_INSET

          if (!session.draggedOut && outside) {
            session.draggedOut = true
            setDraggingOut(true)
            callbacksRef.current.onDragOutStart?.({
              offsetX: session.offsetX,
              offsetY: session.offsetY,
              width: Math.round(startRect.width),
              height: Math.round(startRect.height)
            })
            return
          }

          if (session.draggedOut) {
            if (backInside) {
              session.draggedOut = false
              setDraggingOut(false)
              callbacksRef.current.onDragOutEnd?.(false)
            } else {
              scheduleDragOutStep()
              return
            }
          }
        }

        if (session.fromPinned) return

        const maxLeft = Math.max(bounds.left, bounds.right - startRect.width)
        const maxTop = Math.max(bounds.top, bounds.bottom - startRect.height)
        manualPosRef.current = true
        setPos({
          left: Math.round(clamp(startRect.left + dx, bounds.left, maxLeft)),
          top: Math.round(clamp(startRect.top + dy, bounds.top, maxTop))
        })
        return
      }

      const { dir } = session
      let nextLeft = startRect.left
      let nextTop = startRect.top
      let nextWidth = startRect.width
      let nextHeight = startRect.height

      if (dir.includes('e')) {
        const maxW = Math.max(minWidth, bounds.right - startRect.left)
        nextWidth = clamp(startRect.width + dx, minWidth, maxW)
      } else if (dir.includes('w')) {
        const maxW = Math.max(minWidth, startRect.right - bounds.left)
        nextWidth = clamp(startRect.width - dx, minWidth, maxW)
        nextLeft = startRect.right - nextWidth
      }

      if (dir.includes('s')) {
        const maxH = Math.max(MIN_HEIGHT, bounds.bottom - startRect.top)
        nextHeight = clamp(startRect.height + dy, MIN_HEIGHT, maxH)
      } else if (dir.includes('n')) {
        const maxH = Math.max(MIN_HEIGHT, startRect.bottom - bounds.top)
        nextHeight = clamp(startRect.height - dy, MIN_HEIGHT, maxH)
        nextTop = startRect.bottom - nextHeight
      }

      manualPosRef.current = true
      setPos({ left: Math.round(nextLeft), top: Math.round(nextTop) })
      setCustomSize({ width: Math.round(nextWidth), height: Math.round(nextHeight) })
      setAutoMaxHeight(null)
    },
    [minWidth, scheduleDragOutStep]
  )

  const onDragPointerUp = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      const session = dragRef.current
      if (!session || event.pointerId !== session.pointerId) return
      dragRef.current = null
      if (dragOutRafRef.current !== null) {
        cancelAnimationFrame(dragOutRafRef.current)
        dragOutRafRef.current = null
      }
      setDragging(false)
      setResizing(false)
      setDraggingOut(false)
      try {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
          event.currentTarget.releasePointerCapture(event.pointerId)
        }
      } catch {
        // ignore
      }

      if (session.kind === 'resize' && customSizeRef.current) {
        writeStoredSize(storageKey, customSizeRef.current.width, customSizeRef.current.height)
      } else if (session.kind === 'move' && session.draggedOut) {
        callbacksRef.current.onDragOutEnd?.(true)
      }
    },
    [storageKey]
  )

  return {
    pos,
    customSize,
    autoMaxHeight,
    dragging: !disabled && dragging,
    draggingOut,
    interacting: !disabled && (dragging || resizing),
    clampAutoHeightForManualMove,
    onHeaderPointerDown,
    onResizePointerDown,
    onDragPointerMove,
    onDragPointerUp
  }
}
