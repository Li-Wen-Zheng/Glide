import { useId, type CSSProperties } from 'react'
import '../styles/brand.css'

interface BrandMarkProps {
  size?: number
  /** tile：深墨底圆角徽章，用在浅色/加载界面；line：透明底主体，用在开屏深色星空底 */
  variant?: 'tile' | 'line'
  animated?: boolean
  className?: string
}

/**
 * 通阅溯源 · Glide 品牌标识：
 * 摊开的金边书页中群山叠嶂，一条金色路径自书脊蜿蜒溯源而上，
 * 汇聚于山巅地平线上的四芒星与金色光弧。
 */
export function BrandMark({
  size = 40,
  variant = 'tile',
  animated = false,
  className = ''
}: BrandMarkProps): React.JSX.Element {
  const uid = useId().replace(/:/g, '')
  const pageClipId = `glide-pages-${uid}`
  const coverGradId = `glide-cover-${uid}`
  const pageLeftGradId = `glide-page-l-${uid}`
  const pageRightGradId = `glide-page-r-${uid}`
  const riverGradId = `glide-river-${uid}`
  const starGradId = `glide-star-${uid}`
  const haloGradId = `glide-halo-${uid}`
  const mistGradId = `glide-mist-${uid}`

  return (
    <span
      className={`brand-mark brand-mark--${variant}${animated ? ' brand-mark--animated' : ''} ${className}`.trim()}
      style={{ '--mark-size': `${size}px` } as CSSProperties}
      aria-hidden="true"
    >
      <svg viewBox="0 0 96 96" fill="none">
        <defs>
          <linearGradient id={coverGradId} x1="12" y1="78" x2="84" y2="86" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#9d6124" />
            <stop offset="50%" stopColor="#d89a47" />
            <stop offset="100%" stopColor="#94581e" />
          </linearGradient>

          <linearGradient id={pageLeftGradId} x1="14" y1="36" x2="48" y2="78" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#fcf7eb" />
            <stop offset="68%" stopColor="#f5e6ca" />
            <stop offset="100%" stopColor="#e5c590" />
          </linearGradient>

          <linearGradient id={pageRightGradId} x1="82" y1="36" x2="48" y2="78" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#fcf7eb" />
            <stop offset="68%" stopColor="#f4e3c4" />
            <stop offset="100%" stopColor="#e3c087" />
          </linearGradient>

          <linearGradient id={riverGradId} x1="48" y1="80" x2="48" y2="35" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#d99436" />
            <stop offset="52%" stopColor="#f2be63" />
            <stop offset="100%" stopColor="#fff3cb" />
          </linearGradient>

          <radialGradient id={starGradId} cx="50%" cy="50%" r="55%">
            <stop offset="0%" stopColor="#fffdf2" />
            <stop offset="42%" stopColor="#ffe18c" />
            <stop offset="100%" stopColor="#df9f38" />
          </radialGradient>

          <radialGradient id={haloGradId} cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="#ffe699" stopOpacity="0.58" />
            <stop offset="48%" stopColor="#e5aa46" stopOpacity="0.2" />
            <stop offset="100%" stopColor="#e5aa46" stopOpacity="0" />
          </radialGradient>

          <linearGradient id={mistGradId} x1="48" y1="44" x2="48" y2="66" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#2d4c75" stopOpacity="0.95" />
            <stop offset="52%" stopColor="#355682" stopOpacity="0.55" />
            <stop offset="82%" stopColor="#e8d6b8" stopOpacity="0.18" />
            <stop offset="100%" stopColor="#f5e6ca" stopOpacity="0" />
          </linearGradient>

          <clipPath id={pageClipId}>
            <path d="M48 39 C38 32 26 30 14 33 L14 73 C26 70 38 72 48 80 C58 72 70 70 82 73 L82 33 C70 30 58 32 48 39 Z" />
          </clipPath>
        </defs>

        {/* 星光光晕 */}
        <circle className="brand-mark__star-halo" cx="48" cy="26" r="19" fill={`url(#${haloGradId})`} />

        {/* 顶部金色地平线光弧 */}
        <path
          className="brand-mark__arch"
          d="M20 38 A30 23 0 0 1 76 38"
          stroke="#e5af4f"
          strokeWidth="1.45"
          strokeLinecap="round"
          opacity="0.88"
        />

        {/* 书封与底层叠页 */}
        <g className="brand-mark__book">
          <path
            className="brand-mark__cover"
            d="M8 42 C10 40 12 40 14 41 L14 75 C27 72 39 74 48 82 C57 74 69 72 82 75 L82 41 C84 40 86 40 88 42 L88 79 C88 81 86 83 84 83 C70 80 58 82 48 87 C38 82 26 80 12 83 C10 83 8 81 8 79 Z"
            fill={`url(#${coverGradId})`}
          />
          <path
            className="brand-mark__under-pages"
            d="M11 38 L14 37 L14 74 C26 71 38 73 48 81 C58 73 70 71 82 74 L82 37 L85 38 L85 77 C71 74 58 76 48 84 C38 76 25 74 11 77 Z"
            fill="#e4b770"
          />

          {/* 左右展开主书页 */}
          <path
            className="brand-mark__page brand-mark__page--left"
            d="M48 39 C38 32 26 30 14 33 L14 73 C26 70 38 72 48 80 Z"
            fill={`url(#${pageLeftGradId})`}
          />
          <path
            className="brand-mark__page brand-mark__page--right"
            d="M48 39 C58 32 70 30 82 33 L82 73 C70 70 58 72 48 80 Z"
            fill={`url(#${pageRightGradId})`}
          />
        </g>

        {/* 书页内的远山与金色溯源之路 */}
        <g clipPath={`url(#${pageClipId})`}>
          {/* 远山 */}
          <path
            className="brand-mark__mountain brand-mark__mountain--back"
            d="M12 37 L28 29 L43 38 L48 35 L54 38 L69 29 L84 37 L84 48 L12 48 Z"
            fill="#162843"
          />
          {/* 中景山峦 */}
          <path
            className="brand-mark__mountain brand-mark__mountain--mid"
            d="M12 45 L26 36 L41 43 L48 39 L58 35 L73 41 L84 46 L84 53 C70 50 58 53 48 53 C38 53 26 50 12 53 Z"
            fill="#223b5e"
          />
          {/* 近景山脊：底部渐隐融入书页 */}
          <path
            className="brand-mark__mountain brand-mark__mountain--front"
            d="M12 50 L29 43 L44 49 L53 44 L71 41 L84 49 L84 66 C70 63 58 65 48 66 C38 65 26 63 12 66 Z"
            fill={`url(#${mistGradId})`}
          />

          {/* 金色溯源之路（面 + 流光描边） */}
          <path
            className="brand-mark__river"
            d="M48 80 C44 73 35 67 36 58 C37 51 50 48 53 43 C55 40 50 37 48 36 C51 37 59 40 57 45 C54 51 42 53 43 60 C44 67 52 72 48 80 Z"
            fill={`url(#${riverGradId})`}
          />
          <path
            className="brand-mark__river-stream"
            d="M48 80 C49 72 39 67 39.5 59 C40 52 54 48 55 43 C55.5 40 51 37.5 48 36"
            stroke="#fff7dc"
            strokeWidth="1.9"
            strokeLinecap="round"
            fill="none"
          />
        </g>

        {/* 中缝高光 */}
        <path
          className="brand-mark__spine"
          d="M48 40 L48 80"
          stroke="#e4b054"
          strokeWidth="1.15"
          strokeLinecap="round"
          opacity="0.55"
        />

        {/* 山巅四芒星 */}
        <path
          className="brand-mark__star"
          d="M48 11 Q48.9 24.4 61 26 Q48.9 27.6 48 39 Q47.1 27.6 35 26 Q47.1 24.4 48 11 Z"
          fill={`url(#${starGradId})`}
        />
        <circle className="brand-mark__star-core" cx="48" cy="26" r="2.2" fill="#fffef7" />
      </svg>
    </span>
  )
}

interface WordmarkProps {
  /** dark：浅色字，用在开屏；light：深色字，用在浅色页头 */
  tone?: 'dark' | 'light'
  size?: 'md' | 'lg'
  /** inline：书库页头横排；stacked：开屏居中叠排 */
  layout?: 'inline' | 'stacked'
}

/**
 * 双语字标：Glide · 通阅溯源。
 * 英文取衬线体舒展感，中文取稳重字距呼应"通阅溯源"。
 */
export function Wordmark({
  tone = 'light',
  size = 'md',
  layout = 'inline'
}: WordmarkProps): React.JSX.Element {
  return (
    <span className={`wordmark wordmark--${tone} wordmark--${size} wordmark--${layout}`}>
      <span className="wordmark__en">Glide</span>
      <span className="wordmark__sep" aria-hidden="true" />
      <span className="wordmark__zh">通阅溯源</span>
      <span className="wordmark__rule" aria-hidden="true" />
    </span>
  )
}
