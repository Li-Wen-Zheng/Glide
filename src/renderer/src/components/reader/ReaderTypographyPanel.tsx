/**
 * 阅读器右侧排版与主题悬浮面板。
 */
import type { Dispatch, SetStateAction } from 'react'
import type { ReaderStyle } from '@core/types'
import { setAppearanceTheme } from '../../lib/appearance'
import { LATIN_FONT_OPTIONS } from '../../lib/reader-fonts'
import { FONTS, SPREAD_MODES, THEMES, TURN_MODES } from '../../lib/reader-helpers'
import { Icon } from '../Icon'

interface ReaderTypographyPanelProps {
  style: ReaderStyle
  setStyle: Dispatch<SetStateAction<ReaderStyle>>
  onClose: () => void
}

export default function ReaderTypographyPanel({
  style,
  setStyle,
  onClose
}: ReaderTypographyPanelProps): React.JSX.Element {
  return (
    <aside className="panel panel--right">
      <div className="panel__header">
        <span className="panel__heading">
          <Icon name="settings" size={14} />
          排版
        </span>
        <button className="btn btn--ghost btn--small" onClick={onClose}>
          关闭
        </button>
      </div>
      <div className="panel__body">
        <div className="setting">
          <span className="setting__label">字号</span>
          <div className="setting__control">
            <button
              className="btn btn--small"
              onClick={() =>
                setStyle((s) => ({ ...s, fontSize: Math.max(12, s.fontSize - 1) }))
              }
            >
              A−
            </button>
            <span className="setting__value">{style.fontSize}px</span>
            <button
              className="btn btn--small"
              onClick={() =>
                setStyle((s) => ({ ...s, fontSize: Math.min(32, s.fontSize + 1) }))
              }
            >
              A+
            </button>
          </div>
        </div>

        <div className="setting">
          <span className="setting__label">行距</span>
          <div className="setting__control">
            <button
              className="btn btn--small"
              aria-label="减小行距"
              onClick={() =>
                setStyle((s) => ({
                  ...s,
                  lineHeight: Math.max(1.2, Math.round((s.lineHeight - 0.1) * 10) / 10)
                }))
              }
            >
              −
            </button>
            <span className="setting__value">{style.lineHeight.toFixed(1)}</span>
            <button
              className="btn btn--small"
              aria-label="增大行距"
              onClick={() =>
                setStyle((s) => ({
                  ...s,
                  lineHeight: Math.min(2.4, Math.round((s.lineHeight + 0.1) * 10) / 10)
                }))
              }
            >
              +
            </button>
          </div>
        </div>

        <div className="setting">
          <span className="setting__label">段距</span>
          <div className="setting__control">
            <button
              className="btn btn--small"
              aria-label="减小段距"
              onClick={() =>
                setStyle((s) => ({
                  ...s,
                  paragraphSpacing: Math.max(0, Math.round((s.paragraphSpacing - 0.1) * 10) / 10)
                }))
              }
            >
              −
            </button>
            <span className="setting__value">
              {style.paragraphSpacing === 0 ? '书' : style.paragraphSpacing.toFixed(1)}
            </span>
            <button
              className="btn btn--small"
              aria-label="增大段距"
              onClick={() =>
                setStyle((s) => ({
                  ...s,
                  paragraphSpacing: Math.min(2, Math.round((s.paragraphSpacing + 0.1) * 10) / 10)
                }))
              }
            >
              +
            </button>
          </div>
        </div>

        <div className="setting">
          <span className="setting__label">中文字体</span>
          <div className="setting__control setting__control--wrap">
            {FONTS.map((font) => (
              <button
                key={font.key}
                className={`btn btn--small font-option font-option--${font.key}${style.fontFamily === font.key ? ' is-active' : ''}`}
                onClick={() => setStyle((s) => ({ ...s, fontFamily: font.key }))}
              >
                {font.label}
              </button>
            ))}
          </div>
        </div>

        <div className="setting">
          <span className="setting__label">英文字体</span>
          <div className="setting__control setting__control--wrap">
            {LATIN_FONT_OPTIONS.map((font) => (
              <button
                key={font.value}
                className={`btn btn--small font-option font-option--latin-${font.value}${style.latinFont === font.value ? ' is-active' : ''}`}
                onClick={() => setStyle((s) => ({ ...s, latinFont: font.value }))}
              >
                {font.label}
              </button>
            ))}
          </div>
        </div>

        <div className="setting">
          <span className="setting__label">主题</span>
          <div className="setting__control setting__control--wrap">
            {THEMES.map((theme) => (
              <button
                key={theme.key}
                className={`btn btn--small theme-option theme-option--${theme.key}${style.theme === theme.key ? ' is-active' : ''}`}
                onClick={() => {
                  void setAppearanceTheme(theme.key)
                  setStyle((s) => (s.theme === theme.key ? s : { ...s, theme: theme.key }))
                }}
              >
                <span className={`theme-option__swatch theme-option__swatch--${theme.key}`} />
                {theme.label}
              </button>
            ))}
          </div>
        </div>

        <div className="setting">
          <span className="setting__label">翻页方式</span>
          <div className="setting__control">
            <button
              className={`btn btn--small${style.flow === 'paginated' ? ' is-active' : ''}`}
              onClick={() => setStyle((s) => ({ ...s, flow: 'paginated' }))}
            >
              翻页
            </button>
            <button
              className={`btn btn--small${style.flow === 'scrolled' ? ' is-active' : ''}`}
              onClick={() => setStyle((s) => ({ ...s, flow: 'scrolled' }))}
            >
              滚动
            </button>
          </div>
        </div>

        <div className="setting">
          <span className="setting__label">双页显示</span>
          <div className="setting__control setting__control--wrap">
            {SPREAD_MODES.map((mode) => (
              <button
                key={mode.key}
                className={`btn btn--small${style.spread === mode.key ? ' is-active' : ''}`}
                onClick={() => setStyle((s) => ({ ...s, spread: mode.key }))}
                disabled={style.flow === 'scrolled'}
                title={mode.hint}
              >
                {mode.label}
              </button>
            ))}
          </div>
        </div>

        <div className="setting">
          <span className="setting__label">翻页动画</span>
          <div className="setting__control setting__control--wrap">
            {TURN_MODES.map((mode) => (
              <button
                key={mode.key}
                className={`btn btn--small${style.pageTurn === mode.key ? ' is-active' : ''}`}
                onClick={() => setStyle((s) => ({ ...s, pageTurn: mode.key }))}
                disabled={style.flow === 'scrolled'}
                title={mode.hint}
              >
                {mode.label}
              </button>
            ))}
          </div>
        </div>

        <div className="setting setting--stacked">
          <div className="setting__row">
            <span className="setting__label">左右翻页键</span>
            <div className="setting__control">
              <button
                className={`btn btn--small${style.pageButtons ? ' is-active' : ''}`}
                onClick={() => setStyle((s) => ({ ...s, pageButtons: !s.pageButtons }))}
                disabled={style.flow === 'scrolled'}
                title="开启后显示书页左右两侧的翻页按钮，同时禁用点击左右边缘翻页；关闭后可点击边缘翻页"
              >
                {style.pageButtons ? '开' : '关'}
              </button>
            </div>
          </div>
          <p className="setting__hint">
            {style.pageButtons
              ? '已启用翻页按钮，点击左右边缘翻页已取消'
              : '启用后将取消点击左右边缘翻页，关闭后恢复'}
          </p>
        </div>

        <div className="setting">
          <span className="setting__label">两端对齐</span>
          <div className="setting__control">
            <button
              className={`btn btn--small${style.justify ? ' is-active' : ''}`}
              onClick={() => setStyle((s) => ({ ...s, justify: !s.justify }))}
            >
              {style.justify ? '开' : '关'}
            </button>
          </div>
        </div>
      </div>
    </aside>
  )
}
