import type { SVGProps } from 'react'

/**
 * 一套 24×24、1.7 描边的小图标。
 * 全部内联，不引入图标库：这个项目对“安装包体积”和“离线可用”都敏感。
 * 图标本身不带任何文字节点，按钮的 textContent 不会被污染（冒烟测试靠它定位按钮）。
 */
export type IconName =
  | 'book'
  | 'library'
  | 'bookmark'
  | 'review'
  | 'settings'
  | 'upload'
  | 'download'
  | 'search'
  | 'close'
  | 'trash'
  | 'arrow-left'
  | 'arrow-right'
  | 'chevron-right'
  | 'sparkles'
  | 'dict'
  | 'copy'
  | 'speaker'
  | 'check'
  | 'plus'
  | 'info'
  | 'alert'
  | 'quote'
  | 'clock'
  | 'pen'

const PATHS: Record<IconName, React.JSX.Element> = {
  book: (
    <>
      <path d="M4 5.6A2.6 2.6 0 0 1 6.6 3H20v15.4H6.6A2.6 2.6 0 0 0 4 21z" />
      <path d="M4 21a2.6 2.6 0 0 1 2.6-2.6H20" />
      <path d="M8 7.2h8" />
    </>
  ),
  library: (
    <>
      <path d="M4 4.5h4v15H4z" />
      <path d="M10 4.5h4v15h-4z" />
      <path d="m16.2 6.4 3.9-1 2.4 14.2-3.9 1z" />
    </>
  ),
  bookmark: (
    <>
      <path d="M7 3.8A1.8 1.8 0 0 1 8.8 2h6.4A1.8 1.8 0 0 1 17 3.8V21l-5-3.6L7 21z" />
      <path d="M9.6 6.6h4.8" />
    </>
  ),
  review: (
    <>
      <path d="M20.2 11.2A8.2 8.2 0 1 0 18 17" />
      <path d="M20.5 4.6v6.8h-6.8" />
    </>
  ),
  settings: (
    <>
      <path d="M4 7h8" />
      <path d="M16 7h4" />
      <circle cx="14" cy="7" r="2" />
      <path d="M4 12h3" />
      <path d="M11 12h9" />
      <circle cx="9" cy="12" r="2" />
      <path d="M4 17h11" />
      <path d="M19 17h1" />
      <circle cx="17" cy="17" r="2" />
    </>
  ),
  upload: (
    <>
      <path d="M12 16.2V3.8" />
      <path d="m7.2 8.4 4.8-4.8 4.8 4.8" />
      <path d="M4 16.4v2.4A1.4 1.4 0 0 0 5.4 20.2h13.2a1.4 1.4 0 0 0 1.4-1.4v-2.4" />
    </>
  ),
  download: (
    <>
      <path d="M12 3.8v12.4" />
      <path d="m7.2 11.4 4.8 4.8 4.8-4.8" />
      <path d="M4 16.4v2.4A1.4 1.4 0 0 0 5.4 20.2h13.2a1.4 1.4 0 0 0 1.4-1.4v-2.4" />
    </>
  ),
  search: (
    <>
      <circle cx="11" cy="11" r="6.2" />
      <path d="m15.6 15.6 4 4" />
    </>
  ),
  close: (
    <>
      <path d="m6 6 12 12" />
      <path d="M18 6 6 18" />
    </>
  ),
  trash: (
    <>
      <path d="M4.5 6.2h15" />
      <path d="M9 3.6h6" />
      <path d="M6.8 6.2 7.7 19a1.4 1.4 0 0 0 1.4 1.3h5.8a1.4 1.4 0 0 0 1.4-1.3l.9-12.8" />
      <path d="M10 10.2v6" />
      <path d="M14 10.2v6" />
    </>
  ),
  'arrow-left': (
    <>
      <path d="M19.5 12h-15" />
      <path d="m9.6 6.6-5.4 5.4 5.4 5.4" />
    </>
  ),
  'arrow-right': (
    <>
      <path d="M4.5 12h15" />
      <path d="m14.4 6.6 5.4 5.4-5.4 5.4" />
    </>
  ),
  'chevron-right': <path d="m9.5 5.8 6.2 6.2-6.2 6.2" />,
  sparkles: (
    <>
      <path d="m11.2 2.9 1.55 4.2 4.2 1.55-4.2 1.55-1.55 4.2-1.55-4.2-4.2-1.55 4.2-1.55z" />
      <path d="m18.4 13.2.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z" />
    </>
  ),
  dict: (
    <>
      <path d="M12 6.4C9.4 4.7 6.6 4.2 3.8 4.6v13.6c2.8-.4 5.6.1 8.2 1.8 2.6-1.7 5.4-2.2 8.2-1.8V4.6c-2.8-.4-5.6.1-8.2 1.8z" />
      <path d="M12 6.4V20" />
      <path d="M6.6 8.4h2.2" />
      <path d="M6.6 11.4h2.2" />
      <path d="M15.2 8.4h2.2" />
      <path d="M15.2 11.4h2.2" />
    </>
  ),
  copy: (
    <>
      <rect x="8.4" y="8.4" width="11.4" height="11.4" rx="2.2" />
      <path d="M5.6 15.2H4.8a1.6 1.6 0 0 1-1.6-1.6V5.4a1.6 1.6 0 0 1 1.6-1.6h8.2a1.6 1.6 0 0 1 1.6 1.6v.8" />
    </>
  ),
  speaker: (
    <>
      <path d="M11.2 5 6.4 9H3.2v6h3.2l4.8 4z" />
      <path d="M15 8.6a5 5 0 0 1 0 6.8" />
      <path d="M17.8 5.8a9 9 0 0 1 0 12.4" />
    </>
  ),
  check: <path d="m4.8 12.4 4.6 4.6L19.4 7" />,
  plus: (
    <>
      <path d="M12 4.5v15" />
      <path d="M4.5 12h15" />
    </>
  ),
  info: (
    <>
      <circle cx="12" cy="12" r="8.6" />
      <path d="M12 11v5.2" />
      <path d="M12 7.8h.01" />
    </>
  ),
  alert: (
    <>
      <path d="M12 3.6 21 20H3z" />
      <path d="M12 9.6v4.8" />
      <path d="M12 17.4h.01" />
    </>
  ),
  quote: (
    <>
      <path d="M9.2 5.6C6 7 4.4 9.4 4.4 12.8c0 2.6 1.5 4.2 3.6 4.2 1.9 0 3.2-1.3 3.2-3.1 0-1.7-1.2-3-2.8-3-.4 0-.7.1-1 .2.4-1.7 1.5-3 3.2-3.9z" />
      <path d="M19.6 5.6C16.4 7 14.8 9.4 14.8 12.8c0 2.6 1.5 4.2 3.6 4.2 1.9 0 3.2-1.3 3.2-3.1 0-1.7-1.2-3-2.8-3-.4 0-.7.1-1 .2.4-1.7 1.5-3 3.2-3.9z" />
    </>
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="8.6" />
      <path d="M12 7.4V12l3.2 2" />
    </>
  ),
  pen: (
    <>
      <path d="M4 20.2c.8-4.6 2-7.6 4.4-10L17.2 4a2 2 0 0 1 2.8 2.8l-6.2 6.2c-2.4 2.4-5.4 3.6-9.8 4.4z" />
      <path d="m14.6 6.8 2.6 2.6" />
    </>
  )
}

interface IconProps extends Omit<SVGProps<SVGSVGElement>, 'name'> {
  name: IconName
  size?: number
}

export function Icon({ name, size = 16, ...rest }: IconProps): React.JSX.Element {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...rest}
    >
      {PATHS[name]}
    </svg>
  )
}
