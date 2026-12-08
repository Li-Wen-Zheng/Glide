import { Icon } from './Icon'
import type { TtsSlotPhase } from '../lib/use-tts-slot'

interface SoundButtonProps {
  /** 「单词」/「整句」：写进 aria-label */
  kind: string
  phase: TtsSlotPhase
  /** 可选可见文字标签（如「单词读音」「句子读音」），传入时渲染为带文本的胶囊按钮 */
  label?: string
  /** 按钮上的快捷键（W / S）；卡片库没有快捷键，传 null 就不写 title 后缀 */
  shortcut?: string | null
  /**
   * 按钮根类名。默认是复习卡的 `.review-card__sound`；
   * 查词面板传 `.dict-panel__sound`，加载环按 `<根类名>-ring` 跟着换。
   */
  className?: string
  onClick: () => void
}

/**
 * 喇叭按钮：一个组件覆盖 idle / loading / playing / paused / error 五态。
 *
 * 点完主动 blur——复习页是键盘页，焦点停在喇叭上会让空格变成「再点一次喇叭」；
 * 查词面板里也避免焦点环留在按钮上。复习卡、全部卡片与查词面板共用这一份，
 * 避免三处状态样式漂移。
 */
export default function SoundButton({
  kind,
  phase,
  label: textLabel,
  shortcut = null,
  className = 'review-card__sound',
  onClick
}: SoundButtonProps): React.JSX.Element {
  const label =
    phase === 'loading'
      ? `正在合成${kind}发音`
      : phase === 'playing'
        ? `暂停${kind}发音`
        : `朗读${kind}发音`
  const classes = [
    className,
    textLabel ? `${className}--labeled` : '',
    !textLabel && shortcut ? `${className}--with-key` : ''
  ]
    .filter(Boolean)
    .join(' ')
  return (
    <button
      type="button"
      className={classes}
      data-audio-state={phase}
      aria-label={label}
      aria-pressed={phase === 'playing'}
      title={shortcut ? `${label}（${shortcut}）` : label}
      onClick={(event) => {
        event.currentTarget.blur()
        onClick()
      }}
    >
      {phase === 'loading' ? (
        <span className={`${className}-ring`} aria-hidden="true" />
      ) : (
        <Icon name={phase === 'playing' ? 'pause' : 'speaker'} size={15} />
      )}
      {textLabel && <span className={`${className}-label`}>{textLabel}</span>}
      {shortcut && (
        <kbd className={`${className}-key`} aria-hidden="true">
          {shortcut}
        </kbd>
      )}
    </button>
  )
}
