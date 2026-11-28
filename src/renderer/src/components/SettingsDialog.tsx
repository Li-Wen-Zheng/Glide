import { useEffect, useState } from 'react'
import type { AiConfig, AiTestResult } from '@core/types'

interface SettingsDialogProps {
  onClose: () => void
  /** 保存成功后回调，用于让上层刷新"是否已配置"之类的状态 */
  onSaved?: (config: AiConfig) => void
}

export default function SettingsDialog({ onClose, onSaved }: SettingsDialogProps): React.JSX.Element {
  const [baseUrl, setBaseUrl] = useState('')
  const [model, setModel] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [thinking, setThinking] = useState(false)
  const [hasKey, setHasKey] = useState(false)
  const [dataDir, setDataDir] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [result, setResult] = useState<AiTestResult | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    void (async () => {
      try {
        const [config, dir] = await Promise.all([
          window.api.ai.getConfig(),
          window.api.app.getDataDir()
        ])
        setBaseUrl(config.baseUrl)
        setModel(config.model)
        setThinking(config.thinking)
        setHasKey(config.hasKey)
        setDataDir(dir)
      } catch (e) {
        setError(String(e))
      } finally {
        setLoading(false)
      }
    })()
  }, [])

  const save = async (): Promise<AiConfig | null> => {
    setSaving(true)
    setError(null)
    try {
      const config = await window.api.ai.saveConfig({
        baseUrl,
        model,
        thinking,
        // 留空表示不改动已保存的 Key（界面上永远不回显明文）
        apiKey: apiKey.trim() ? apiKey.trim() : undefined
      })
      setHasKey(config.hasKey)
      setApiKey('')
      onSaved?.(config)
      return config
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      return null
    } finally {
      setSaving(false)
    }
  }

  const test = async (): Promise<void> => {
    setTesting(true)
    setResult(null)
    try {
      await save()
      setResult(await window.api.ai.test())
    } finally {
      setTesting(false)
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <header className="modal__header">
          <h2>设置 · AI 服务</h2>
          <button className="btn btn--ghost btn--small" onClick={onClose}>
            关闭
          </button>
        </header>

        {loading ? (
          <div className="modal__body">读取配置…</div>
        ) : (
          <div className="modal__body">
            <label className="field">
              <span className="field__label">接口地址</span>
              <input
                className="field__input"
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder="https://api.deepseek.com"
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
                placeholder="deepseek-flash"
                spellCheck={false}
              />
              <span className="field__hint">当前服务商可用的模型名，例如 deepseek-flash。</span>
            </label>

            <label className="field">
              <span className="field__label">
                API Key
                {hasKey && <span className="badge">已保存</span>}
              </span>
              <input
                className="field__input"
                type="password"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder={hasKey ? '留空表示不修改' : 'sk-...'}
                spellCheck={false}
                autoComplete="off"
              />
              <span className="field__hint">
                Key 用系统加密存储（Windows DPAPI），不进数据库、不上传、不会显示明文。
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

            {result && (
              <div className={`notice ${result.ok ? 'notice--ok' : 'notice--bad'}`}>
                {result.message}
              </div>
            )}
            {error && <div className="notice notice--bad">{error}</div>}

            <div className="modal__actions">
              <button className="btn" onClick={() => void test()} disabled={testing || saving}>
                {testing ? '测试中…' : '保存并测试连接'}
              </button>
              <button className="btn btn--primary" onClick={() => void save()} disabled={saving}>
                {saving ? '保存中…' : '保存'}
              </button>
            </div>

            <p className="modal__footer-note">
              数据目录：<code>{dataDir}</code>
            </p>
          </div>
        )}
      </div>
    </div>
  )
}
