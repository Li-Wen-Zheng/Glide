import { useEffect, useState } from 'react'
import type { DictAudioMode, DictAudioStats, DictStats } from '@core/types'
import { Icon } from './Icon'

/**
 * 设置页「离线词库与词包」。
 *
 * 只读展示词库 / 词包版本与体积，并提供发音模式三档：
 *   - 包优先：命中离线 Opus（~20ms、断网可用），缺词回退 TTS（默认）
 *   - 仅包：只认词包，缺词提示「未收录」，不联网、不花钱
 *   - 仅 TTS：跳过词包，始终走 Edge TTS
 *
 * 数据来自主进程 dict 服务；浏览器版两者都 available:false，只显示一句说明。
 */

const MODE_LABEL: Record<DictAudioMode, string> = {
  'pack-first': '包优先',
  'pack-only': '仅词包',
  'tts-only': '仅 TTS'
}

const MODE_HINT: Record<DictAudioMode, string> = {
  'pack-first': '先查离线词包，没有就用 Edge TTS 合成（推荐）',
  'pack-only': '只播词包里的词；没收录就提示，不联网、不产生费用',
  'tts-only': '不用词包，所有单词都走朗读引擎合成'
}

const MB = 1024 * 1024

export default function DictAssetsPanel(): React.JSX.Element {
  const [dict, setDict] = useState<DictStats | null>(null)
  const [pack, setPack] = useState<DictAudioStats | null>(null)
  const [mode, setMode] = useState<DictAudioMode>('pack-first')
  const [license, setLicense] = useState('')
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let alive = true
    const api = window.api?.dict
    if (!api) {
      setLoading(false)
      return
    }
    void Promise.all([
      api.stats().catch(() => null),
      api.audioStats().catch(() => null),
      api.getAudioPref().catch(() => 'pack-first' as DictAudioMode)
    ]).then(([dictStats, audioStats, pref]) => {
      if (!alive) return
      setDict(dictStats)
      setPack(audioStats)
      setMode(pref)
      setLoading(false)
    })
    // 许可全文只在用户展开时才读，避免设置页一开就多读一次文件
    return () => {
      alive = false
    }
  }, [])

  const pickMode = (next: DictAudioMode): void => {
    setMode(next)
    void window.api?.dict.setAudioPref(next).catch(() => undefined)
  }

  const openLicense = (): void => {
    if (license) return
    void window.api?.dict
      .audioLicense()
      .then((text) => setLicense(text || '（词包 LICENSE 不存在）'))
      .catch(() => setLicense('（读取失败）'))
  }

  if (loading) {
    return (
      <section className="settings-section" id="settings-sec-dict-pack">
        <h3 className="settings-section__title">
          <Icon name="book" size={13} />
          离线词库与词包
        </h3>
        <p className="field__hint">读取中…</p>
      </section>
    )
  }

  if (!dict?.available) {
    return (
      <section className="settings-section" id="settings-sec-dict-pack">
        <h3 className="settings-section__title">
          <Icon name="book" size={13} />
          离线词库与词包
        </h3>
        <p className="field__hint">{dict?.error ?? '当前环境没有本地词库（浏览器预览）。'}</p>
      </section>
    )
  }

  return (
    <section className="settings-section" id="settings-sec-dict-pack">
      <h3 className="settings-section__title">
        <Icon name="book" size={13} />
        离线词库与词包
      </h3>

      <div className="settings-row">
        <span className="field__label">词库</span>
        <span>
          {dict.version ?? '未知版本'} · {dict.entries.toLocaleString('zh-CN')} 词条 /{' '}
          {dict.forms.toLocaleString('zh-CN')} 词形
        </span>
      </div>

      <div className="settings-row">
        <span className="field__label">发音词包</span>
        <span>
          {pack?.available
            ? `${pack.version ?? '未知版本'} · ${pack.words.toLocaleString('zh-CN')} 词 · ${(pack.bytes / MB).toFixed(1)} MB · ${pack.engine ?? pack.voice ?? '离线词包'}`
            : '未安装（单词发音会走朗读引擎）'}
        </span>
      </div>

      <div className="field">
        <span className="field__label">发音模式</span>
        <div className="settings-modifiers">
          {(['pack-first', 'pack-only', 'tts-only'] as const).map((item) => (
            <button
              key={item}
              className={`btn btn--small${mode === item ? ' is-active' : ''}`}
              onClick={() => pickMode(item)}
            >
              {MODE_LABEL[item]}
            </button>
          ))}
        </div>
        <p className="field__hint">
          {MODE_HINT[mode]}
          <br />
          {pack?.engine ? `当前词包由 ${pack.engine} 预生成` : '词包为预生成的离线音频'}
          （Opus 24kbps），命中约 20ms、断网可用；
          TTS 更自然但每次要联网合成，Edge 档还没有商用授权。
        </p>
      </div>

      {pack?.available && (
        <details
          className="settings-details"
          onToggle={(event) => {
            if ((event.currentTarget as HTMLDetailsElement).open) openLicense()
          }}
        >
          <summary>词包许可与来源</summary>
          <pre className="settings-license">{license || '读取中…'}</pre>
        </details>
      )}
    </section>
  )
}
