import { useLayoutEffect, useRef } from 'react'
import type { MotionStageProps } from '../lib/book-motion-shared'
import {
  diveSceneFor,
  ensureDiveMounted,
  unmountDive
} from '../lib/book-motion-dive-runtime'
import { StageFrame } from './BookStage'
import '../styles/book-motion-dive.css'

/**
 * 「穿页」样式的舞台：只往根壳里塞一个挂载点，具体图层全部由
 * lib/book-motion-dive-runtime.ts 在 buildDiveOpen() 时创建（DOM + WAAPI 时间线）。
 *
 * 注册表接线（integrator）：
 *   Stage:  BookStageDive
 *   Poster: 通用 BookCoverPoster（statics 里由 BookCoverPoster 负责）
 *   open:   { total: 560, filledAt: 560, revealFor: 180 }
 *   close:  reverseCloseTiming(open) = { total: 740, landedAt: 740, readerCoverMs: 180 }
 *   reverseClose: true, fadeReaderOnBack: false
 *   buildOpen: (root, g) => buildDiveOpen(root, diveSceneFromGeometry(g))
 *   playOpen:  (root, g) => {
 *                const scene = diveSceneFromGeometry(g)
 *                ensureDiveMounted(root, scene)
 *                const anims = buildDiveOpen(root, scene)
 *                for (const anim of anims) anim.play()
 *                return anims
 *              }
 *   （合书由 BookClosing 的 playReverseClose 统一倒放，不写独立 close 时间线）
 *
 * 几何：不读 window。scene 由 props + 根节点量出来（真实书库里找
 * `.book-card.is-opening / is-closing .book-card__frame`；试看读 mock poster 布局）。
 */
export default function BookStageDive(props: MotionStageProps): React.JSX.Element {
  const mountRef = useRef<HTMLDivElement | null>(null)

  // 生命周期：挂载时 ensure（幂等），卸载时 unmount（取消动画/定时器、清 DOM、释放封面位图）
  useLayoutEffect(() => {
    const mount = mountRef.current
    const root = mount?.closest('.book-stage') as HTMLElement | null
    if (!root) return
    ensureDiveMounted(
      root,
      diveSceneFor(root, { coverSrc: props.coverSrc ?? null, title: props.title })
    )
    return () => {
      unmountDive(root)
    }
    // 只在挂载/卸载时跑；theme / coverSrc 变化由下面的同步 effect 更新
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 主题 / 封面 / 书名变化：ensure 幂等更新（不重建已建好的图层）
  useLayoutEffect(() => {
    const mount = mountRef.current
    const root = mount?.closest('.book-stage') as HTMLElement | null
    if (!root) return
    ensureDiveMounted(
      root,
      diveSceneFor(root, { coverSrc: props.coverSrc ?? null, title: props.title })
    )
  }, [props.coverSrc, props.title, props.theme])

  return (
    <StageFrame {...props}>
      <div className="book-motion-dive" data-dive-mount ref={mountRef} aria-hidden="true" />
    </StageFrame>
  )
}
