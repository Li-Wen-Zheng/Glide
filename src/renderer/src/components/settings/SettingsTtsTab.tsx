/**
 * 设置页 · 朗读（TTS）标签页。
 */
import { useEffect, useRef, useState } from 'react'
import type { ReviewAutoPlayMode, TtsCacheInfo, TtsConfig, TtsTestResult } from '@core/types'
import { DEFAULT_TTS_CACHE_MAX_MB, TTS_CACHE_LIMIT_OPTIONS_MB } from '@core/types'
import {
  setAppearanceDictAutoPlay,
  setAppearanceReviewAutoPlay,
  useAppearance
} from '../../lib/appearance'
import { createManagedAudioSource, disposeAudioElement } from '../../lib/tts-audio'
import type { Shell } from '../../platform'
import { Icon } from '../Icon'
import { formatBytes, formatCacheLimit, SettingsLoadingHint, withTimeout } from './SettingsShared'

interface SettingsTtsTabProps {
  shell: Shell
  loading: boolean
  ttsConfig: TtsConfig | null
  setTtsConfig: (next: TtsConfig | null) => void
  ttsError: string | null
  setTtsError: (next: string | null) => void
  ttsCache: TtsCacheInfo
  setTtsCache: (next: TtsCacheInfo) => void
}

export default function SettingsTtsTab({
  shell,
  loading,
  ttsConfig,
  setTtsConfig,
  ttsError,
  setTtsError,
  ttsCache,
  setTtsCache
}: SettingsTtsTabProps): React.JSX.Element {
  const appearance = useAppearance()
  const [ttsBusy, setTtsBusy] = useState(false)
  const [ttsResult, setTtsResult] = useState<TtsTestResult | null>(null)
  const [ttsAutoError, setTtsAutoError] = useState<string | null>(null)
  const [previewing, setPreviewing] = useState<string | null>(null)
  const [previewLoading, setPreviewLoading] = useState(false)
  const previewSeqRef = useRef(0)
  const previewAudioRef = useRef<HTMLAudioElement | null>(null)
  const previewAudioRevokeRef = useRef<(() => void) | null>(null)

  useEffect(
    () => () => {
      disposeAudioElement(previewAudioRef.current, previewAudioRevokeRef)
    },
    []
  )

  const patchTts = async (patch: Partial<TtsConfig>): Promise<void> => {
    setTtsResult(null)
    try {
      setTtsConfig(await window.api.tts.saveConfig(patch))
      if (patch.cacheMaxMb !== undefined) {
        setTtsCache(await window.api.tts.cache().catch(() => ttsCache))
      }
    } catch (e) {
      setTtsResult({
        ok: false,
        engine: ttsConfig?.engine ?? 'edge',
        message: e instanceof Error ? e.message : String(e)
      })
    }
  }

  const testTts = async (): Promise<void> => {
    setTtsBusy(true)
    setTtsResult(null)
    try {
      setTtsResult(await window.api.tts.test())
    } catch (e) {
      setTtsResult({
        ok: false,
        engine: ttsConfig?.engine ?? 'edge',
        message: e instanceof Error ? e.message : String(e)
      })
    } finally {
      setTtsBusy(false)
    }
  }

  const previewVoice = async (voice: string): Promise<void> => {
    if (!window.api.tts?.preview) {
      setTtsResult({
        ok: false,
        engine: ttsConfig?.engine ?? 'edge',
        message: '当前版本没有试听接口：请完全退出应用再打开'
      })
      return
    }
    const audio = previewAudioRef.current ?? new Audio()
    previewAudioRef.current = audio
    audio.onended = () => {
      setPreviewing(null)
      setPreviewLoading(false)
    }
    audio.onerror = () => {
      setPreviewing(null)
      setPreviewLoading(false)
      setTtsResult({ ok: false, engine: ttsConfig?.engine ?? 'edge', message: '试听音频播放失败' })
    }
    if (previewing === voice) {
      previewSeqRef.current += 1
      disposeAudioElement(audio, previewAudioRevokeRef)
      setPreviewing(null)
      setPreviewLoading(false)
      return
    }
    const seq = ++previewSeqRef.current
    disposeAudioElement(audio, previewAudioRevokeRef)
    setPreviewing(voice)
    setPreviewLoading(true)
    try {
      const result = await window.api.tts.preview(voice)
      if (seq !== previewSeqRef.current) return
      const media = result.ok ? createManagedAudioSource(result, 'audio/mpeg') : null
      if (!result.ok || !media) {
        setPreviewing(null)
        setTtsResult({
          ok: false,
          engine: ttsConfig?.engine ?? 'edge',
          message: result.message ?? '试听失败'
        })
        return
      }
      previewAudioRevokeRef.current = media.revoke
      audio.src = media.src
      await audio.play()
    } catch (e) {
      if (seq !== previewSeqRef.current) return
      setPreviewing(null)
      setTtsResult({
        ok: false,
        engine: ttsConfig?.engine ?? 'edge',
        message: e instanceof Error ? e.message : String(e)
      })
    } finally {
      if (seq === previewSeqRef.current) setPreviewLoading(false)
    }
  }

  const clearTtsCache = async (): Promise<void> => {
    try {
      setTtsCache(await window.api.tts.clearCache())
    } catch {
      // 清缓存失败不打扰用户
    }
  }

  const reloadTts = async (): Promise<void> => {
    setTtsError(null)
    try {
      if (!window.api.tts) throw new Error('当前版本没有朗读接口：请完全退出应用再打开')
      setTtsConfig(await withTimeout(window.api.tts.getConfig(), 4000))
      setTtsCache(await window.api.tts.cache().catch(() => ({ files: 0, bytes: 0 })))
    } catch (e) {
      setTtsError(e instanceof Error ? e.message : String(e))
    }
  }

  const changeDictAutoPlay = async (enabled: boolean): Promise<void> => {
    setTtsAutoError(null)
    try {
      await setAppearanceDictAutoPlay(enabled)
    } catch {
      setTtsAutoError('没能保存查词自动发音设置，已恢复上一个选择。')
    }
  }

  const changeReviewAutoPlay = async (mode: ReviewAutoPlayMode): Promise<void> => {
    setTtsAutoError(null)
    try {
      await setAppearanceReviewAutoPlay(mode)
    } catch {
      setTtsAutoError('没能保存复习自动发音设置，已恢复上一个选择。')
    }
  }

  if (!loading && !ttsConfig) {
    return (
      <section className="settings-section">
        <h3 className="settings-section__title">
          <Icon name="speaker" size={13} />
          朗读
        </h3>
        <div className="notice notice--bad" role="alert">
          朗读配置读取失败{ttsError ? `：${ttsError}` : '：主进程没有响应'}。
          <br />
          如果是刚更新过版本，请<strong>完全退出应用</strong>再打开（主进程不会热更新）。
        </div>
        <div className="modal__actions">
          <button className="btn btn--small" onClick={() => void reloadTts()}>
            重试
          </button>
        </div>
      </section>
    )
  }

  return (
    <>
      <section className="settings-section" id="settings-sec-tts-engine">
        <h3 className="settings-section__title">
          <Icon name="speaker" size={13} />
          朗读引擎
        </h3>
        {loading || !ttsConfig ? (
          <SettingsLoadingHint text="读取配置…" />
        ) : (
          <>
            {shell !== 'electron' && (
              <div className="notice notice--info" role="status">
                Edge 只在桌面版可用；手机和浏览器会用系统语音朗读。
              </div>
            )}
            <div className="settings-modifiers">
              <button
                className={`btn btn--small${ttsConfig.engine === 'edge' ? ' is-active' : ''}`}
                onClick={() => void patchTts({ engine: 'edge' })}
              >
                Edge（免费）
              </button>
            </div>
            <p className="field__hint">
              <strong>Edge</strong>：就是 Edge 浏览器「大声朗读」用的那批神经网络音色，免 Key、
              免费用，听感接近真人。代价是要联网，而且是
              <strong>非官方接口</strong>（微软没给商用授权）：自己用没问题。
              <br />
              词朗读带时间戳高亮，朗读结果会缓存在本地，第二次不用重新合成。
            </p>
          </>
        )}
      </section>

      <section className="settings-section" id="settings-sec-tts-voice">
        <h3 className="settings-section__title">
          <Icon name="sparkles" size={13} />
          音色与语速
        </h3>
        {loading || !ttsConfig ? (
          <SettingsLoadingHint text="读取配置…" />
        ) : (
          <>
            <div className="field">
              <span className="field__label">音色</span>
              <div className="settings-row">
                <select
                  className="field__input"
                  value={ttsConfig.voice}
                  onChange={(e) => void patchTts({ voice: e.target.value })}
                >
                  <option value="en-US-AvaMultilingualNeural">美音 · Ava（女）</option>
                  <option value="en-US-AndrewMultilingualNeural">美音 · Andrew（男）</option>
                  <option value="en-GB-SoniaNeural">英音 · Sonia（女）</option>
                  <option value="en-GB-RyanNeural">英音 · Ryan（男）</option>
                </select>
                <button
                  type="button"
                  className="btn btn--small btn--ghost"
                  disabled={previewLoading}
                  onClick={() => void previewVoice(ttsConfig.voice)}
                  title="用这个音色读一句样例"
                >
                  {previewLoading ? (
                    <span className="spinner" aria-hidden="true" />
                  ) : (
                    <Icon name={previewing ? 'stop' : 'speaker'} size={12} />
                  )}
                  {previewLoading ? '合成中…' : previewing ? '停止' : '试听'}
                </button>
              </div>
              <span className="field__hint">
                Edge 的音色都是英音、美音，读英文书最自然；读中文书会带口音。
                <br />
                点「试听」会用当前音色读一句样例（不进缓存，也不改你的朗读设置）。
              </span>
            </div>

            <div className="field">
              <span className="field__label">语速</span>
              <div className="settings-modifiers">
                {[
                  { value: 0.9, label: '慢一点' },
                  { value: 1, label: '正常' },
                  { value: 1.1, label: '快一点' }
                ].map((item) => (
                  <button
                    key={item.value}
                    className={`btn btn--small${
                      Math.abs(ttsConfig.rate - item.value) < 0.001 ? ' is-active' : ''
                    }`}
                    onClick={() => void patchTts({ rate: item.value })}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
              <span className="field__hint">
                单词会再自动慢一点（0.82 倍），句子按这里的倍率读；改完立即生效。
              </span>
            </div>

            <div className="field" data-setting="ttsCacheMaxMb">
              <span className="field__label">缓存上限</span>
              <div className="settings-modifiers" role="group" aria-label="朗读音频缓存上限">
                {TTS_CACHE_LIMIT_OPTIONS_MB.map((mb) => {
                  const active = (ttsConfig.cacheMaxMb ?? DEFAULT_TTS_CACHE_MAX_MB) === mb
                  return (
                    <button
                      key={mb}
                      type="button"
                      className={`btn btn--small${active ? ' is-active' : ''}`}
                      data-cache-limit-mb={mb}
                      aria-pressed={active}
                      onClick={() => void patchTts({ cacheMaxMb: mb })}
                    >
                      {formatCacheLimit(mb)}
                    </button>
                  )
                })}
              </div>
              <span className="field__hint">
                默认 500 MB；调小上限后会自动清理最久未播放的缓存文件。
              </span>
            </div>

            <div className="modal__actions">
              <button className="btn btn--small" onClick={() => void testTts()} disabled={ttsBusy}>
                {ttsBusy ? '测试中…' : '测试发音'}
              </button>
              <button className="btn btn--small btn--ghost" onClick={() => void clearTtsCache()}>
                清空缓存（{ttsCache.files} 个 · {formatBytes(ttsCache.bytes)}）
              </button>
            </div>
            {ttsResult && (
              <p className={`settings-test-result${ttsResult.ok ? ' is-ok' : ' is-bad'}`}>
                {ttsResult.message}
              </p>
            )}
            <p className="field__hint">
              缓存按「引擎 + 音色 + 语速 + 文本」存本地 mp3 / wav，当前上限{' '}
              {formatCacheLimit(ttsConfig.cacheMaxMb ?? DEFAULT_TTS_CACHE_MAX_MB)}，最久没播过的先删。
            </p>
          </>
        )}
      </section>

      <section className="settings-section" id="settings-sec-tts-auto">
        <h3 className="settings-section__title">
          <Icon name="speaker" size={13} />
          自动发音
        </h3>
        <p className="settings-hint">
          默认开启「查完词自动读」以及「进入新复习卡默认读原句」；复习卡读音支持在原句、单词、关闭三档间切换，选中后立即保存。
        </p>

        <div className="field" data-setting="dictAutoPlay">
          <span className="field__label">查完词自动读音</span>
          <div className="settings-modifiers" role="group" aria-label="查完词自动读音">
            {[true, false].map((enabled) => (
              <button
                key={String(enabled)}
                type="button"
                className={`btn btn--small${appearance.dictAutoPlay === enabled ? ' is-active' : ''}`}
                data-dict-auto-play={String(enabled)}
                aria-pressed={appearance.dictAutoPlay === enabled}
                onClick={() => void changeDictAutoPlay(enabled)}
              >
                {enabled ? '开' : '关'}
              </button>
            ))}
          </div>
          <span className="field__hint">
            阅读划词打开释义卡片并完成查词后自动朗读当前单词；如语音暂不可用，静默跳过不报错。
          </span>
        </div>

        <div className="field" data-setting="reviewAutoPlay">
          <span className="field__label">进入新复习卡默认读音</span>
          <div className="settings-modifiers" role="group" aria-label="进入新复习卡默认读音">
            {(
              [
                { value: 'sentence', label: '读原句（默认）' },
                { value: 'word', label: '读单词' },
                { value: 'off', label: '关闭' }
              ] as const
            ).map((opt) => (
              <button
                key={opt.value}
                type="button"
                className={`btn btn--small${appearance.reviewAutoPlay === opt.value ? ' is-active' : ''}`}
                data-review-auto-play={opt.value}
                aria-pressed={appearance.reviewAutoPlay === opt.value}
                onClick={() => void changeReviewAutoPlay(opt.value)}
              >
                {opt.label}
              </button>
            ))}
          </div>
          <span className="field__hint">
            读原句（默认）：进入新卡时自动朗读原句，纯裸词卡回落朗读单词；读单词：自动朗读单词 / 词组；关闭：仅按键或点喇叭时朗读。复习页顶栏也可随时切换。
          </span>
        </div>

        {ttsAutoError && (
          <div className="notice notice--bad" role="alert">
            {ttsAutoError}
          </div>
        )}
      </section>
    </>
  )
}
