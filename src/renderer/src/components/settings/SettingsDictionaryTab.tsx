/**
 * 设置页 · 词典配置（快捷查词、放置查词与离线词库/词包）标签页。
 */
import { useState } from 'react'
import type { InteractionSettings } from '@core/types'
import type { Shell } from '../../platform'
import DictAssetsPanel from '../DictAssetsPanel'
import { Icon } from '../Icon'
import { SettingsLoadingHint } from './SettingsShared'

interface SettingsDictionaryTabProps {
  shell: Shell
  loading: boolean
  interaction: InteractionSettings
  setInteraction: (next: InteractionSettings) => void
}

export default function SettingsDictionaryTab({
  shell,
  loading,
  interaction,
  setInteraction
}: SettingsDictionaryTabProps): React.JSX.Element {
  const [error, setError] = useState<string | null>(null)

  const saveInteractionNext = async (next: InteractionSettings): Promise<void> => {
    const prev = interaction
    setError(null)
    setInteraction(next)
    try {
      const saved = await window.api.settings.saveInteraction(next)
      setInteraction(saved)
    } catch {
      setInteraction(prev)
      setError('没能保存词典查词设置，已恢复上一个选择。')
    }
  }

  return (
    <>
      <section className="settings-section" id="settings-sec-dict-lookup">
        <h3 className="settings-section__title">
          <Icon name="dict" size={13} />
          快捷查词与放置查词
        </h3>

        {loading ? (
          <SettingsLoadingHint text="读取中…" />
        ) : shell === 'electron' ? (
          <>
            <div className="field" data-setting="quickClickLookup">
              <span className="field__label">快捷查词（左键点词直接查）</span>
              <div className="settings-modifiers" role="group" aria-label="快捷查词">
                {[true, false].map((enabled) => (
                  <button
                    key={String(enabled)}
                    type="button"
                    className={`btn btn--small${interaction.quickClickLookup === enabled ? ' is-active' : ''}`}
                    data-quick-click-lookup={String(enabled)}
                    aria-pressed={interaction.quickClickLookup === enabled}
                    onClick={() => void saveInteractionNext({ ...interaction, quickClickLookup: enabled })}
                  >
                    {enabled ? '开' : '关'}
                  </button>
                ))}
              </div>
              <span className="field__hint">
                默认开启。鼠标左键点击英文单词直接打开词典查询，不再先弹划词菜单。
                <br />
                需要高亮、复制、朗读或加入复习时，可对单词<strong>右键点击</strong>或<strong>拖拽划词</strong>打开完整菜单；按住整句快捷键（默认 Shift）+ 左键仍优先翻译句子。
              </span>
            </div>

            <div className="field" data-setting="hoverLookup">
              <span className="field__label">放置查词（鼠标悬停自动查词）</span>
              <div className="settings-modifiers" role="group" aria-label="放置查词">
                {[true, false].map((enabled) => (
                  <button
                    key={String(enabled)}
                    type="button"
                    className={`btn btn--small${interaction.hoverLookup === enabled ? ' is-active' : ''}`}
                    data-hover-lookup={String(enabled)}
                    aria-pressed={interaction.hoverLookup === enabled}
                    onClick={() => void saveInteractionNext({ ...interaction, hoverLookup: enabled })}
                  >
                    {enabled ? '开' : '关'}
                  </button>
                ))}
              </div>
              <span className="field__hint">
                默认关闭。开启后，鼠标指针移动到英文单词上停顿约 0.25 秒即可自动查词；
                弹窗固定出现在阅读器<strong>右侧分栏</strong>，正文会自动让出宽度，绝不遮挡阅读内容。
              </span>
            </div>

            {error && (
              <div className="notice notice--bad" role="alert">
                {error}
              </div>
            )}
          </>
        ) : (
          <p className="field__hint">
            快捷查词与鼠标放置查词依赖本地词库与桌面指针事件，目前在 Windows 桌面版可用。
          </p>
        )}
      </section>

      <DictAssetsPanel />
    </>
  )
}
