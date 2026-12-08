import type { SVGProps } from 'react'

/**
 * 一套 24×24、1.7 描边的小图标。
 * 全部内联，不引入图标库：这个项目对“安装包体积”和“离线可用”都敏感。
 * 图标本身不带任何文字节点，按钮的 textContent 不会被污染（冒烟测试靠它定位按钮）。
 */
export type IconName =
  | 'book'
  | 'library'
  | 'settings'
  | 'appearance'
  | 'play'
  | 'upload'
  | 'search'
  | 'close'
  | 'trash'
  | 'arrow-left'
  | 'arrow-right'
  | 'chevron-left'
  | 'chevron-right'
  | 'sparkles'
  | 'dict'
  | 'copy'
  | 'speaker'
  | 'check'
  | 'plus'
  | 'info'
  | 'alert'
  | 'highlight'
  | 'note'
  | 'pause'
  | 'stop'
  | 'bookmark'
  | 'pencil'
  | 'layers'
  | 'calendar'
  | 'sort'
  | 'download'
  | 'clock'
  | 'folder'
  | 'pop-out'
  | 'dock-in'
  | 'pin-screen'
  | 'snap-left'
  | 'snap-right'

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
  appearance: (
    <>
      <rect x="3.4" y="4.4" width="17.2" height="15.2" rx="2.6" />
      <path d="M9.2 4.7v14.6" />
      <path d="M12.6 9.1h5" />
      <path d="M12.6 12.3h5" />
    </>
  ),
  play: <path d="m9.2 6.6 8 5.4-8 5.4z" />,
  upload: (
    <>
      <path d="M12 16.2V3.8" />
      <path d="m7.2 8.4 4.8-4.8 4.8 4.8" />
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
  'chevron-left': <path d="m14.5 5.8-6.2 6.2 6.2 6.2" />,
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
  /** 荧光笔：笔身 + 笔尖 + 一道下划线 */
  highlight: (
    <>
      <path d="m14.4 4.4 5.2 5.2-7.6 7.6-5.2-5.2z" />
      <path d="m9 13.2 1.8 1.8" />
      <path d="M4.2 20.2h15.6" />
      <path d="m6.8 12 5.2 5.2" />
    </>
  ),
  /** 便签：折角 + 两行字 */
  note: (
    <>
      <path d="M5 3.8h9.2L19 8.6v11.6H5z" />
      <path d="M14.2 4v4.6H19" />
      <path d="M8.2 12.6h7.4" />
      <path d="M8.2 15.8h5" />
    </>
  ),
  /** 暂停：两根竖条 */
  pause: (
    <>
      <path d="M8.2 6.2v11.6" />
      <path d="M15.8 6.2v11.6" />
    </>
  ),
  /** 停止：圆角方块 */
  stop: <rect x="6.6" y="6.6" width="10.8" height="10.8" rx="1.8" />,
  /** 书签：书脊上的丝带（顶部两角 + 下方缺口） */
  bookmark: (
    <>
      <path d="M6.6 4.6a1.4 1.4 0 0 1 1.4-1.4h8a1.4 1.4 0 0 1 1.4 1.4v15.6l-5.4-3.8-5.4 3.8z" />
    </>
  ),
  /** 铅笔：改备注 / 换颜色的入口 */
  pencil: (
    <>
      <path d="M4.4 19.6l.9-4.2L15.8 4.9a1.8 1.8 0 0 1 2.6 0l.7.7a1.8 1.8 0 0 1 0 2.6L8.6 18.7z" />
      <path d="m14.6 6.1 3.3 3.3" />
      <path d="m5.3 15.4 3.3 3.3" />
    </>
  ),
  /** 层叠卡片：复习页「全部卡片」入口 */
  layers: (
    <>
      <path d="m12 3.8 8.4 4.3-8.4 4.3-8.4-4.3z" />
      <path d="m3.6 12 8.4 4.3 8.4-4.3" />
      <path d="m3.6 16.2 8.4 4.3 8.4-4.3" />
    </>
  ),
  /** 日历：按日期分组 */
  calendar: (
    <>
      <rect x="3.6" y="5.2" width="16.8" height="15.2" rx="2.4" />
      <path d="M3.6 9.6h16.8" />
      <path d="M8.2 3.4v3.4" />
      <path d="M15.8 3.4v3.4" />
      <path d="M7.6 13.4h2" />
      <path d="M12 13.4h2" />
      <path d="M7.6 16.8h2" />
    </>
  ),
  /** 排序：上下箭头 */
  sort: (
    <>
      <path d="M8 5v14" />
      <path d="m4.5 8.5 3.5-3.5 3.5 3.5" />
      <path d="M16 19V5" />
      <path d="m12.5 15.5 3.5 3.5 3.5-3.5" />
    </>
  ),
  /** 导出：向下的托盘箭头 */
  download: (
    <>
      <path d="M12 4v11" />
      <path d="m7.5 10.5 4.5 4.5 4.5-4.5" />
      <path d="M4.5 16.5v2.3A1.7 1.7 0 0 0 6.2 20.5h11.6a1.7 1.7 0 0 0 1.7-1.7v-2.3" />
    </>
  ),
  /** 阅读时长：钟表 */
  clock: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5v4.8l3.2 1.8" />
    </>
  ),
  /** 文件夹：多本导出目录 */
  folder: (
    <>
      <path d="M3.5 6.8A1.8 1.8 0 0 1 5.3 5h4.3l2 2.2h7.1a1.8 1.8 0 0 1 1.8 1.8v8.7a1.8 1.8 0 0 1-1.8 1.8H5.3a1.8 1.8 0 0 1-1.8-1.8z" />
    </>
  ),
  /** 弹出独立窗口 */
  'pop-out': (
    <>
      <path d="M14 4.5h5.5V10" />
      <path d="M19.5 4.5 11.5 12.5" />
      <path d="M18.5 13.5v4.2a1.8 1.8 0 0 1-1.8 1.8H6.3a1.8 1.8 0 0 1-1.8-1.8V7.3a1.8 1.8 0 0 1 1.8-1.8h4.2" />
    </>
  ),
  /** 收回主窗口 */
  'dock-in': (
    <>
      <path d="M10 14H4.5v5.5" />
      <path d="m4.5 19.5 8-8" />
      <path d="M5.5 10.5V6.3a1.8 1.8 0 0 1 1.8-1.8h10.4a1.8 1.8 0 0 1 1.8 1.8v10.4a1.8 1.8 0 0 1-1.8 1.8h-4.2" />
    </>
  ),
  /** 固定到屏幕（图钉） */
  'pin-screen': (
    <>
      <path d="M12 17v4.5" />
      <path d="M8.5 4.5h7l-1.2 5.2 2.7 2.8v1.5H7v-1.5l2.7-2.8z" />
    </>
  ),
  /** 吸附到主窗口左边缘 */
  'snap-left': (
    <>
      <rect x="3.5" y="4.5" width="17" height="15" rx="2" />
      <path d="M9.5 4.5v15" />
      <path d="M6.5 9.5v5" />
    </>
  ),
  /** 吸附到主窗口右边缘 */
  'snap-right': (
    <>
      <rect x="3.5" y="4.5" width="17" height="15" rx="2" />
      <path d="M14.5 4.5v15" />
      <path d="M17.5 9.5v5" />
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
