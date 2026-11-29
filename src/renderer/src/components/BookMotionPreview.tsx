import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { BookMotion, ReaderTheme } from '@core/types'
import { bookGeometry, type StageViewport } from '../lib/book-stage'
import { getBookMotionSpec, playReverseClose } from '../lib/book-motion'
import { cancelAll, fadeRoot } from '../lib/book-motion-shared'
import { Icon } from './Icon'
import '../styles/settings.css'

interface BookMotionPreviewProps {
  motion: BookMotion
  theme: ReaderTheme
  reduced: boolean
  /** true 时播放一整套循环（开书 → 阅读页 → 停 → 合书） */
  playing: boolean
  /** 同一个样式重复点击时递增，用来强制重播 */
  playToken: number
  onDone: () => void
}

/**
 * 设置页里的试看：不是另画一套示意图，而是把真实舞台塞进 960×600 的参考视口，
 * 用 ResizeObserver 等比缩到卡片里。打开、合上走的就是 App 里那两条时间线，
 * 所以这里看到的节奏、曲线、落位方式与真正开书一致。
 *
 * 一套样式同时决定开与合，所以这里播一整套循环：
 *   开书 →（paper：filledAt 后 / 倒放样式：舞台淡出 revealFor 后）模拟阅读页
 *   → 停 460ms → 合书（paper 调 playClose；倒放样式：舞台淡入 → 倒放 open）
 *   → 结束后回到静态海报。
 *
 * 卡片底下始终压着一张静态书卡：开场时替身正好在它上面，落位后替身撤掉，
 * 书卡原样接住——和真实书库的交接方式一样。
 *
 * 海报与舞台都来自当前样式的注册表项（spec.Poster / spec.Stage），
 * 这里不 import 任何一套具体样式的组件。
 */
const PREVIEW_VIEWPORT: StageViewport = { width: 960, height: 600 }
const MOCK_CARD = { left: 96, top: 280, width: 170, height: 255 }
const HOLD_MS = 460
const DEMO_TITLE = '月光'
const DEMO_AUTHOR = 'AYreader'

