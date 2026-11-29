import { useEffect, useRef, useState } from 'react'
import type {
  AiConfig,
  AiTestResult,
  DictInfo,
  DictProgress,
  InteractionSettings,
  SelectionModifier
} from '@core/types'
import { DEFAULT_INTERACTION } from '@core/types'
import { getShell } from '../platform'
import { clearLogs, getLogs, subscribeLogs } from '../platform/debug-log'
import type { LogEntry } from '../platform/debug-log'
import { Icon } from './Icon'

interface SettingsDialogProps {
  onClose: () => void
  /** 保存成功后回调，用于让上层刷新"是否已配置"之类的状态 */
  onSaved?: (config: AiConfig) => void
}

const MODIFIERS: Array<{ key: SelectionModifier; label: string }> = [
  { key: 'Shift', label: 'Shift' },
  { key: 'Alt', label: 'Alt' },
  { key: 'Control', label: 'Ctrl' }
]

const STAGE_LABEL: Record<DictProgress['stage'], string> = {
  copying: '正在复制词典文件（约 336MB）',
  opening: '正在校验词典',
  done: '安装完成'
}

export default function SettingsDialog({ onClose, onSaved }: SettingsDialogProps): React.JSX.Element {
  /** 桌面/手机/浏览器：决定文案怎么写、哪些选项该藏起来 */
  const shell = getShell()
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
  const [interaction, setInteraction] = useState<InteractionSettings>(DEFAULT_INTERACTION)
  const [onlineDict, setOnlineDict] = useState(true)
  const [dictInfo, setDictInfo] = useState<DictInfo | null>(null)
  const [dictProgress, setDictProgress] = useState<DictProgress | null>(null)
  const [installing, setInstalling] = useState(false)
  const [dictError, setDictError] = useState<string | null>(null)
  const [logs, setLogs] = useState<LogEntry[]>(() => getLogs())
  const [copiedLogs, setCopiedLogs] = useState(false)
  const [closing, setClosing] = useState(false)
  const closingRef = useRef(false)
  const closeTimerRef = useRef<number | null>(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  /** 关闭先播放 200ms 退场，再真正卸载；否则弹窗会“啪”地消失 */
  const requestClose = (): void => {
    if (closingRef.current) return
    closingRef.current = true
    setClosing(true)
    if (closeTimerRef.current) window.clearTimeout(closeTimerRef.current)
    closeTimerRef.current = window.setTimeout(() => onCloseRef.current(), 210)
  }

  /** 诊断日志实时刷新：弹窗开着的时候又出错，也要能看到 */
  useEffect(() => subscribeLogs(() => setLogs(getLogs())), [])

  /** 手机上没有控制台可看，日志能一键复制出来发给开发者 */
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

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') requestClose()
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      if (closeTimerRef.current) window.clearTimeout(closeTimerRef.current)
    }
    // requestClose 只操作 ref / setState，保持挂载期间稳定即可
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    void (async () => {
      try {
        const [config, dir, interactionSettings, dict, online] = await Promise.all([
          window.api.ai.getConfig(),
          window.api.app.getDataDir(),
          window.api.settings.getInteraction(),
          window.api.dict.getInfo(),
          window.api.settings.getOnlineDict()
        ])
        setBaseUrl(config.baseUrl)
        setModel(config.model)
        setThinking(config.thinking)
        setHasKey(config.hasKey)
        setDataDir(dir)
        setInteraction(interactionSettings)
        setDictInfo(dict)
        setOnlineDict(online)
      } catch (e) {
        setError(String(e))
      } finally {
        setLoading(false)
      }
    })()
  }, [])

  /** 修饰键即选即存：这是"手感"设置，不该还要点保存 */
  const changeModifier = async (modifier: SelectionModifier): Promise<void> => {
    const next = { ...interaction, sentenceModifier: modifier }
    setInteraction(next)
    try {
      const saved = await window.api.settings.saveInteraction(next)
      setInteraction(saved)
    } catch {
      // 保存失败就保留本地状态，下次打开会重新读
    }
  }

  /** 联网查词开关同样即点即存 */
  const changeOnlineDict = async (enabled: boolean): Promise<void> => {
    setOnlineDict(enabled)
    try {
      const saved = await window.api.settings.saveOnlineDict(enabled)
      setOnlineDict(saved)
    } catch {
      // 同上，失败保留本地状态
    }
  }

  const installDict = async (): Promise<void> => {
    setInstalling(true)
    setDictError(null)
    setDictProgress(null)
    const unsubscribe = window.api.dict.onProgress(setDictProgress)
    try {
      const info = await window.api.dict.install()
      setDictInfo(info)
    } catch (e) {
      setDictError(e instanceof Error ? e.message : String(e))
    } finally {
      unsubscribe()
      setInstalling(false)
    }
  }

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
    <div
      className={`modal-backdrop${closing ? ' is-closing' : ''}`}
      onClick={requestClose}
      role="presentation"
    >
      <div
        className="modal"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
      >
        <header className="modal__header">
          <h2 id="settings-title">
            <Icon name="settings" size={16} />
            设置 · AI 服务
          </h2>
          <button className="btn btn--ghost btn--small" onClick={requestClose}>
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
                {shell === 'electron'
                  ? 'Key 用系统加密存储（Windows DPAPI），不进数据库、不上传、不会显示明文。'
                  : shell === 'native'
                    ? 'Key 存在本机的 WebView 存储里：不上传、不进数据库，但手机上暂时没有系统级加密区，这点和桌面版不同。'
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

            <div className="settings-section">
              <h3 className="settings-section__title">
                <Icon name="sparkles" size={13} />
                划词交互
              </h3>
              {shell === 'electron' ? (
                <div className="field">
                  <span className="field__label">选中整句的修饰键</span>
                  <div className="settings-modifiers">
                    {MODIFIERS.map((item) => (
                      <button
                        key={item.key}
                        className={`btn btn--small${interaction.sentenceModifier === item.key ? ' is-active' : ''}`}
                        onClick={() => void changeModifier(item.key)}
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>
                  <span className="field__hint">
                    按住它把鼠标移到书上，选中的是一整句；不按就是单个词。
                    <br />
                    按住它点左键 = 直接把这一句发给 AI（不经过菜单）。
                  </span>
                </div>
              ) : (
                <div className="field">
                  <span className="field__label">触屏划词</span>
                  <span className="field__hint">
                    长按选词，拖系统手柄扩大范围，松手后弹出菜单；
                    点屏幕左侧三分之一翻上一页，其余区域翻下一页。
                    <br />
                    （修饰键那套用法只在桌面版有效，手机上不需要设置。）
                  </span>
                </div>
              )}
              <div className="field field--row">
                <input
                  type="checkbox"
                  checked={onlineDict}
                  onChange={(e) => void changeOnlineDict(e.target.checked)}
                />
                <span>
                  联网查词
                  <span className="field__hint field__hint--inline">
                    （本地词典查不到时，用 Wiktionary 再查一次；只把这一个词发出去，不发书里的内容）
                  </span>
                </span>
              </div>
            </div>

            {/* 本地 MDX 词典依赖 Node 的文件系统，手机和浏览器里都没有：
                与其给一个点了没反应的按钮，不如整段不出现 */}
            {shell === 'electron' && (
              <div className="settings-section">
                <h3 className="settings-section__title">
                  <Icon name="dict" size={13} />
                  本地词典
                </h3>
                {dictInfo?.installed ? (
                  <p className="settings-dict__status">
                    已安装 · 词条文件 {Math.round(dictInfo.entryBytes / 1048576)} MB
                    {dictInfo.sourcePath ? `（来源：${dictInfo.sourcePath}）` : ''}
                  </p>
                ) : (
                  <p className="settings-dict__status">
                    未安装。会把下面目录里的 .mdx/.mdd 复制到应用数据目录，之后不依赖源目录。
                  </p>
                )}
                {dictInfo?.sourcePath && <p className="settings-dict__path">{dictInfo.sourcePath}</p>}

                {installing && dictProgress && (
                  <div className="settings-dict__progress">
                    <div className="settings-dict__bar">
                      <span style={{ width: `${dictProgress.percent}%` }} />
                    </div>
                    <span className="field__hint">{STAGE_LABEL[dictProgress.stage]}…</span>
                  </div>
                )}
                {dictError && <div className="notice notice--bad">{dictError}</div>}

                <div className="modal__actions">
                  <button
                    className="btn btn--small"
                    onClick={() => void installDict()}
                    disabled={installing}
                  >
                    {installing ? '安装中…' : dictInfo?.installed ? '重新导入' : '导入词典'}
                  </button>
                </div>
              </div>
            )}

            {/* 手机上连不了调试器：最近的错误在这里能看到、能复制出去 */}
            {shell !== 'electron' && (
              <div className="settings-section">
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
                  <p className="settings-dict__status">暂时没有问题记录。</p>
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
              </div>
            )}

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
