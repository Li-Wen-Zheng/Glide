/**
 * 设置页 · 模型设置（免费句子翻译 + 可选 AI 接口配置 + 非桌面端诊断日志）标签页。
 */
import { useEffect, useState } from 'react'
import type {
  AiPromptKind,
  AiPromptOverrides,
  AiTestResult,
  FreeTranslateConfig,
  FreeTranslateProvider
} from '@core/types'
import { DEFAULT_AI_BASE_URL, DEFAULT_AI_MODEL } from '@core/types'
import { AI_PROMPT_MAX_CHARS, DEFAULT_AI_SYSTEM_PROMPTS } from '@core/ai/prompt'
import type { Shell } from '../../platform'
import { clearLogs, getLogs, subscribeLogs, type LogEntry } from '../../platform/debug-log'
import { Icon } from '../Icon'
import { SettingsLoadingHint } from './SettingsShared'

interface SettingsModelTabProps {
  shell: Shell
  loading: boolean
  freeTranslate: FreeTranslateConfig
  onUpdateFreeTranslate: (patch: Partial<FreeTranslateConfig>) => Promise<void>
  translateTesting: boolean
  translateTestResult: AiTestResult | null
  translateError: string | null
  onTestFreeTranslate: () => Promise<void>
  baseUrl: string
  setBaseUrl: (val: string) => void
  model: string
  setModel: (val: string) => void
  apiKey: string
  setApiKey: (val: string) => void
  thinking: boolean
  setThinking: (val: boolean) => void
  hasKey: boolean
  saving: boolean
  testing: boolean
  result: AiTestResult | null
  error: string | null
  onSave: () => Promise<unknown>
  onTest: () => Promise<void>
  onClearKey: () => Promise<void>
  promptDrafts: AiPromptOverrides
  normalizedPrompts: AiPromptOverrides
  promptsDirty: boolean
  promptSavedNotice: string | null
  onUpdatePrompt: (kind: AiPromptKind, value: string) => void
  onResetPrompt: (kind: AiPromptKind) => void
  onSavePrompts: () => Promise<void>
}

const PROVIDER_OPTIONS: Array<{ key: FreeTranslateProvider; label: string }> = [
  { key: 'auto', label: '自动双引擎（推荐）' },
  { key: 'bing', label: '微软必应（国内）' },
  { key: 'youdao', label: '网易有道（国内）' }
]

const PROMPT_OPTIONS: Array<{
  key: AiPromptKind
  label: string
  hint: string
}> = [
  {
    key: 'explain',
    label: '整句 / 段落精读',
    hint: '划词「问 AI」或按住整句快捷键 + 左键触发。系统会自动附带原文与前后句，这里只需编写分析规则与输出格式。'
  },
  {
    key: 'word',
    label: '单词语境解释',
    hint: '查词卡片或划词「AI 词义」触发。系统会自动附带选中的单词、所在句与前后句。'
  },
  {
    key: 'backbone',
    label: '拆分句子主干',
    hint: 'AI 精读面板里点击「拆分句子主干」时触发。系统会自动附带原文与前后句。'
  }
]

