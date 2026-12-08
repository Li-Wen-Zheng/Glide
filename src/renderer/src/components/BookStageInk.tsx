import { useLayoutEffect, useRef } from 'react'
import type { MotionStageProps } from '../lib/book-motion-shared'
import {
  ensureInkMounted,
  inkSceneFor,
  unmountInk
} from '../lib/book-motion-ink-runtime'
import { StageFrame } from './BookStage'
import '../styles/book-motion-ink.css'

/**
 * 「墨染」样式的舞台：只往根壳里塞一个挂载点，具体图层全部由
 * lib/book-motion-ink-runtime.ts 在挂载时创建（canvas 预渲染位图 + WAAPI 时间线）。
 *
 * 注册表接线（integrator）：
 *   Stage:  BookStageInk
 *   Poster: 通用 BookCoverPoster（settings 里由 BookCoverPoster 负责）
 *   open:   { total: 620, filledAt: 620, revealFor: 180 }
 *           （= runtime 的 INK_OPEN_TOTAL / INK_OPEN_FILLED_AT / INK_REVEAL_FOR）
 *   close:  reverseCloseTiming(open) = total 800 / readerCoverMs 180 / landedAt 800
 *           （合书 = 根节点 opacity 0→1 淡入 180ms + buildInkOpen 的动画全体
 *             seek 到 620ms 后 playbackRate=-1 播放 620ms；见 runtime 文件头注释）
 *
 * 几何：不读 window。scene 由 props + 根节点量出来（真实书库里找
 * `.book-card.is-opening / is-closing .book-card__frame`；试看读 mock poster 布局）。
 */
export default function BookStageInk(props: MotionStageProps): React.JSX.Element {
  const mountRef = useRef<HTMLDivElement | null>(null)

  // 生命周期：挂载时 ensure（幂等），卸载时 unmount（取消动画/定时器、清 DOM、释放位图）
  useLayoutEffect(() => {
    const mount = mountRef.current
    const root = mount?.closest('.book-stage') as HTMLElement | null
    if (!root) return
    ensureInkMounted(
      root,
      inkSceneFor(root, { coverSrc: props.coverSrc ?? null, title: props.title })
    )
    return () => {
      unmountInk(root)
    }
    // 只在挂载/卸载时跑；theme / coverSrc 变化由下面的同步 effect 更新
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 主题 / 封面 / 书名变化：ensure 幂等更新（不重建 DOM）
  useLayoutEffect(() => {
    const mount = mountRef.current
    const root = mount?.closest('.book-stage') as HTMLElement | null
    if (!root) return
    ensureInkMounted(
      root,
      inkSceneFor(root, { coverSrc: props.coverSrc ?? null, title: props.title })
    )
  }, [props.coverSrc, props.title, props.theme])

  return (
    <StageFrame {...props}>
      <div className="book-motion-ink" data-ink-mount ref={mountRef} aria-hidden="true" />
    </StageFrame>
  )
}
