/**
 * 阅读器顶部工具栏：返回、书名/章节、快捷划词提示与右侧功能开关。
 */
import type { ShortcutAction } from '@core/shortcuts'
import { Icon } from '../Icon'

interface ReaderTopBarProps {
  title: string
  chapter: string
  backLabel?: string
  modifierLabel: string
  paragraphSelection: boolean
  sentenceActionLabel?: string
  clickHint?: string
  showSearch: boolean
  showNotes: boolean
  showToc: boolean
  showSettings: boolean
  highlightCount: number
  bookmarkCount: number
  canHistoryBack?: boolean
  canHistoryForward?: boolean
  historyBackLabel?: string
  historyForwardLabel?: string
  isFullScreen?: boolean
  withKey: (text: string, action: ShortcutAction) => string
  onBack: () => void
  onHistoryBack?: () => void
  onHistoryForward?: () => void
  onToggleFullScreen?: () => void
  onTogglePanel: (panel: 'search' | 'notes' | 'toc' | 'settings') => void
  onOpenSettings: () => void
}

export default function ReaderTopBar({
  title,
  chapter,
  backLabel,
  modifierLabel,
  paragraphSelection,
  sentenceActionLabel = '选整句',
  clickHint = '点击出菜单',
  showSearch,
  showNotes,
  showToc,
  showSettings,
  highlightCount,
  bookmarkCount,
  canHistoryBack = false,
  canHistoryForward = false,
  historyBackLabel,
  historyForwardLabel,
  isFullScreen = false,
  withKey,
  onBack,
  onHistoryBack,
  onHistoryForward,
  onToggleFullScreen,
  onTogglePanel,
  onOpenSettings
}: ReaderTopBarProps): React.JSX.Element {
  return (
    <header className="reader__bar">
      <button
        className="btn btn--ghost btn--small reader__back"
        onClick={onBack}
        title={withKey(backLabel ?? '返回书库', 'escape')}
      >
        <Icon name="arrow-left" size={15} />
        {backLabel ?? '书库'}
      </button>
      {(canHistoryBack || canHistoryForward) && (
        <div className="reader__nav-history" role="group" aria-label="跳转位置历史">
          <button
            type="button"
            className="btn btn--ghost btn--small reader__nav-btn"
            disabled={!canHistoryBack}
            onClick={onHistoryBack}
            title={
              historyBackLabel
                ? `返回「${historyBackLabel}」（Alt + ←）`
                : '返回跳转前位置（Alt + ←）'
            }
            aria-label="返回跳转前位置"
          >
            <Icon name="chevron-left" size={14} />
          </button>
          <button
            type="button"
            className="btn btn--ghost btn--small reader__nav-btn"
            disabled={!canHistoryForward}
            onClick={onHistoryForward}
            title={
              historyForwardLabel
                ? `前进到「${historyForwardLabel}」（Alt + →）`
                : '前进到下一跳位置（Alt + →）'
            }
            aria-label="前进到下一跳位置"
          >
            <Icon name="chevron-right" size={14} />
          </button>
        </div>
      )}
      <div className="reader__heading">
        <span className="reader__title" title={title}>
          {title || '未命名'}
        </span>
        {chapter && (
          <span className="reader__chapter" title={chapter}>
            {chapter}
          </span>
        )}
      </div>
      <span className="reader__hint">
        悬停选词 · <kbd>{modifierLabel}</kbd> {sentenceActionLabel}
        {paragraphSelection && (
          <>
            {' · '}
            <kbd>Ctrl+Shift</kbd> 选整段
          </>
        )}
        {' · '}
        {clickHint}
      </span>
      <div className="reader__actions">
        <button
          className={`btn btn--ghost btn--small${showSearch ? ' is-active' : ''}`}
          onClick={() => onTogglePanel('search')}
          title={withKey('全文搜索', 'search')}
        >
          <Icon name="search" size={14} />
          搜索
        </button>
        <button
          className={`btn btn--ghost btn--small${showNotes ? ' is-active' : ''}`}
          onClick={() => onTogglePanel('notes')}
          title="高亮"
        >
          <Icon name="note" size={14} />
          高亮
          {highlightCount > 0 && <span className="reader__badge">{highlightCount}</span>}
        </button>
        <button
          className={`btn btn--ghost btn--small${showToc ? ' is-active' : ''}`}
          onClick={() => onTogglePanel('toc')}
          title={`目录与书签 · ${withKey('加 / 取消书签', 'bookmark')}`}
        >
          <Icon name="book" size={14} />
          目录
          {bookmarkCount > 0 && <span className="reader__badge">{bookmarkCount}</span>}
        </button>
        <button
          className={`btn btn--ghost btn--small${showSettings ? ' is-active' : ''}`}
          onClick={() => onTogglePanel('settings')}
          title="排版"
        >
          <Icon name="settings" size={14} />
          排版
        </button>
        {onToggleFullScreen && (
          <button
            type="button"
            className={`btn btn--ghost btn--small${isFullScreen ? ' is-active' : ''}`}
            onClick={onToggleFullScreen}
            title={isFullScreen ? '退出全屏（F11 / Esc）' : '全屏沉浸阅读（F11）'}
          >
            {isFullScreen ? '退出全屏' : '全屏'}
          </button>
        )}
        <button
          className="btn btn--ghost btn--small"
          onClick={onOpenSettings}
          title="设置（Ctrl + ,）"
        >
          <Icon name="sparkles" size={14} />
          设置
        </button>
      </div>
    </header>
  )
}