export default function SettingsModelTab({
  shell,
  loading,
  freeTranslate,
  onUpdateFreeTranslate,
  translateTesting,
  translateTestResult,
  translateError,
  onTestFreeTranslate,
  baseUrl,
  setBaseUrl,
  model,
  setModel,
  apiKey,
  setApiKey,
  thinking,
  setThinking,
  hasKey,
  saving,
  testing,
  result,
  error,
  onSave,
  onTest,
  onClearKey,
  promptDrafts,
  normalizedPrompts,
  promptsDirty,
  promptSavedNotice,
  onUpdatePrompt,
  onResetPrompt,
  onSavePrompts
}: SettingsModelTabProps): React.JSX.Element {
  const [logs, setLogs] = useState<LogEntry[]>(() => getLogs())
  const [copiedLogs, setCopiedLogs] = useState(false)
  const [activePromptKind, setActivePromptKind] = useState<AiPromptKind>('explain')

  const activePromptMeta =
    PROMPT_OPTIONS.find((item) => item.key === activePromptKind) ?? PROMPT_OPTIONS[0]
  const activePromptValue = promptDrafts[activePromptKind]
  const isActivePromptCustom = Boolean(normalizedPrompts[activePromptKind])
  const isDraftDifferentFromDefault =
    activePromptValue.replace(/\r\n?/g, '\n').trim() !==
    DEFAULT_AI_SYSTEM_PROMPTS[activePromptKind].replace(/\r\n?/g, '\n').trim()

  useEffect(() => subscribeLogs(() => setLogs(getLogs())), [])

  const copyLogs = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(
        logs.map((entry) => `${new Date(entry.at).toISOString()} [${entry.level}] ${entry.text}`).join('\n')
      )
      setCopiedLogs(true)
      window.setTimeout(() => setCopiedLogs(false), 1500)
    } catch {
      // 剪贴板被拒时不打扰用户
    }
  }

  return (
    <>
      <section className="settings-section" id="settings-sec-translate">
        <h3 className="settings-section__title">
          <Icon name="sparkles" size={13} />
          免费句子翻译
          <span className="badge">免 Key · 国内直连</span>
        </h3>
        <p className="settings-hint">
          安装后即开即用，无需填写 API Key。在阅读页按住整句快捷键（默认 <b>Shift</b>）+ 鼠标左键，即可一键翻译当前句子；按住 <b>Ctrl+Shift</b> + 左键可翻译整段。
        </p>
        {loading ? (
          <SettingsLoadingHint text="读取配置…" />
        ) : (
          <>
            <div className="field" data-setting="freeTranslateEnabled">
              <span className="field__label">启用免费句子翻译</span>
              <div className="settings-modifiers" role="group" aria-label="启用免费句子翻译">
                {[true, false].map((enabled) => (
                  <button
                    key={String(enabled)}
                    type="button"
                    className={`btn btn--small${freeTranslate.enabled === enabled ? ' is-active' : ''}`}
                    data-free-translate-enabled={String(enabled)}
                    aria-pressed={freeTranslate.enabled === enabled}
                    onClick={() => void onUpdateFreeTranslate({ enabled })}
                  >
                    {enabled ? '开' : '关'}
                  </button>
                ))}
              </div>
              <span className="field__hint">
                默认开启。未配置下方自定义 AI Key 时，快捷键 + 左键自动调用国内免费翻译接口。
              </span>
            </div>

            <div className="field" data-setting="freeTranslateProvider">
              <span className="field__label">中国境内翻译源</span>
              <div className="settings-modifiers" role="group" aria-label="中国境内翻译源">
                {PROVIDER_OPTIONS.map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    className={`btn btn--small${freeTranslate.provider === item.key ? ' is-active' : ''}`}
                    data-free-translate-provider={item.key}
                    aria-pressed={freeTranslate.provider === item.key}
                    onClick={() => void onUpdateFreeTranslate({ provider: item.key })}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
              <span className="field__hint">
                自动双引擎：默认使用微软必应翻译（国内直连），失败时自动切换到网易有道翻译，译文会缓存在本地。
              </span>
            </div>

            <div className="field" data-setting="freeTranslatePreferOverAi">
              <span className="field__label">已配置 AI Key 时的快捷键行为</span>
              <div className="settings-modifiers" role="group" aria-label="已配置 AI Key 时的快捷键行为">
                {[
                  { key: false, label: '使用 AI 精读（含拆解）' },
                  { key: true, label: '仍优先免费快速翻译' }
                ].map((item) => (
                  <button
                    key={String(item.key)}
                    type="button"
                    className={`btn btn--small${freeTranslate.preferOverAi === item.key ? ' is-active' : ''}`}
                    data-free-translate-prefer={String(item.key)}
                    aria-pressed={freeTranslate.preferOverAi === item.key}
                    onClick={() => void onUpdateFreeTranslate({ preferOverAi: item.key })}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
              <span className="field__hint">
                未填 AI Key 时无论选哪项都会直接走免费句子翻译；填了 Key 后可按需决定默认行为。
              </span>
            </div>

            <div className="modal__actions">
              <button
                type="button"
                className="btn"
                onClick={() => void onTestFreeTranslate()}
                disabled={translateTesting}
              >
                {translateTesting ? '测试中…' : '测试免费翻译'}
              </button>
            </div>

            {translateTestResult && (
              <div
                className={`notice ${translateTestResult.ok ? 'notice--ok' : 'notice--bad'}`}
                role="status"
                aria-live="polite"
              >
                {translateTestResult.message}
              </div>
            )}

            {translateError && (
              <div className="notice notice--bad" role="alert">
                {translateError}
              </div>
            )}
          </>
        )}
      </section>

      <section className="settings-section" id="settings-sec-ai">
        <h3 className="settings-section__title">
          <Icon name="sparkles" size={13} />
          自定义 AI 服务
          <span className="badge">可选</span>
        </h3>
        <p className="settings-hint">
          可选项：不填写 API Key 也能直接使用上方的免费句子翻译。配置 OpenAI 兼容模型后，可解锁「AI 词义 / AI 精读（结构分析、逐词拆解、主干拆分与多轮追问）」。
        </p>
        {loading ? (
          <SettingsLoadingHint text="读取配置…" />
        ) : (
          <>
            <label className="field">
              <span className="field__label">接口地址</span>
              <input
                className="field__input"
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder={DEFAULT_AI_BASE_URL}
                spellCheck={false}
              />
              <span className="field__hint">
                填服务商给的 API 根地址即可。带不带 <code>/v1</code> 都行，程序会自己试。
              </span>
            </label>

            <label className="field">
              <span className="field__label">模型</span>
              <input
                className="field__input"
                value={model}
                onChange={(e) => setModel(e.target.value)}
                placeholder={DEFAULT_AI_MODEL}
                spellCheck={false}
              />
              <span className="field__hint">当前服务商可用的模型名，例如 hy4-flash。</span>
            </label>

            <label className="field">
              <span className="field__label">
                API Key（可选）
                {hasKey && <span className="badge">已保存</span>}
              </span>
              <input
                className="field__input"
                type="password"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder={hasKey ? '留空表示不修改' : 'sk-...（可不填）'}
                spellCheck={false}
                autoComplete="off"
              />
              <span className="field__hint">
                {shell === 'electron'
                  ? 'Key 用系统加密存储（Windows DPAPI），不进数据库、不上传、不会显示明文。'
                  : 'Key 存在浏览器本地存储里，只在这个浏览器里有效，不上传。'}
              </span>
            </label>

            <label className="field field--row">
              <input
                type="checkbox"
                checked={thinking}
                onChange={(e) => setThinking(e.target.checked)}
              />
              <span>
                让模型先思考再回答
                <span className="field__hint field__hint--inline">
                  （更慢更贵；关掉时首字快 2–3 倍。精读解释建议关闭）
                </span>
              </span>
            </label>

            <div className="modal__actions">
              {hasKey && (
                <button
                  type="button"
                  className="btn btn--ghost"
                  onClick={() => void onClearKey()}
                  disabled={saving || testing}
                >
                  清除 Key
                </button>
              )}
              <button className="btn" onClick={() => void onTest()} disabled={testing || saving}>
                {testing ? '测试中…' : '保存并测试连接'}
              </button>
              <button className="btn btn--primary" onClick={() => void onSave()} disabled={saving}>
                {saving ? '保存中…' : '保存'}
              </button>
            </div>

            {result && (
              <div
                className={`notice ${result.ok ? 'notice--ok' : 'notice--bad'}`}
                role="status"
                aria-live="polite"
              >
                {result.message}
              </div>
            )}

            {error && (
              <div className="notice notice--bad" role="alert">
                {error}
              </div>
            )}
          </>
        )}
      </section>

      <section className="settings-section" id="settings-sec-prompts">
        <div className="settings-section__head">
          <h3 className="settings-section__title">
            <Icon name="sparkles" size={13} />
            AI 精读提示词
            {isActivePromptCustom && <span className="badge">已自定义</span>}
          </h3>
        </div>
        <p className="settings-hint">
          自定义发送给 AI 模型的系统提示词（System Prompt），可按自己的阅读习惯调整讲解风格、详细程度或输出结构。修改后新的精读请求会自动按新提示词生成，不复用旧提示词缓存。
        </p>
        {loading ? (
          <SettingsLoadingHint text="读取配置…" />
        ) : (
          <>
            <div className="field" data-setting="aiPromptKind">
              <span className="field__label">选择要编辑的提示词模板</span>
              <div className="settings-modifiers" role="tablist" aria-label="AI 精读提示词模板">
                {PROMPT_OPTIONS.map((item) => {
                  const active = activePromptKind === item.key
                  const customized = Boolean(normalizedPrompts[item.key])
                  return (
                    <button
                      key={item.key}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      className={`btn btn--small settings-prompt__tab${active ? ' is-active' : ''}`}
                      data-ai-prompt-kind={item.key}
                      onClick={() => setActivePromptKind(item.key)}
                    >
                      {item.label}
                      {customized && (
                        <span
                          className="settings-prompt__dot"
                          title="已自定义"
                          aria-label="已自定义"
                        />
                      )}
                    </button>
                  )
                })}
              </div>
              <span className="field__hint">{activePromptMeta.hint}</span>
            </div>

            <label className="field" data-setting={`aiPrompt_${activePromptKind}`}>
              <span className="field__label settings-prompt__label-row">
                <span>系统提示词内容</span>
                <span className="settings-prompt__counter">
                  {activePromptValue.length} / {AI_PROMPT_MAX_CHARS}
                </span>
              </span>
              <textarea
                className="field__input settings-prompt__textarea"
                rows={12}
                maxLength={AI_PROMPT_MAX_CHARS}
                value={activePromptValue}
                onChange={(e) => onUpdatePrompt(activePromptKind, e.target.value)}
                placeholder={DEFAULT_AI_SYSTEM_PROMPTS[activePromptKind]}
                spellCheck={false}
              />
              <span className="field__hint">
                留空或恢复与默认一致时自动使用内置模板。建议保留 Markdown 列表格式（如{' '}
                <code>- **英文搭配**："中文意思"</code>），以便 AI 面板里的词条继续支持一键「+ 复习」。
              </span>
            </label>

            <div className="modal__actions">
              <button
                type="button"
                className="btn btn--ghost"
                onClick={() => onResetPrompt(activePromptKind)}
                disabled={saving || !isDraftDifferentFromDefault}
              >
                恢复默认
              </button>
              <button
                type="button"
                className="btn btn--primary"
                onClick={() => void onSavePrompts()}
                disabled={saving || !promptsDirty}
              >
                {saving ? '保存中…' : '保存提示词'}
              </button>
            </div>

            {promptSavedNotice && (
              <div className="notice notice--ok" role="status" aria-live="polite">
                {promptSavedNotice}
              </div>
            )}
          </>
        )}
      </section>

      {shell !== 'electron' && (
        <section className="settings-section" id="settings-sec-log">
          <h3 className="settings-section__title">
            <Icon name="info" size={13} />
            诊断日志
          </h3>
          <p className="field__hint">
            手机上没法连调试器，所以最近的错误记在这里。出问题时点「复制日志」发出来。
          </p>
          {logs.length ? (
            <ol className="settings-log">
              {logs
                .slice(-12)
                .reverse()
                .map((entry, index) => (
                  <li
                    key={`${entry.at}-${index}`}
                    className={`settings-log__item settings-log__item--${entry.level}`}
                  >
                    <span className="settings-log__time">
                      {new Date(entry.at).toLocaleTimeString('zh-CN', { hour12: false })}
                    </span>
                    {entry.text}
                  </li>
                ))}
            </ol>
          ) : (
            <p className="field__hint">暂时没有问题记录。</p>
          )}
          <div className="modal__actions">
            <button
              className="btn btn--small"
              disabled={!logs.length}
              onClick={() => void copyLogs()}
            >
              {copiedLogs ? '已复制' : '复制日志'}
            </button>
            <button
              className="btn btn--small"
              disabled={!logs.length}
              onClick={() => clearLogs()}
            >
              清空
            </button>
          </div>
        </section>
      )}
    </>
  )
}