export default function BookMotionPreview({
  motion,
  theme,
  reduced,
  playing,
  playToken,
  onDone
}: BookMotionPreviewProps): React.JSX.Element {
  const frameRef = useRef<HTMLDivElement | null>(null)
  const stageRef = useRef<HTMLDivElement | null>(null)
  const timersRef = useRef<number[]>([])
  const animsRef = useRef<Animation[]>([])
  const onDoneRef = useRef(onDone)
  onDoneRef.current = onDone
  const [scale, setScale] = useState(0)
  const [pageVisible, setPageVisible] = useState(false)
  /** 舞台当前是开书还是合书：写进 data-phase / data-* 钩子，也方便未来样式分支 */
  const [phase, setPhase] = useState<'open' | 'close'>('open')

  const geometry = useMemo(() => bookGeometry(MOCK_CARD, PREVIEW_VIEWPORT), [])
  const spec = useMemo(() => getBookMotionSpec(motion), [motion])

  // 卡片宽度随弹窗/手机变化：整块参考场景等比缩放，几何不跟着改
  useLayoutEffect(() => {
    const frame = frameRef.current
    if (!frame) return
    const update = (): void => {
      const width = frame.clientWidth
      if (width > 0) setScale(width / PREVIEW_VIEWPORT.width)
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(frame)
    return () => observer.disconnect()
  }, [])

  useLayoutEffect(() => {
    for (const id of timersRef.current) window.clearTimeout(id)
    timersRef.current = []
    cancelAll(animsRef.current)
    animsRef.current = []
    setPageVisible(false)
    setPhase('open')
    if (!playing || reduced) return

    const cleanup = (): void => {
      for (const id of timersRef.current) window.clearTimeout(id)
      timersRef.current = []
      cancelAll(animsRef.current)
      animsRef.current = []
    }

    const root = stageRef.current
    if (!root) return cleanup
    // 倒放合书会把 root 的 opacity 写成 0 再淡入；重播前先清掉上一次的残留
    root.style.opacity = ''
    root.style.setProperty('--bw', `${geometry.cardWidth}px`)
    root.style.setProperty('--bh', `${geometry.cardHeight}px`)
    root.style.setProperty('--book-w', `${geometry.cardWidth}px`)
    root.style.setProperty('--book-shift-x', `${geometry.shiftX}px`)
    root.style.setProperty('--book-shift-y', `${geometry.shiftY}px`)

    const schedule = (ms: number, run: () => void): void => {
      timersRef.current.push(window.setTimeout(run, ms))
    }
    const pushAnims = (anims: Animation[]): void => {
      animsRef.current.push(...anims)
    }
    const finishCycle = (): void => onDoneRef.current()

    // 合书：paper 用它自己的编舞；倒放样式先淡入舞台盖住模拟阅读页，再倒放 open
    const startClose = (): void => {
      setPhase('close')
      if (spec.reverseClose && spec.buildOpen) {
        pushAnims(playReverseClose(root, geometry, spec, true))
        schedule(spec.close.readerCoverMs, () => setPageVisible(false))
        schedule(spec.close.total + 30, finishCycle)
        return
      }
      if (!spec.playClose) {
        finishCycle()
        return
      }
      const closeAnims = spec.playClose(root, geometry, true)
      pushAnims(closeAnims)
      if (!closeAnims.length) {
        finishCycle()
        return
      }
      schedule(spec.close.readerCoverMs, () => setPageVisible(false))
      schedule(spec.close.total + 30, finishCycle)
    }

    const openAnims = spec.playOpen(root, geometry)
    pushAnims(openAnims)
    if (!openAnims.length) {
      // 老 WebView 不支持 WAAPI：不假装能播，直接回到静态海报
      schedule(140, finishCycle)
      return cleanup
    }

    if (!spec.reverseClose) {
      // paper：铺满后模拟阅读页立刻出现，停一会儿再合
      schedule(spec.open.filledAt, () => setPageVisible(true))
      schedule(spec.open.filledAt + HOLD_MS, startClose)
      return cleanup
    }

    // 倒放样式：开书停在满屏不透明帧，再用 revealFor 模拟真实应用的揭幕淡出
    schedule(spec.open.filledAt, () => {
      const reveal = spec.playReveal?.(root, spec.open.revealFor) ?? []
      if (reveal.length) pushAnims(reveal)
      else {
        const fade = fadeRoot(root, spec.open.revealFor)
        if (fade) pushAnims([fade])
      }
      schedule(spec.open.revealFor, () => {
        setPageVisible(true)
        schedule(HOLD_MS, startClose)
      })
    })

    return cleanup
  }, [geometry, playing, playToken, reduced, spec])

  const sceneStyle: React.CSSProperties = {
    width: PREVIEW_VIEWPORT.width,
    height: PREVIEW_VIEWPORT.height,
    transform: `scale(${scale})`
  }

  const posterStyle: React.CSSProperties = {
    left: MOCK_CARD.left,
    top: MOCK_CARD.top,
    width: MOCK_CARD.width,
    height: MOCK_CARD.height,
    '--book-w': `${MOCK_CARD.width}px`
  } as React.CSSProperties

  const Poster = spec.Poster
  const Stage = spec.Stage
  const timing =
    phase === 'close'
      ? {
          total: spec.close.total,
          readerCoverMs: spec.close.readerCoverMs,
          landedAt: spec.close.landedAt
        }
      : {
          total: spec.open.total,
          filledAt: spec.open.filledAt,
          revealFor: spec.open.revealFor
        }

  return (
    <div
      ref={frameRef}
      className={`motion-preview motion-preview--theme-${theme}${
        reduced ? ' motion-preview--reduced' : ''
      }`}
      aria-hidden="true"
    >
      <div className="motion-preview__scene" style={sceneStyle}>
        <span className="motion-preview__shelf" />
        <div
          className={`motion-preview__poster${playing ? ' is-hidden' : ''}`}
          style={posterStyle}
        >
          <Poster title={DEMO_TITLE} author={DEMO_AUTHOR} />
        </div>

        {playing && (
          <Stage
            title={DEMO_TITLE}
            author={DEMO_AUTHOR}
            theme={theme}
            motion={spec.id}
            phase={phase}
            label={`试看${spec.name}`}
            rootRef={stageRef}
            reduced={false}
            preview
            decorative
            timing={timing}
          />
        )}

        {playing && (
          <div className={`motion-preview__page${pageVisible ? ' is-visible' : ''}`}>
            <div className="motion-preview__page-inner">
              <span className="motion-preview__eyebrow">AYREADER</span>
              <p className="motion-preview__page-title">静港</p>
              <span className="motion-preview__page-rule" />
              <span className="motion-preview__line motion-preview__line--wide" />
              <span className="motion-preview__line" />
              <span className="motion-preview__line motion-preview__line--short" />
              <span className="motion-preview__line" />
              <span className="motion-preview__line motion-preview__line--wide" />
              <span className="motion-preview__page-folio">12</span>
            </div>
          </div>
        )}
      </div>

      {!reduced && (
        <span className="motion-preview__cue">
          <Icon name="play" size={10} />
          试看整套开合
        </span>
      )}
    </div>
  )
}
