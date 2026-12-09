/**
 * 独立伴读窗口（Electron 子窗口 `?window=companion`）。
 *
 * 查词、AI 精读与普通免费机翻共用此窗口：
 * - 顶部保留统一纸墨顶栏，按住顶栏可自由拖动（支持靠近主窗口左右边缘磁吸、拖入主窗口内收回）；
 * - 顶栏提供快捷切换：吸附左边缘 / 吸附右边缘 / 固定到屏幕（始终置顶，仍可自由拖动）/ 收回主窗口；
 * - 四边与四角均支持拖拽调节窗口宽度与高度（吸附态下调宽仍紧贴主窗口边缘）。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import {
  DEFAULT_READER_STYLE,
  type CompanionDockSide,
  type CompanionOccurrencesSnapshot,
  type CompanionPayload,
  type CompanionResizeDir,
  type CompanionWindowState
} from '@core/types'
import { cleanAiTerm, resolveSourceSentenceForTerm } from '@core/ai/terms'
import { bindingFromEvent, sameBinding } from '@core/shortcuts'
import DictPanel from '../components/DictPanel'
import AiPanel, { type AiWordHit } from '../components/AiPanel'
import BookPreviewPane from '../components/BookPreviewPane'
import type { AiLookupAnchor, AiReviewTermRequest } from '../components/AiMarkdownView'
import { Icon } from '../components/Icon'
import { isInteractiveInputFocused } from '../lib/dom-utils'
import { useShortcuts } from '../lib/shortcuts-store'
import { useModalFocusTrap } from '../lib/use-focus-trap'
import type { BookOccurrences, DictOccurrence } from '../lib/dict-occurrences'
import '../styles/companion.css'

const RESIZE_DIRS: readonly CompanionResizeDir[] = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']

/** 把主阅读器传来的 occurrence 静态快照包装为 DictPanel 所需的只读接口 */
function toBookOccurrencesAdapter(
  snapshot: CompanionOccurrencesSnapshot | null | undefined
): BookOccurrences | null {
  if (!snapshot) return null
  return {
    ready: snapshot.ready,
    progress: snapshot.progress,
    count: () => snapshot.total,
    countAfter: () => snapshot.afterCount,
    list: () => snapshot.items,
    subscribe: () => () => {}
  }
}

