import { useState } from 'react'
import type { MotionPosterProps } from '../lib/book-motion-shared'
import '../styles/book-cover-poster.css'

/**
 * 设置页不播放时的静态海报：一张「书卡」的正脸。
 *
 * 墨染 / 穿页两套新样式的 Poster 都用它；paper 仍然用 BookFigure（Keep 默认样式的
 * 试看观感不变）。视觉对齐书库里的真实书卡：
 *   - 圆角/内描边/右侧露出的纸页厚度 + 书脊阴影，看起来是一本实体书而不是一张图；
 *   - 有封面就铺满封面图（object-fit: cover），没有封面退成一张米色纸卡（首字母 + 横线）。
 *
 * 约束：尺寸 100% 填充父容器，**不读 window**（设置页试看是 960×600 参考视口，
 * 整块场景由父级 ResizeObserver 等比缩放）；需要字号跟随书卡宽度时用父级注入的
 * `--book-w`（没有则按 170px 的默认书卡回落）。
 */
export default function BookCoverPoster({
  title,
  coverSrc
}: MotionPosterProps): React.JSX.Element {
  const initial = title.trim().slice(0, 1) || '书'
  // 封面 URL 可能是被 Library 提前 revoke 的 blob（旧缓存）：加载失败时退回纸卡，
  // 不要在试看里留一块破图。
  const [failedSrc, setFailedSrc] = useState<string | null>(null)
  const showCover = Boolean(coverSrc) && failedSrc !== coverSrc

  return (
    <div
      className="book-cover-poster"
      data-poster="cover"
      data-poster-cover={showCover ? 'image' : 'blank'}
      aria-hidden="true"
    >
      <span className="book-cover-poster__pages" />

      <div
        className={`book-cover-poster__face${
          showCover ? '' : ' book-cover-poster__face--blank'
        }`}
      >
        {showCover && coverSrc ? (
          <img
            className="book-cover-poster__img"
            src={coverSrc}
            alt=""
            draggable={false}
            decoding="async"
            onError={() => setFailedSrc(coverSrc)}
          />
        ) : (
          <>
            <span className="book-cover-poster__initial">{initial}</span>
            <span className="book-cover-poster__line book-cover-poster__line--wide" />
            <span className="book-cover-poster__line book-cover-poster__line--short" />
          </>
        )}

        <span className="book-cover-poster__spine" />
      </div>
    </div>
  )
}
