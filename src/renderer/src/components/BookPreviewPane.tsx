/**
 * 复习「回书中原位」原书浏览磁贴视图（纯浏览模式，不写入阅读进度、不计阅读时长、不改书库排序）。
 *
 * 同时用于两种形态：
 * - 独立磁贴外窗（CompanionWindow `?window=companion`，磁吸主窗口右侧/左侧外缘或置顶悬浮）
 * - 主窗口内嵌侧栏（当主窗口左右两侧无足够外展空间时，如最大化状态或浏览器预览）
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import { DEFAULT_READER_STYLE } from '@core/types'
import type { ReaderFlow, ReaderStyle, ReaderTheme, ReviewJumpTarget } from '@core/types'
import { resolveDocumentLang } from '@core/epub/style'
import { createFoliateView, guardRendererAgainstEarlyRender, textOf, tocLabel } from '../lib/foliate'
import type { FoliateViewElement, RelocateDetail } from '../lib/foliate'
import { searchQuoteInDocument } from '../lib/highlights'
import { applySpreadConfig, spreadConfigFor } from '../lib/page-spread'
import {
  OCCURRENCE_HIGHLIGHT,
  WHEEL_CHAIN_GAP_MS,
  WHEEL_IDLE_RESET_MS,
  WHEEL_TURN_LOCK_MS,
  WHEEL_TURN_PX,
  clearOccurrenceHighlight,
  createScrollBoundaryState,
  ensureOccurrenceHighlightStyle,
  fileFromBookBytes,
  rangeForCfi,
  readerCssFor,
  resetScrollBoundaryState,
  stepScrollBoundary
} from '../lib/reader-helpers'
import { ensureParentLatinFont } from '../lib/reader-fonts'
import { setNamedHighlight } from '../lib/selection'
import { Icon } from './Icon'
import '../styles/book-preview.css'

export interface BookPreviewPaneProps {
  target: ReviewJumpTarget
  theme: ReaderTheme
  /** 是否运行在独立磁贴外窗内 */
  detached?: boolean
  /** 内嵌态下是否支持一键弹出为独立磁贴窗（Electron 桌面版为 true） */
  detachable?: boolean
  onDetach?: () => void
  onClose: () => void
  /** 独立磁贴外窗注入的吸附/固定/收回控制按钮 */
  companionHeaderControls?: React.ReactNode
  onCompanionHeaderPointerDown?: (event: ReactPointerEvent<HTMLElement>) => void
  onCompanionHeaderPointerMove?: (event: ReactPointerEvent<HTMLElement>) => void
  onCompanionHeaderPointerUp?: (event: ReactPointerEvent<HTMLElement>) => void
}

function targetSignature(target: ReviewJumpTarget): string {
  return [
    target.bookId,
    target.cfi,
    target.kind,
    target.surface,
    target.context,
    target.hitStart ?? '',
    target.hitEnd ?? ''
  ].join('\u0000')
}