export default function CompanionWindow(): React.JSX.Element {
  useModalFocusTrap()
  const [payload, setPayload] = useState<CompanionPayload | null>(null)
  const [winState, setWinState] = useState<CompanionWindowState>({
    open: false,
    dockSide: null,
    pinnedToScreen: false,
    bounds: null,
    reattachHint: false
  })
  const [interacting, setInteracting] = useState(false)
  /** 独立伴读窗展示 AI 精读时，在内部查词弹出的贴词小窗（不关闭也不替换底下的 AI 精读） */
  const [popupDict, setPopupDict] = useState<{
    word: string
    sentence: string
    x: number
    y: number
  } | null>(null)
  const popupDictRef = useRef(popupDict)
  popupDictRef.current = popupDict

  const dragPointerRef = useRef<number | null>(null)
  const resizePointerRef = useRef<number | null>(null)
  const moveRafRef = useRef<number | null>(null)
  const resizeRafRef = useRef<number | null>(null)
  const dictSpeechRef = useRef<{ speakWord: () => void } | null>(null)
  const popupDictSpeechRef = useRef<{ speakWord: () => void } | null>(null)
  const aiSpeechRef = useRef<{ speakWord: () => void; speakSentence: () => void } | null>(null)
  const shortcuts = useShortcuts()
  const shortcutsRef = useRef(shortcuts)
  shortcutsRef.current = shortcuts

  const triggerCompanionSpeech = useCallback((kind: 'word' | 'sentence'): boolean => {
    if (popupDictSpeechRef.current) {
      if (kind === 'word') {
        popupDictSpeechRef.current.speakWord()
        return true
      }
      return false
    }
    if (dictSpeechRef.current) {
      if (kind === 'word') {
        dictSpeechRef.current.speakWord()
        return true
      }
      return false
    }
    if (aiSpeechRef.current) {
      if (kind === 'word') aiSpeechRef.current.speakWord()
      else aiSpeechRef.current.speakSentence()
      return true
    }
    return false
  }, [])

  useEffect(() => {
    let active = true
    void window.api.companion.getSnapshot().then((snap) => {
      if (!active) return
      setPayload(snap.payload)
      setWinState(snap.state)
    })
    const offPayload = window.api.companion.onPayloadChange((next) => {
      setPayload(next)
    })
    const offState = window.api.companion.onStateChange((next) => {
      setWinState(next)
    })
    const offCommand = window.api.companion.onCommand((command) => {
      if (command.type === 'speak-word') {
        triggerCompanionSpeech('word')
      } else if (command.type === 'speak-sentence') {
        triggerCompanionSpeech('sentence')
      }
    })
    return () => {
      active = false
      offPayload()
      offState()
      offCommand()
    }
  }, [triggerCompanionSpeech])

  // 主题跟随主阅读器实时同步，确保纸墨底色与 token 完全一致
  const theme = payload?.theme ?? 'light'
  useEffect(() => {
    document.documentElement.dataset.theme = theme
  }, [theme])

  // 切到另一张 AI 卡片或切出 AI 模式时，自动收起上一张卡片的查词小窗
  const aiCardSignature =
    payload?.kind === 'ai'
      ? `${payload.bookId ?? ''}\u0000${payload.cfi ?? ''}\u0000${payload.mode}\u0000${payload.text}`
      : null
  useEffect(() => {
    setPopupDict(null)
  }, [aiCardSignature])

  // 伴读窗内查词小窗打开时，点击小窗外的 AI 精读区只关小窗，不关伴读窗
  useEffect(() => {
    if (!popupDict) return
    const onPointerDown = (event: Event): void => {
      const target = event.target
      if (target instanceof Element) {
        if (
          target.closest(
            '[data-dict-overlay="true"], .ai-selection-bar, .ai-local-menu, .modal-backdrop'
          )
        ) {
          return
        }
      }
      setPopupDict(null)
    }
    window.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('mousedown', onPointerDown, true)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('mousedown', onPointerDown, true)
    }
  }, [popupDict])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        // 先让小窗自身消费 Esc，不直接把整个 AI 伴读窗关掉
        if (popupDictRef.current) return
        event.preventDefault()
        window.api.companion.dispatchAction({ type: 'close' })
        return
      }
      const inputFocused = isInteractiveInputFocused(event.target as Element | null)
      if (!inputFocused) {
        const binding = bindingFromEvent(event)
        if (binding) {
          const speakWord = sameBinding(shortcutsRef.current.reviewSpeakWord, binding)
          const speakSentence =
            !speakWord && sameBinding(shortcutsRef.current.reviewSpeakSentence, binding)
          if (speakWord || speakSentence) {
            if (triggerCompanionSpeech(speakWord ? 'word' : 'sentence')) {
              event.preventDefault()
              return
            }
          }
        }
      }
      if (
        event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.shiftKey &&
        !inputFocused
      ) {
        if (event.key === 'ArrowLeft') {
          event.preventDefault()
          window.api.companion.dispatchAction({ type: 'history-nav', delta: -1 })
        } else if (event.key === 'ArrowRight') {
          event.preventDefault()
          window.api.companion.dispatchAction({ type: 'history-nav', delta: 1 })
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [triggerCompanionSpeech])

  useEffect(() => {
    return () => {
      if (moveRafRef.current !== null) cancelAnimationFrame(moveRafRef.current)
      if (resizeRafRef.current !== null) cancelAnimationFrame(resizeRafRef.current)
    }
  }, [])

  const onHeaderPointerDown = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return
    const target = event.target as Element | null
    if (target?.closest('button, a, input, [role="button"]')) return
    event.preventDefault()
    event.stopPropagation()
    try {
      event.currentTarget.setPointerCapture(event.pointerId)
    } catch {
      // ignore
    }
    dragPointerRef.current = event.pointerId
    setInteracting(true)
    void window.api.companion.startWindowDrag()
  }, [])

  const onHeaderPointerMove = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    if (dragPointerRef.current !== event.pointerId) return
    if (moveRafRef.current !== null) return
    moveRafRef.current = requestAnimationFrame(() => {
      moveRafRef.current = null
      window.api.companion.stepWindowDrag()
    })
  }, [])

  const onHeaderPointerUp = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    if (dragPointerRef.current !== event.pointerId) return
    dragPointerRef.current = null
    if (moveRafRef.current !== null) {
      cancelAnimationFrame(moveRafRef.current)
      moveRafRef.current = null
    }
    setInteracting(false)
    try {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId)
      }
    } catch {
      // ignore
    }
    void window.api.companion.endWindowDrag()
  }, [])

  const onResizePointerDown = useCallback(
    (dir: CompanionResizeDir, event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.pointerType === 'mouse' && event.button !== 0) return
      event.preventDefault()
      event.stopPropagation()
      try {
        event.currentTarget.setPointerCapture(event.pointerId)
      } catch {
        // ignore
      }
      resizePointerRef.current = event.pointerId
      setInteracting(true)
      void window.api.companion.startWindowResize(dir)
    },
    []
  )

  const onResizePointerMove = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (resizePointerRef.current !== event.pointerId) return
    if (resizeRafRef.current !== null) return
    resizeRafRef.current = requestAnimationFrame(() => {
      resizeRafRef.current = null
      window.api.companion.stepWindowResize()
    })
  }, [])

  const onResizePointerUp = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (resizePointerRef.current !== event.pointerId) return
    resizePointerRef.current = null
    if (resizeRafRef.current !== null) {
      cancelAnimationFrame(resizeRafRef.current)
      resizeRafRef.current = null
    }
    setInteracting(false)
    try {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId)
      }
    } catch {
      // ignore
    }
    void window.api.companion.endWindowResize()
  }, [])

  const toggleDockSide = useCallback(
    (side: Exclude<CompanionDockSide, null>) => {
      const next: CompanionDockSide = winState.dockSide === side ? null : side
      void window.api.companion.setDockSide(next)
    },
    [winState.dockSide]
  )

  const togglePinToScreen = useCallback(() => {
    void window.api.companion.setPinnedToScreen(!winState.pinnedToScreen)
  }, [winState.pinnedToScreen])

  const reattachToMain = useCallback(() => {
    window.api.companion.dispatchAction({ type: 'reattach' })
  }, [])

  const closePanel = useCallback(() => {
    window.api.companion.dispatchAction({ type: 'close' })
  }, [])

  const occurrencesAdapter = useMemo(
    () => (payload?.kind === 'dict' ? toBookOccurrencesAdapter(payload.occurrences) : null),
    [payload]
  )

  const handleJumpOccurrence = useCallback((occurrence: DictOccurrence) => {
    window.api.companion.dispatchAction({ type: 'jump-occurrence', occurrence })
  }, [])

  const handleAiLookupPopup = useCallback(
    (word: string, sentence: string, anchor?: AiLookupAnchor) => {
      const cleaned = cleanAiTerm(word)
      if (!cleaned) return
      setPopupDict({
        word: cleaned,
        sentence: sentence.trim() || cleaned,
        x: anchor?.x ?? Math.round(window.innerWidth / 2),
        y: anchor?.y ?? Math.round(window.innerHeight / 2)
      })
    },
    []
  )

  const handleAiWordMenu = useCallback(
    (hit: AiWordHit) => {
      handleAiLookupPopup(hit.word, hit.sentence, { x: hit.x, y: hit.y })
    },
    [handleAiLookupPopup]
  )

  const handleLookupTerm = useCallback((word: string, sentence: string) => {
    window.api.companion.dispatchAction({
      type: 'lookup-word',
      word,
      sentence
    })
  }, [])

  const handleAddTermToReview = useCallback((req: AiReviewTermRequest) => {
    window.api.companion.dispatchAction({
      type: 'add-term-to-review',
      ...req
    })
  }, [])

  const historyInfo =
    payload && (payload.kind === 'dict' || payload.kind === 'ai') ? payload.history : undefined
  const historyNav = useMemo(() => {
    if (!historyInfo) return undefined
    return {
      ...historyInfo,
      onBack: () => window.api.companion.dispatchAction({ type: 'history-nav', delta: -1 }),
      onForward: () => window.api.companion.dispatchAction({ type: 'history-nav', delta: 1 })
    }
  }, [historyInfo])

  const toolBtnClass =
    payload?.kind === 'dict'
      ? 'dict-panel__tool-btn'
      : payload?.kind === 'book-preview'
        ? 'book-preview__tool-btn'
        : 'ai-panel__tool-btn'

  const headerControls = (
    <div
      className="companion-controls"
      role="group"
      aria-label="窗口吸附与固定"
      onPointerDown={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        className={`${toolBtnClass}${winState.dockSide === 'left' ? ' is-active' : ''}`}
        onClick={() => toggleDockSide('left')}
        aria-pressed={winState.dockSide === 'left'}
        data-companion-snap="left"
        title={winState.dockSide === 'left' ? '取消吸附左边缘' : '吸附到主窗口左边缘'}
        aria-label="吸附到主窗口左边缘"
      >
        <Icon name="snap-left" size={13} />
      </button>
      <button
        type="button"
        className={`${toolBtnClass}${winState.dockSide === 'right' ? ' is-active' : ''}`}
        onClick={() => toggleDockSide('right')}
        aria-pressed={winState.dockSide === 'right'}
        data-companion-snap="right"
        title={winState.dockSide === 'right' ? '取消吸附右边缘' : '吸附到主窗口右边缘'}
        aria-label="吸附到主窗口右边缘"
      >
        <Icon name="snap-right" size={13} />
      </button>
      <button
        type="button"
        className={`${toolBtnClass}${winState.pinnedToScreen ? ' is-active' : ''}`}
        onClick={togglePinToScreen}
        aria-pressed={winState.pinnedToScreen}
        data-companion-pin-screen
        title={
          winState.pinnedToScreen
            ? '取消固定到屏幕（取消置顶）'
            : '固定到屏幕（始终置顶，可自由拖动）'
        }
        aria-label="固定到屏幕"
      >
        <Icon name="pin-screen" size={13} />
      </button>
      <button
        type="button"
        className={toolBtnClass}
        onClick={reattachToMain}
        data-companion-reattach
        title="收回主窗口内"
        aria-label="收回主窗口内"
      >
        <Icon name="dock-in" size={13} />
      </button>
    </div>
  )

  return (
    <div
      className={`companion-window${interacting ? ' is-interacting' : ''}${
        winState.dockSide ? ` companion-window--dock-${winState.dockSide}` : ''
      }${winState.pinnedToScreen ? ' companion-window--pinned-screen' : ''}`}
      data-theme={theme}
      data-dock-side={winState.dockSide ?? 'none'}
      data-pinned-screen={winState.pinnedToScreen ? 'true' : 'false'}
    >
      <div className="companion-window__content">
        {payload?.kind === 'dict' ? (
          <DictPanel
            word={payload.word}
            x={0}
            y={0}
            bookId={payload.bookId}
            bookTitle={payload.bookTitle}
            sentence={payload.sentence}
            cfi={payload.cfi}
            contextBefore={payload.contextBefore}
            contextAfter={payload.contextAfter}
            fontSize={payload.fontSize}
            onFontSize={(next) => {
              setPayload((cur) => (cur && cur.kind === 'dict' ? { ...cur, fontSize: next } : cur))
              window.api.companion.dispatchAction({
                type: 'font-size',
                target: 'dict',
                fontSize: next
              })
            }}
            onOpenSettings={() => window.api.companion.dispatchAction({ type: 'open-settings' })}
            onClose={closePanel}
            onAddToReview={
              payload.canAddToReview
                ? (gloss) => window.api.companion.dispatchAction({ type: 'add-to-review', gloss })
                : undefined
            }
            onAddTermToReview={payload.canAddToReview ? handleAddTermToReview : undefined}
            onLookupTerm={handleLookupTerm}
            historyNav={historyNav}
            speechRef={dictSpeechRef}
            occurrences={occurrencesAdapter}
            position={payload.position}
            onJump={handleJumpOccurrence}
            jumped={payload.jumped}
            onReturn={() => window.api.companion.dispatchAction({ type: 'return-occurrence' })}
            suppressAutoPlay={payload.suppressAutoPlay}
            detached
            companionHeaderControls={headerControls}
            onCompanionHeaderPointerDown={onHeaderPointerDown}
            onCompanionHeaderPointerMove={onHeaderPointerMove}
            onCompanionHeaderPointerUp={onHeaderPointerUp}
          />
        ) : payload?.kind === 'ai' ? (
          <AiPanel
            bookId={payload.bookId}
            cfi={payload.cfi}
            text={payload.text}
            word={payload.word}
            mode={payload.mode}
            hasAiKey={payload.hasAiKey}
            onSwitchToAi={() => {
              setPayload((cur) => (cur && cur.kind === 'ai' ? { ...cur, mode: 'passage' } : cur))
              window.api.companion.dispatchAction({ type: 'switch-to-ai' })
            }}
            contextBefore={payload.contextBefore}
            contextAfter={payload.contextAfter}
            bookTitle={payload.bookTitle}
            fontSize={payload.fontSize}
            onFontSize={(next) => {
              setPayload((cur) => (cur && cur.kind === 'ai' ? { ...cur, fontSize: next } : cur))
              window.api.companion.dispatchAction({
                type: 'font-size',
                target: 'ai',
                fontSize: next
              })
            }}
            onWordMenu={handleAiWordMenu}
            onAddTermToReview={payload.canAddToReview ? handleAddTermToReview : undefined}
            onLookupTerm={payload.dictReady !== false ? handleAiLookupPopup : undefined}
            historyNav={historyNav}
            speechRef={aiSpeechRef}
            onClose={closePanel}
            onOpenSettings={() => window.api.companion.dispatchAction({ type: 'open-settings' })}
            detached
            companionHeaderControls={headerControls}
            onCompanionHeaderPointerDown={onHeaderPointerDown}
            onCompanionHeaderPointerMove={onHeaderPointerMove}
            onCompanionHeaderPointerUp={onHeaderPointerUp}
          />
        ) : payload?.kind === 'book-preview' ? (
          <BookPreviewPane
            target={payload.target}
            theme={theme}
            detached
            onClose={closePanel}
            companionHeaderControls={headerControls}
            onCompanionHeaderPointerDown={onHeaderPointerDown}
            onCompanionHeaderPointerMove={onHeaderPointerMove}
            onCompanionHeaderPointerUp={onHeaderPointerUp}
          />
        ) : (
          <div
            className="companion-window__empty"
            onPointerDown={onHeaderPointerDown}
            onPointerMove={onHeaderPointerMove}
            onPointerUp={onHeaderPointerUp}
            onPointerCancel={onHeaderPointerUp}
          >
            <p>在主窗口中点击查词、翻译句子或问 AI，内容将同步显示在这里。</p>
            <button type="button" className="btn btn--small" onClick={closePanel}>
              关闭窗口
            </button>
          </div>
        )}
      </div>

      {/* 独立伴读窗 AI 精读内查词：弹出贴词小窗，不关闭也不替换底层 AI 精读 */}
      {payload?.kind === 'ai' && popupDict && (
        <DictPanel
          word={popupDict.word}
          x={popupDict.x}
          y={popupDict.y}
          bookId={payload.bookId}
          bookTitle={payload.bookTitle}
          sentence={popupDict.sentence}
          cfi={payload.cfi}
          contextBefore={payload.contextBefore}
          contextAfter={payload.contextAfter}
          fontSize={payload.dictFontSize ?? DEFAULT_READER_STYLE.dictFontSize}
          onFontSize={(next) => {
            setPayload((cur) => (cur && cur.kind === 'ai' ? { ...cur, dictFontSize: next } : cur))
            window.api.companion.dispatchAction({
              type: 'font-size',
              target: 'dict',
              fontSize: next
            })
          }}
          onOpenSettings={() => window.api.companion.dispatchAction({ type: 'open-settings' })}
          onClose={() => setPopupDict(null)}
          onAddToReview={
            payload.canAddToReview
              ? (gloss) => {
                  const resolved = resolveSourceSentenceForTerm(
                    popupDict.word,
                    popupDict.sentence || payload.text,
                    {
                      contextBefore: payload.contextBefore,
                      contextAfter: payload.contextAfter
                    }
                  )
                  handleAddTermToReview({
                    term: popupDict.word,
                    gloss,
                    sentence: resolved.sentence,
                    hitStart: resolved.hitStart,
                    hitEnd: resolved.hitEnd,
                    cfi: payload.cfi,
                    contextBefore: payload.contextBefore,
                    contextAfter: payload.contextAfter
                  })
                }
              : undefined
          }
          onAddTermToReview={payload.canAddToReview ? handleAddTermToReview : undefined}
          onLookupTerm={payload.dictReady !== false ? handleAiLookupPopup : undefined}
          speechRef={popupDictSpeechRef}
          overlay
        />
      )}

      {/* 拖入主窗口内部热区时的柔和视觉反馈 */}
      {winState.reattachHint && (
        <div className="companion-window__reattach-mask" role="status">
          <div className="companion-window__reattach-pill">
            <Icon name="dock-in" size={15} />
            <span>松手收回主窗口</span>
          </div>
        </div>
      )}

      {/* 四边 + 四角缩放热区：自由悬浮、屏幕固定与边缘吸附态均可自由调宽 */}
      {RESIZE_DIRS.map((dir) => (
        <div
          key={dir}
          className={`companion-window__resize companion-window__resize--${dir}`}
          aria-hidden="true"
          onPointerDown={(e) => onResizePointerDown(dir, e)}
          onPointerMove={onResizePointerMove}
          onPointerUp={onResizePointerUp}
          onPointerCancel={onResizePointerUp}
        />
      ))}
    </div>
  )
}
