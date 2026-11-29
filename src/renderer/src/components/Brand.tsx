import type { CSSProperties } from 'react'
import '../styles/brand.css'

interface BrandMarkProps {
  size?: number
  /** tile：深墨底 + 米白书页，用在浅色界面；line：只有线稿，用在开屏/深色底 */
  variant?: 'tile' | 'line'
  animated?: boolean
  className?: string
}

/**
 * 品牌标识：一本翻开的书，书脊用琥珀色收住。
 * 和 build/icon.png 的“深墨 + 米白 + 琥珀”是同一套语言。
 */
export function BrandMark({
  size = 40,
  variant = 'tile',
  animated = false,
  className = ''
}: BrandMarkProps): React.JSX.Element {
  return (
    <span
      className={`brand-mark brand-mark--${variant}${animated ? ' brand-mark--animated' : ''} ${className}`.trim()}
      style={{ '--mark-size': `${size}px` } as CSSProperties}
      aria-hidden="true"
    >
      <svg viewBox="0 0 48 48" fill="none">
        <path
          className="brand-mark__halo"
          d="M24 5.5c10.4 0 18.5 8.1 18.5 18.5S34.4 42.5 24 42.5 5.5 34.4 5.5 24 13.6 5.5 24 5.5Z"
        />
        <path
          className="brand-mark__page brand-mark__page--left"
          d="M23.2 15.4C19.6 12.9 15 11.9 9.4 12.6a1 1 0 0 0-.9 1v20.7a1 1 0 0 0 1.2 1c5-.7 9.3.2 12.8 2.6a1 1 0 0 0 1.1 0c.3-.2.5-.5.5-.9V16.3a1 1 0 0 0-.9-.9Z"
        />
        <path
          className="brand-mark__page brand-mark__page--right"
          d="M24.8 15.4c3.6-2.5 8.2-3.5 13.8-2.8a1 1 0 0 1 .9 1v20.7a1 1 0 0 1-1.2 1c-5-.7-9.3.2-12.8 2.6a1 1 0 0 1-1.1 0 1.2 1.2 0 0 1-.5-.9V16.3a1 1 0 0 1 .9-.9Z"
        />
        <path className="brand-mark__spine" d="M24 15.6v22.8" />
        <path className="brand-mark__rule" d="M13.8 19.6c3 .1 5.4.7 7.2 1.9M13.8 24.6c3 .1 5.4.7 7.2 1.9" />
        <path className="brand-mark__rule" d="M34.2 19.6c-3 .1-5.4.7-7.2 1.9M34.2 24.6c-3 .1-5.4.7-7.2 1.9" />
        <circle className="brand-mark__sun" cx="24" cy="8.3" r="2.1" />
      </svg>
    </span>
  )
}

interface WordmarkProps {
  /** dark：浅色字，用在开屏；light：深色字，用在浅色页头 */
  tone?: 'dark' | 'light'
  size?: 'md' | 'lg'
}

/**
 * 字标。AY 用衬线体偏紧的字距，reader 用较细的字重，是“书脊 + 正文”的关系。
 * 不拆成两个可读节点，屏幕阅读器读到的仍然是 AYreader。
 */
export function Wordmark({ tone = 'light', size = 'md' }: WordmarkProps): React.JSX.Element {
  return (
    <span className={`wordmark wordmark--${tone} wordmark--${size}`}>
      <span className="wordmark__ay">AY</span>
      <span className="wordmark__rest">reader</span>
      <span className="wordmark__rule" aria-hidden="true" />
    </span>
  )
}