export default function BookPreviewPane({
  target,
  theme,
  detached = false,
  detachable = false,
  onDetach,
  onClose,
  companionHeaderControls,
  onCompanionHeaderPointerDown,
  onCompanionHeaderPointerMove,
  onCompanionHeaderPointerUp
}: BookPreviewPaneProps): React.JSX.Element {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const viewRef = useRef<FoliateViewElement | null>(null)
  const loadedBookIdRef = useRef<string | null>(null)
  const bookStyleRef = useRef<ReaderStyle>(DEFAULT_READER_STYLE)
  const themeRef = useRef<ReaderTheme>(theme)
  themeRef.current = theme
  const targetRef = useRef<ReviewJumpTarget>(target)
  targetRef.current = target

  const [flow, setFlow] = useState<ReaderFlow>('scrolled')
  const flowRef = useRef<ReaderFlow>(flow)
  flowRef.current = flow

  const [bookTitle, setBookTitle] = useState<string>(target.bookTitle ?? '')
  const [chapter, setChapter] = useState<string>(target.chapterLabel ?? '')
  const [fraction, setFraction] = useState<number>(0)
  const [loading, setLoading] = useState<boolean>(true)
  const [error, setError] = useState<string | null>(null)
  const [locating, setLocating] = useState<boolean>(false)

  const sectionIndexRef = useRef<number>(0)
  const navLockRef = useRef<boolean>(false)
  const highlightActiveRef = useRef<boolean>(false)
  const wheelRef = useRef({ x: 0, y: 0, lockedUntil: 0, lastAt: 0 })
  const scrollEdgeRef = useRef(createScrollBoundaryState())
  const scrollNavBusyRef = useRef(false)
  const jumpSeqRef = useRef(0)

  const applyEffectiveStyles = useCallback(
    (view: FoliateViewElement | null, baseStyle: ReaderStyle, activeTheme: ReaderTheme, activeFlow: ReaderFlow) => {
      if (!view?.renderer) return
      const effective: ReaderStyle = {
        ...baseStyle,
        theme: activeTheme,
        flow: activeFlow,
        spread: 'single'
      }
      ensureParentLatinFont(effective.latinFont)
      try {
        view.renderer.setAttribute('flow', activeFlow)
        applySpreadConfig(view.renderer, spreadConfigFor(1, effective.fontSize))
        view.renderer.setStyles?.(readerCssFor(effective))
      } catch {
        // 文档尚未就绪时忽略，load 后会再应用
      }
    },
    []
  )

  const clearPreviewHighlight = useCallback(() => {
    if (!highlightActiveRef.current) return
    highlightActiveRef.current = false
    clearOccurrenceHighlight(viewRef.current)
  }, [])

  const locateAndHighlight = useCallback(
    async (view: FoliateViewElement, jumpTarget: ReviewJumpTarget, navigateFirst: boolean): Promise<void> => {
      const seq = ++jumpSeqRef.current
      setLocating(true)
      navLockRef.current = true
      try {
        if (navigateFirst && jumpTarget.cfi) {
          try {
            await view.goTo(jumpTarget.cfi)
          } catch {
            // CFI 失效时保底留在当前章节尝试文本匹配
          }
          if (seq !== jumpSeqRef.current || viewRef.current !== view) return
        }

        const cfiLive = jumpTarget.cfi ? rangeForCfi(view, jumpTarget.cfi) : null
        const doc =
          cfiLive?.doc ??
          view.renderer?.document ??
          view.renderer?.getContents?.()[0]?.doc ??
          null
        if (!doc) return

        let targetRange: Range | null = null
        let targetCfi: string | null = jumpTarget.cfi
        const trimmedSurface = jumpTarget.surface.trim()
        const ctx = jumpTarget.context.trim()

        if (jumpTarget.kind === 'sentence' && ctx) {
          targetRange = searchQuoteInDocument(doc, ctx, '', '')
        } else if (trimmedSurface && ctx) {
          const hitStart =
            typeof jumpTarget.hitStart === 'number' && jumpTarget.hitStart >= 0
              ? jumpTarget.hitStart
              : ctx.toLowerCase().indexOf(trimmedSurface.toLowerCase())
          const prefix = hitStart >= 0 ? ctx.slice(0, hitStart) : ''
          const suffix = hitStart >= 0 ? ctx.slice(hitStart + trimmedSurface.length) : ctx
          targetRange =
            searchQuoteInDocument(doc, trimmedSurface, prefix, suffix) ??
            searchQuoteInDocument(doc, ctx, '', '')
        } else if (trimmedSurface) {
          targetRange = searchQuoteInDocument(doc, trimmedSurface, '', '')
        }
        if (!targetRange && jumpTarget.cfi) {
          targetRange = rangeForCfi(view, jumpTarget.cfi)?.range ?? null
        }

        if (!targetRange) return

        const hostEl = hostRef.current
        const hostRect = hostEl?.getBoundingClientRect()
        const rect = targetRange.getBoundingClientRect()
        const frame = targetRange.startContainer.ownerDocument?.defaultView?.frameElement as HTMLElement | null
        const frameRect = frame?.getBoundingClientRect()

        if (flowRef.current === 'scrolled') {
          try {
            const anchorEl =
              targetRange.startContainer.nodeType === Node.ELEMENT_NODE
                ? (targetRange.startContainer as HTMLElement)
                : targetRange.startContainer.parentElement
            anchorEl?.scrollIntoView?.({ block: 'center', behavior: 'instant' as ScrollBehavior })
          } catch {
            // 忽略不支持 instant 的环境
          }
        } else {
          const leftBound = hostRect ? hostRect.left : 0
          const rightBound = hostRect ? hostRect.right : window.innerWidth
          const absLeft = (frameRect?.left ?? 0) + rect.left
          const absRight = (frameRect?.left ?? 0) + rect.right
          const offScreen = rect.width === 0 || absLeft < leftBound || absRight > rightBound
          if (offScreen) {
            try {
              const nextCfi = view.getCFI(sectionIndexRef.current, targetRange) ?? targetCfi
              if (nextCfi) {
                targetCfi = nextCfi
                await view.goTo(nextCfi)
                if (seq !== jumpSeqRef.current || viewRef.current !== view) return
                const liveAfter = rangeForCfi(view, nextCfi)
                if (liveAfter) targetRange = liveAfter.range
              }
            } catch {
              // 定位微调失败时沿用已命中的范围
            }
          }
        }

        const activeDoc =
          targetRange.startContainer.ownerDocument ??
          view.renderer?.document ??
          view.renderer?.getContents?.()[0]?.doc ??
          doc
        clearPreviewHighlight()
        ensureOccurrenceHighlightStyle(activeDoc)
        setNamedHighlight(activeDoc.defaultView, OCCURRENCE_HIGHLIGHT, targetRange)
        highlightActiveRef.current = true
      } finally {
        if (seq === jumpSeqRef.current) setLocating(false)
        window.setTimeout(() => {
          navLockRef.current = false
        }, 420)
      }
    },
    [clearPreviewHighlight]
  )

  const stepPage = useCallback((dir: -1 | 1) => {
    const view = viewRef.current
    if (!view) return
    clearPreviewHighlight()
    if (flowRef.current === 'scrolled') {
      if (scrollNavBusyRef.current) return
      scrollNavBusyRef.current = true
      resetScrollBoundaryState(scrollEdgeRef.current)
      const fn = dir > 0 ? view.next() : view.prev()
      void Promise.resolve(fn)
        .catch(() => {})
        .finally(() => {
          window.setTimeout(() => {
            scrollNavBusyRef.current = false
          }, 260)
        })
      return
    }
    void Promise.resolve(dir > 0 ? view.next() : view.prev()).catch(() => {})
  }, [clearPreviewHighlight])

  const handleWheel = useCallback(
    (event: WheelEvent): boolean => {
      if (event.ctrlKey) return false
      const view = viewRef.current
      if (!view?.renderer) return false
      if (flowRef.current === 'scrolled') {
        if (Math.abs(event.deltaY) < Math.abs(event.deltaX) || event.deltaY === 0) return false
        if (scrollNavBusyRef.current) {
          event.preventDefault()
          return true
        }
        const renderer = view.renderer
        const action = stepScrollBoundary(scrollEdgeRef.current, event.deltaY, Date.now(), {
          atStart: renderer.atStart,
          atEnd: renderer.atEnd,
          start: renderer.start,
          end: renderer.end,
          viewSize: renderer.viewSize
        })
        if (action === 'passthrough') return false
        event.preventDefault()
        if (action === 'switch-next') stepPage(1)
        else if (action === 'switch-prev') stepPage(-1)
        return true
      }

      const state = wheelRef.current
      const now = Date.now()
      if (now < state.lockedUntil) {
        if (now - state.lastAt < WHEEL_CHAIN_GAP_MS) {
          state.lastAt = now
          event.preventDefault()
          return true
        }
        state.lockedUntil = 0
        state.x = 0
        state.y = 0
      }
      if (now - state.lastAt > WHEEL_IDLE_RESET_MS) {
        state.x = 0
        state.y = 0
      }
      state.lastAt = now
      state.x += event.deltaX
      state.y += event.deltaY
      const amount = Math.abs(state.x) > Math.abs(state.y) ? state.x : state.y
      if (Math.abs(amount) < WHEEL_TURN_PX) return false
      event.preventDefault()
      state.x = 0
      state.y = 0
      state.lockedUntil = now + WHEEL_TURN_LOCK_MS
      stepPage(amount > 0 ? 1 : -1)
      return true
    },
    [stepPage]
  )

  const handleWheelRef = useRef(handleWheel)
  handleWheelRef.current = handleWheel
  const stepPageRef = useRef(stepPage)
  stepPageRef.current = stepPage

  // 仅当 bookId 变更时重新加载书本字节；同书内切换复习卡片则直接跳转不重读文件
  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    let cancelled = false

    const destroyCurrentView = (): void => {
      const old = viewRef.current
      viewRef.current = null
      loadedBookIdRef.current = null
      highlightActiveRef.current = false
      resetScrollBoundaryState(scrollEdgeRef.current)
      if (old) {
        try {
          old.close()
        } catch {
          // ignore
        }
        try {
          old.remove()
        } catch {
          // ignore
        }
      }
    }

    const loadBook = async (): Promise<void> => {
      destroyCurrentView()
      setLoading(true)
      setError(null)
      setBookTitle(targetRef.current.bookTitle ?? '')
      setChapter(targetRef.current.chapterLabel ?? '')
      setFraction(0)

      try {
        // 只读获取样式与图书字节：绝不调 progress.save / books.touch / readingTime / review.encounter
        const [savedStyle, bytes] = await Promise.all([
          window.api.settings.getReaderStyle(target.bookId).catch(() => DEFAULT_READER_STYLE),
          window.api.books.read(target.bookId)
        ])
        if (cancelled) return

        const effectiveBase: ReaderStyle = {
          ...savedStyle,
          spread: 'single'
        }
        bookStyleRef.current = effectiveBase

        const file = fileFromBookBytes(bytes, target.bookId)
        const view = createFoliateView()
        viewRef.current = view
        host.append(view)

        await view.open(file)
        if (cancelled) {
          destroyCurrentView()
          return
        }

        if (view.renderer) guardRendererAgainstEarlyRender(view)
        applyEffectiveStyles(view, effectiveBase, themeRef.current, flowRef.current)

        const metaTitle = textOf(view.book.metadata?.title)
        if (metaTitle) setBookTitle(metaTitle)

        view.addEventListener('relocate', (event: Event) => {
          const detail = (event as CustomEvent<RelocateDetail>).detail ?? {}
          const frac = typeof detail.fraction === 'number' ? detail.fraction : 0
          setFraction(frac)
          const label = detail.tocItem?.label ? tocLabel(detail.tocItem.label) : ''
          if (label) setChapter(label)
          sectionIndexRef.current = detail.section?.current ?? detail.index ?? 0
          if (!navLockRef.current && highlightActiveRef.current && flowRef.current === 'paginated') {
            clearPreviewHighlight()
          }
        })

        view.addEventListener('load', (event: Event) => {
          const { doc } = (event as CustomEvent<{ doc: Document; index: number }>).detail ?? {}
          if (!doc) return
          const lang = resolveDocumentLang({
            existingLang: doc.documentElement?.getAttribute('lang'),
            xmlLang: doc.documentElement?.getAttribute('xml:lang'),
            bookLanguage: view.book?.metadata?.language,
            sampleText: doc.body?.textContent ?? ''
          })
          if (lang) {
            doc.documentElement.setAttribute('lang', lang)
          }
          doc.addEventListener(
            'wheel',
            (wheelEvent) => {
              handleWheelRef.current(wheelEvent as WheelEvent)
            },
            { passive: false }
          )
          doc.addEventListener('keydown', (keyEvent) => {
            const ke = keyEvent as KeyboardEvent
            if (ke.defaultPrevented || ke.ctrlKey || ke.altKey || ke.metaKey) return
            if (ke.key === 'ArrowLeft' || ke.key === 'PageUp') {
              ke.preventDefault()
              stepPageRef.current(-1)
            } else if (ke.key === 'ArrowRight' || ke.key === 'PageDown') {
              ke.preventDefault()
              stepPageRef.current(1)
            } else if (ke.key === 'Escape') {
              ke.preventDefault()
              onClose()
            }
          })
        })

        const jumpNow = targetRef.current
        try {
          await view.init({ lastLocation: jumpNow.cfi || undefined, showTextStart: true })
        } catch {
          await view.init({ showTextStart: true })
        }
        if (cancelled) {
          destroyCurrentView()
          return
        }

        const fontDoc = view.renderer?.document
        if (view.renderer && fontDoc?.fonts) {
          await Promise.race([
            fontDoc.fonts.ready,
            new Promise<void>((resolve) => window.setTimeout(resolve, 700))
          ])
          if (cancelled) return
          try {
            view.renderer.render?.()
          } catch {
            // ignore
          }
        }

        loadedBookIdRef.current = target.bookId
        setLoading(false)
        await locateAndHighlight(view, targetRef.current, false)
      } catch (loadError) {
        if (!cancelled) {
          setLoading(false)
          setError(loadError instanceof Error ? loadError.message : String(loadError))
        }
      }
    }

    void loadBook()

    return () => {
      cancelled = true
      destroyCurrentView()
    }
    // 仅在 bookId 变化时重载图书；同书切换 target 由下方 effect 瞬时跳转
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target.bookId])

  // 同书内切换卡片原位：直接跳转并重新高亮，无需重载整本 EPUB
  const sig = targetSignature(target)
  const prevSigRef = useRef<string>(sig)
  useEffect(() => {
    if (prevSigRef.current === sig) return
    prevSigRef.current = sig
    if (target.bookTitle) setBookTitle(target.bookTitle)
    if (target.chapterLabel) setChapter(target.chapterLabel)
    const view = viewRef.current
    if (!view || loadedBookIdRef.current !== target.bookId) return
    void locateAndHighlight(view, target, true)
  }, [locateAndHighlight, sig, target])

  // 主题或滚动/分页模式变更时实时同步书页样式（不写库）
  useEffect(() => {
    applyEffectiveStyles(viewRef.current, bookStyleRef.current, theme, flow)
    resetScrollBoundaryState(scrollEdgeRef.current)
  }, [applyEffectiveStyles, flow, theme])

  // 宿主容器滚轮监听（覆盖页边留白区域）
  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    const onWheel = (event: WheelEvent): void => {
      handleWheelRef.current(event)
    }
    host.addEventListener('wheel', onWheel, { passive: false })
    return () => host.removeEventListener('wheel', onWheel)
  }, [])

  const recenterTarget = useCallback(() => {
    const view = viewRef.current
    if (!view) return
    void locateAndHighlight(view, targetRef.current, true)
  }, [locateAndHighlight])

  const toggleFlow = useCallback(() => {
    setFlow((prev) => (prev === 'scrolled' ? 'paginated' : 'scrolled'))
  }, [])

  const pct = Math.max(0, Math.min(100, Math.round(fraction * 100)))

  return (
    <section
      className={`book-preview${detached ? ' book-preview--detached' : ''}`}
      data-book-preview
      data-theme={theme}
      aria-label="原书语境浏览"
    >
      <header
        className={`book-preview__header${detached ? ' is-draggable' : ''}`}
        onPointerDown={detached ? onCompanionHeaderPointerDown : undefined}
        onPointerMove={detached ? onCompanionHeaderPointerMove : undefined}
        onPointerUp={detached ? onCompanionHeaderPointerUp : undefined}
        onPointerCancel={detached ? onCompanionHeaderPointerUp : undefined}
      >
        <div className="book-preview__title-wrap">
          <Icon name="book" size={14} />
          <span className="book-preview__title" title={bookTitle || '原书浏览'}>
            {bookTitle || '原书浏览'}
          </span>
          <span
            className="book-preview__badge"
            title="此窗口仅供对照浏览，翻页与停留不会改动书库的阅读进度或阅读时长统计"
          >
            仅浏览 · 不计进度
          </span>
        </div>

        <div className="book-preview__tools" onPointerDown={(e) => e.stopPropagation()}>
          <button
            type="button"
            className="book-preview__tool-btn book-preview__tool-btn--label"
            disabled={loading || locating || Boolean(error)}
            onClick={recenterTarget}
            title="重新回到当前复习卡的书中原位并高亮"
            data-book-preview-recenter
          >
            定位原位
          </button>

          {detached && companionHeaderControls}

          {!detached && detachable && onDetach && (
            <button
              type="button"
              className="book-preview__tool-btn"
              onClick={onDetach}
              title="弹出为独立磁贴窗口（支持贴合左右边缘、跨屏拖动与置顶）"
              aria-label="弹出为独立磁贴窗口"
              data-book-preview-detach
            >
              <Icon name="pop-out" size={13} />
            </button>
          )}

          <button
            type="button"
            className="book-preview__tool-btn"
            onClick={onClose}
            title="关闭原书浏览（Esc）"
            aria-label="关闭原书浏览"
            data-book-preview-close
          >
            <Icon name="close" size={13} />
          </button>
        </div>
      </header>

      <div className="book-preview__stage">
        <div className="book-preview__host" ref={hostRef} />

        {loading && (
          <div className="book-preview__overlay" role="status">
            <span className="spinner" />
            <span>正在定位书中原位…</span>
          </div>
        )}

        {error && !loading && (
          <div className="book-preview__overlay book-preview__overlay--error" role="alert">
            <Icon name="alert" size={18} />
            <p className="book-preview__error-title">无法打开原书</p>
            <p className="book-preview__error-copy">{error}</p>
            <button type="button" className="btn btn--small" onClick={onClose}>
              关闭
            </button>
          </div>
        )}
      </div>

      <footer className="book-preview__footer">
        <span className="book-preview__chapter" title={chapter || '原书正文'}>
          {chapter || '原书正文'}
        </span>
        <span className="book-preview__pct" title="当前浏览位置（不会写入书库进度）">
          {pct}%
        </span>
        <div className="book-preview__nav">
          <button
            type="button"
            className="book-preview__nav-btn book-preview__nav-btn--text"
            onClick={toggleFlow}
            disabled={loading || Boolean(error)}
            title={flow === 'scrolled' ? '切换为左右分页浏览' : '切换为上下连续滚动浏览'}
            data-book-preview-flow
          >
            {flow === 'scrolled' ? '滚动' : '分页'}
          </button>
          <button
            type="button"
            className="book-preview__nav-btn"
            onClick={() => stepPage(-1)}
            disabled={loading || Boolean(error)}
            title={flow === 'scrolled' ? '上一章' : '上一页'}
            aria-label={flow === 'scrolled' ? '上一章' : '上一页'}
          >
            <Icon name="chevron-left" size={13} />
          </button>
          <button
            type="button"
            className="book-preview__nav-btn"
            onClick={() => stepPage(1)}
            disabled={loading || Boolean(error)}
            title={flow === 'scrolled' ? '下一章' : '下一页'}
            aria-label={flow === 'scrolled' ? '下一章' : '下一页'}
          >
            <Icon name="chevron-right" size={13} />
          </button>
        </div>
      </footer>
    </section>
  )
}
