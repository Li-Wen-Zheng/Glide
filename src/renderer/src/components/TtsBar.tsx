import { Icon } from './Icon'
import '../styles/tts-bar.css'

export type TtsPhase = 'synth' | 'playing' | 'paused'

interface TtsBarProps {
  phase: TtsPhase
  /** 当前词下标（0 起，-1 表示没有逐词时间轴） */
  wordIndex: number
  wordCount: number
  /** edge = 逐词；azure = 整句 */
  engine: 'edge' | 'azure' | null
  /** 播放中点击 = 暂停；暂停中点击 = 继续 */
  onToggle: () => void
  onStop: () => void
}

/**
 * 朗读播放条：浮在阅读页底部、底栏上方的一条小药丸。
 *
 * 纯展示组件——音频元素由 Reader 持有，Esc 也由 Reader 处理，
 * 这里只把 phase / 进度翻译成文字和两个按钮，改朗读引擎时不用动这份界面。
 */
export function TtsBar({
  phase,
  wordIndex,
  wordCount,
  engine,
  onToggle,
  onStop
}: TtsBarProps): React.JSX.Element {
  const active = phase !== 'synth'
  // 只有 edge 有逐词时间轴；wordIndex 为 -1 说明时间轴没拿到，退回整句文案
  const wordMode = engine === 'edge' && wordCount > 0 && wordIndex >= 0
  const label = phase === 'paused' ? '已暂停' : '朗读中'

  const renderText = (): React.JSX.Element => {
    if (phase === 'synth') return <>合成中…</>
    if (!wordMode) return <>{`${label} · 整句`}</>
    return (
      <>
        {label} · <b>{wordIndex + 1}</b> / {wordCount} 词
      </>
    )
  }

  return (
    <div className="tts-bar" role="status" aria-live="polite">
      <span className="tts-bar__text">{renderText()}</span>
      {active && (
        <button
          type="button"
          className="btn btn--ghost btn--icon tts-bar__btn"
          onClick={onToggle}
          aria-label={phase === 'paused' ? '继续朗读' : '暂停朗读'}
          title={phase === 'paused' ? '继续' : '暂停'}
        >
          <Icon name={phase === 'paused' ? 'play' : 'pause'} />
        </button>
      )}
      <button
        type="button"
        className="btn btn--ghost btn--icon tts-bar__btn"
        onClick={onStop}
        aria-label="停止朗读"
        title="停止"
      >
        <Icon name="stop" />
      </button>
    </div>
  )
}
