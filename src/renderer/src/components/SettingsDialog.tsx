import { useEffect, useMemo, useRef, useState } from 'react'
import type {
  AiConfig,
  AiTestResult,
  BookMotion,
  EudicConfig,
  EudicConfigInput,
  EudicInfo,
  EudicNoteMode,
  InteractionSettings,
  ReaderTheme,
  SelectionModifier
} from '@core/types'
import { DEFAULT_INTERACTION } from '@core/types'
import { getShell } from '../platform'
import { clearLogs, getLogs, subscribeLogs } from '../platform/debug-log'
import type { LogEntry } from '../platform/debug-log'
import { setAppearanceMotion, useAppearance } from '../lib/appearance'
import { BOOK_MOTION_SPECS } from '../lib/book-motion'
import BookMotionPicker from './BookMotionPicker'
import { Icon } from './Icon'
import type { IconName } from './Icon'
import '../styles/settings.css'

export type SettingsTab = 'appearance' | 'model' | 'dictionary'

interface SettingsDialogProps {
  onClose: () => void
  /** 保存成功后回调，用于让上层刷新"是否已配置"之类的状态 */
  onSaved?: (config: AiConfig) => void
  /** 从哪个分类进入：书库 → 界面；阅读器 AI 设置 → 模型设置 */
  initialTab?: SettingsTab
  /** 阅读器当前主题；设置页的试看也跟着亮/暗，不突然亮起一块白纸 */
  theme?: ReaderTheme
}

const MODIFIERS: Array<{ key: SelectionModifier; label: string }> = [
  { key: 'Shift', label: 'Shift' },
  { key: 'Alt', label: 'Alt' },
  { key: 'Control', label: 'Ctrl' }
]

const TABS: Array<{ id: SettingsTab; label: string; hint: string; icon: IconName }> = [
  { id: 'appearance', label: '界面', hint: '动效与划词', icon: 'appearance' },
  { id: 'model', label: '模型设置', hint: '接口与回答', icon: 'sparkles' },
  { id: 'dictionary', label: '词典配置', hint: '欧路词典', icon: 'dict' }
]

export default function SettingsDialog({
  onClose,
  onSaved,
  initialTab = 'appearance',
  theme = 'light'
}: SettingsDialogProps): React.JSX.Element {
  /** 桌面/手机/浏览器：决定文案怎么写、哪些选项该藏起来 */
  const shell = getShell()
  const appearance = useAppearance()
  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab)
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
  const [eudic, setEudic] = useState<EudicInfo | null>(null)
  const [detectingEudic, setDetectingEudic] = useState(false)
  const [eudicConfig, setEudicConfig] = useState<EudicConfig | null>(null)
  const [eudicToken, setEudicToken] = useState('')
  const [eudicBusy, setEudicBusy] = useState(false)
  const [eudicResult, setEudicResult] = useState<{ ok: boolean; message: string } | null>(null)
  const [logs, setLogs] = useState<LogEntry[]>(() => getLogs())
  const [copiedLogs, setCopiedLogs] = useState(false)
  const [closing, setClosing] = useState(false)
  const [confirmClose, setConfirmClose] = useState(false)
  const [appearanceError, setAppearanceError] = useState<string | null>(null)
  const closingRef = useRef(false)
  const closeTimerRef = useRef<number | null>(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  const initialAiRef = useRef<AiConfig | null>(null)
  const autoPlayedRef = useRef(false)
  const tabRefs = useRef<Partial<Record<SettingsTab, HTMLButtonElement | null>>>({})
  const reduced = useMemo(
    () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false,
    []
  )

  /** 关闭先播放 200ms 退场，再真正卸载；否则弹窗会“啪”地消失 */
  const requestClose = (force = false): void => {
    if (closingRef.current) return
    // 分类切换把 AI 的保存按钮藏起来了：关闭前先给一次明确的保存机会
    if (!force && aiDirty) {
      setActiveTab('model')
      setConfirmClose(true)
      return
    }
    setConfirmClose(false)
    closingRef.current = true
    setClosing(true)
    if (closeTimerRef.current) window.clearTimeout(closeTimerRef.current)
    closeTimerRef.current = window.setTimeout(() => onCloseRef.current(), 210)
  }
  const requestCloseRef = useRef(requestClose)
  requestCloseRef.current = requestClose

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
      if (event.key === 'Escape') requestCloseRef.current()
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      if (closeTimerRef.current) window.clearTimeout(closeTimerRef.current)
    }
  }, [])

  useEffect(() => {
    void (async () => {
      try {
        const [config, dir, interactionSettings, eudicInfo, eudicCfg] = await Promise.all([
          window.api.ai.getConfig(),
          window.api.app.getDataDir(),
          window.api.settings.getInteraction(),
          window.api.eudic.detect().catch(() => null),
          window.api.eudic.getConfig().catch(() => null)
        ])
        setBaseUrl(config.baseUrl)
        setModel(config.model)
        setThinking(config.thinking)
        setHasKey(config.hasKey)
        initialAiRef.current = config
        setDataDir(dir)
        setInteraction(interactionSettings)
        setEudic(eudicInfo)
        setEudicConfig(eudicCfg)
      } catch (e) {
        setError(String(e))
      } finally {
        setLoading(false)
      }
    })()
  }, [])

  const initialAi = initialAiRef.current
  const aiDirty =
    initialAi !== null &&
    (baseUrl !== initialAi.baseUrl ||
      model !== initialAi.model ||
      thinking !== initialAi.thinking ||
      apiKey.trim().length > 0)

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

  /**
   * 重新探测欧路词典。
   * 主进程的 eudic:detect 支持 force；传 true 让「重新检测」在 preload 转发参数后
   * 真正绕过缓存（目前 preload 不转发时等价于普通探测）。
   */
  const redetectEudic = async (): Promise<void> => {
    setDetectingEudic(true)
    try {
      const detect = window.api.eudic.detect as (force?: boolean) => Promise<EudicInfo>
      setEudic(await detect(true))
    } catch {
      setEudic({ found: false, exePath: null, protocol: false, source: null })
    } finally {
      setDetectingEudic(false)
    }
  }

  /** 词典配置里的开关类设置：改了就存，不搞「保存」按钮 */
  const patchEudic = async (patch: EudicConfigInput): Promise<void> => {
    try {
      setEudicConfig(await window.api.eudic.saveConfig(patch))
    } catch (e) {
      setEudicResult({ ok: false, message: e instanceof Error ? e.message : String(e) })
    }
  }

  /** 保存并验证授权码：先存下来（后续请求才有 token），再验证并拉分组 */
  const saveEudicToken = async (): Promise<void> => {
    const token = eudicToken.trim()
    if (!token) {
      setEudicResult({ ok: false, message: '先粘贴授权码（形如 NIS ...）' })
      return
    }
    setEudicBusy(true)
    setEudicResult(null)
    try {
      setEudicConfig(await window.api.eudic.saveConfig({ token }))
      const result = await window.api.eudic.verify()
      if (result.ok) {
        setEudicConfig(await window.api.eudic.getConfig())
        setEudicToken('')
      }
      setEudicResult({ ok: result.ok, message: result.message })
    } catch (e) {
      setEudicResult({ ok: false, message: e instanceof Error ? e.message : String(e) })
    } finally {
      setEudicBusy(false)
    }
  }

  /** 清除已保存的授权码（换号/撤销时用） */
  const removeEudicToken = async (): Promise<void> => {
    setEudicBusy(true)
    try {
      setEudicConfig(await window.api.eudic.saveConfig({ token: '' }))
      setEudicToken('')
      setEudicResult({ ok: true, message: '已清除授权码' })
    } catch (e) {
      setEudicResult({ ok: false, message: e instanceof Error ? e.message : String(e) })
    } finally {
      setEudicBusy(false)
    }
  }

  /** 复习留在欧路：这里只负责把用户送过去 */
  const openEudicRecite = async (): Promise<void> => {
    try {
      const result = await window.api.eudic.recite()
      if (!result.ok) {
        setEudicResult({ ok: false, message: result.message ?? '打不开欧路复习页' })
      }
    } catch (e) {
      setEudicResult({ ok: false, message: e instanceof Error ? e.message : String(e) })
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
      setBaseUrl(config.baseUrl)
      setModel(config.model)
      setThinking(config.thinking)
      setHasKey(config.hasKey)
      setApiKey('')
      initialAiRef.current = config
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

  /** 一套样式同时决定开与合，选中即保存 */
  const chooseMotion = async (motion: BookMotion): Promise<void> => {
    setAppearanceError(null)
    try {
      await setAppearanceMotion(motion)
    } catch {
      setAppearanceError('没能保存这项设置，已恢复上一个选择。')
    }
  }

  const resetMotion = async (): Promise<void> => {
    await chooseMotion('paper')
  }

  const discardAndClose = (): void => {
    const initial = initialAiRef.current
    if (initial) {
      setBaseUrl(initial.baseUrl)
      setModel(initial.model)
      setThinking(initial.thinking)
    }
    setApiKey('')
    setConfirmClose(false)
    requestClose(true)
  }

  const saveAndClose = async (): Promise<void> => {
    const config = await save()
    if (!config) return
    setConfirmClose(false)
    requestClose(true)
  }

  const focusTab = (id: SettingsTab): void => {
    setActiveTab(id)
    setConfirmClose(false)
    window.requestAnimationFrame(() => tabRefs.current[id]?.focus())
  }

  const onTabKeyDown = (event: React.KeyboardEvent<HTMLElement>): void => {
    const index = TABS.findIndex((tab) => tab.id === activeTab)
    let next = -1
    if (event.key === 'ArrowDown' || event.key === 'ArrowRight') next = (index + 1) % TABS.length
    else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') next = (index - 1 + TABS.length) % TABS.length
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = TABS.length - 1
    if (next < 0) return
    event.preventDefault()
    focusTab(TABS[next].id)
  }

  const renderLoading = (text: string): React.JSX.Element => (
    <p className="settings-hint settings-hint--center">{text}</p>
  )

  const selectedMotionName = BOOK_MOTION_SPECS[appearance.motion].name
  const customMotion = appearance.motion !== 'paper'

  const renderAppearance = (): React.JSX.Element => (
    <>
      <section className="settings-section">
        <div className="settings-section__head">
          <h3 className="settings-section__title">
            <Icon name="book" size={13} />
            开书 / 合书动画
          </h3>
          {customMotion && (
            <button
              className="settings-section__action"
              onClick={() => void resetMotion()}
            >
              恢复默认
            </button>
          )}
        </div>
        <p className="settings-hint">
          开书和合书是一套动作，合书是开书的倒放；当前样式「{selectedMotionName}」，选中后立即保存。
        </p>
        {reduced && (
          <div className="notice notice--info" role="status">
            系统已开启「减少动态效果」：开合过场会简化为纸色淡入，试看保持静态。
          </div>
        )}
        <BookMotionPicker
          selected={appearance.motion}
          theme={theme}
          reduced={reduced}
          autoPlay={!autoPlayedRef.current}
          onAutoPlayed={() => {
            autoPlayedRef.current = true
          }}
          onSelect={(motion) => void chooseMotion(motion)}
        />
        {appearanceError && (
          <div className="notice notice--bad" role="alert">
            {appearanceError}
          </div>
        )}
      </section>

      <section className="settings-section">
        <h3 className="settings-section__title">
          <Icon name="sparkles" size={13} />
          划词交互
        </h3>
        {loading ? (
          renderLoading('读取中…')
        ) : shell === 'electron' ? (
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
      </section>
    </>
  )

  const renderModel = (): React.JSX.Element => (
    <>
      <section className="settings-section">
        <h3 className="settings-section__title">
          <Icon name="sparkles" size={13} />
          AI 服务
        </h3>
        {loading ? (
          renderLoading('读取配置…')
        ) : (
          <>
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

            <div className="modal__actions">
              <button className="btn" onClick={() => void test()} disabled={testing || saving}>
                {testing ? '测试中…' : '保存并测试连接'}
              </button>
              <button className="btn btn--primary" onClick={() => void save()} disabled={saving}>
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

      {/* 手机上连不了调试器：最近的错误在这里能看到、能复制出去 */}
      {shell !== 'electron' && (
        <section className="settings-section">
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

  const renderDictionary = (): React.JSX.Element => (
    <>
      <section className="settings-section">
        <h3 className="settings-section__title">
          <Icon name="dict" size={13} />
          本机欧路词典
        </h3>
        {loading ? (
          renderLoading('正在检测…')
        ) : shell === 'electron' ? (
          <>
            {eudic?.found ? (
              <p className="settings-eudic__status">
                已找到欧路词典
                {eudic.source === 'protocol' ? '（通过 eudic:// 协议启动）' : ''}
              </p>
            ) : (
              <p className="settings-eudic__status">
                未找到欧路词典。查词时会把单词复制到剪贴板，粘贴到欧路里即可。
              </p>
            )}
            {eudic?.exePath && <p className="settings-eudic__path">{eudic.exePath}</p>}

            <label className="settings-check">
              <input
                type="checkbox"
                checked={eudicConfig?.sendContext ?? true}
                onChange={(e) => void patchEudic({ sendContext: e.target.checked })}
              />
              加入生词本时把原句一起交给欧路（最多 300 字）
            </label>
            <p className="field__hint">
              只影响加词上传的 context_line：开 = 加词时把选中词所在的一句原文一起交给欧路，
              关 = 只传单词。查词永远只发单词、不发任何上下文；笔记里的原句仍会照常写。
            </p>

            <div className="modal__actions">
              <button
                className="btn btn--small"
                onClick={() => void redetectEudic()}
                disabled={detectingEudic}
              >
                {detectingEudic ? '检测中…' : '重新检测'}
              </button>
              <button
                className="btn btn--small"
                onClick={() => void openEudicRecite()}
                disabled={!eudic?.found}
              >
                去欧路复习
              </button>
            </div>
            <p className="field__hint">
              复习的进度、记忆曲线都在欧路里，这里只负责把你送到「单词复习」页面。
            </p>
          </>
        ) : (
          <p className="settings-eudic__status">
            浏览器/手机版没有欧路词典，查词时会复制单词到剪贴板，粘贴到欧路里即可。
          </p>
        )}
      </section>

      {shell === 'electron' && (
        <>
          <section className="settings-section">
            <h3 className="settings-section__title">
              <Icon name="dict" size={13} />
              欧路账号（写入生词本）
            </h3>
            {loading ? (
              renderLoading('读取配置…')
            ) : (
              <>
                <p className="field__hint">
                  到{' '}
                  <a
                    href="https://my.eudic.net/OpenAPI/Authorization"
                    target="_blank"
                    rel="noreferrer"
                  >
                    my.eudic.net/OpenAPI/Authorization
                  </a>{' '}
                  登录后复制整段授权码（形如 <code>NIS ...</code>），粘贴到下面。
                </p>
                <div className="settings-eudic__token">
                  <input
                    className="field__input"
                    type="password"
                    value={eudicToken}
                    onChange={(e) => setEudicToken(e.target.value)}
                    placeholder={eudicConfig?.hasToken ? '已保存授权码，留空表示不改' : 'NIS ...'}
                    spellCheck={false}
                    autoComplete="off"
                  />
                  <button
                    className="btn btn--small"
                    onClick={() => void saveEudicToken()}
                    disabled={eudicBusy || !eudicToken.trim()}
                  >
                    {eudicBusy ? '验证中…' : '保存并验证'}
                  </button>
                  {eudicConfig?.hasToken && (
                    <button
                      className="btn btn--small"
                      onClick={() => void removeEudicToken()}
                      disabled={eudicBusy}
                    >
                      清除
                    </button>
                  )}
                </div>
                {eudicResult && (
                  <p className={`settings-eudic__result${eudicResult.ok ? ' is-ok' : ' is-bad'}`}>
                    {eudicResult.message}
                  </p>
                )}
                <p className="settings-eudic__status">
                  {eudicConfig?.hasToken
                    ? `已保存授权码${eudicConfig.categories.length ? `，可见 ${eudicConfig.categories.length} 个生词本` : ''}`
                    : '还没有授权码：加生词本、写笔记需要它'}
                </p>

                <label className="field">
                  <span className="field__label">默认生词本</span>
                  <select
                    className="field__input"
                    value={eudicConfig?.categoryId ?? '0'}
                    disabled={!eudicConfig?.hasToken || !eudicConfig.categories.length}
                    onChange={(e) => void patchEudic({ categoryId: e.target.value })}
                  >
                    {(eudicConfig?.categories.length
                      ? eudicConfig.categories
                      : [{ id: '0', language: 'en', name: '我的生词本' }]
                    ).map((category) => (
                      <option key={category.id} value={category.id}>
                        {category.name}
                      </option>
                    ))}
                  </select>
                  <span className="field__hint">
                    加词时会加到这一组；分组要在欧路里先建好，这里只负责选。
                  </span>
                </label>

                <label className="field">
                  <span className="field__label">默认星级</span>
                  <select
                    className="field__input"
                    value={String(eudicConfig?.star ?? 2)}
                    disabled={!eudicConfig?.hasToken}
                    onChange={(e) => void patchEudic({ star: Number(e.target.value) })}
                  >
                    {[1, 2, 3, 4, 5].map((value) => (
                      <option key={value} value={value}>
                        {value} 星
                      </option>
                    ))}
                  </select>
                  <span className="field__hint">
                    只影响新加入的词；欧路里 0 星表示删除收藏，这里不会发 0。
                  </span>
                </label>
              </>
            )}
          </section>

          <section className="settings-section">
            <h3 className="settings-section__title">
              <Icon name="plus" size={13} />
              加词时写笔记
            </h3>
            {loading ? (
              renderLoading('读取配置…')
            ) : (
              <>
                <div className="settings-modifiers">
                  {(
                    [
                      { key: 'off', label: '不写' },
                      { key: 'missing', label: '仅无笔记时写' },
                      { key: 'overwrite', label: '覆盖旧笔记' }
                    ] as Array<{ key: EudicNoteMode; label: string }>
                  ).map((item) => (
                    <button
                      key={item.key}
                      className={`btn btn--small${
                        (eudicConfig?.noteMode ?? 'missing') === item.key ? ' is-active' : ''
                      }`}
                      disabled={!eudicConfig?.hasAi}
                      onClick={() => void patchEudic({ noteMode: item.key })}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
                <p className="field__hint">
                  笔记会写进欧路解释页的「我的笔记」：第一行这个词在本句里的中文示意，
                  第二行原句（单词加粗），第三行整句译文。
                </p>
                {eudicConfig?.hasAi ? (
                  <p className="field__hint">
                    「仅无笔记时写」不会动你自己写的笔记；要更新才选「覆盖」。
                    每次加词会多一次 AI 调用。
                  </p>
                ) : (
                  <p className="settings-eudic__result is-bad">
                    还没有配置 AI：可以正常加词，但生成不了示意和译文。先去「模型设置」填一个。
                  </p>
                )}
              </>
            )}
          </section>
        </>
      )}
    </>
  )

  return (
    <div
      className={`modal-backdrop${closing ? ' is-closing' : ''}`}
      onClick={() => requestClose()}
      role="presentation"
    >
      <div
        className="modal modal--settings"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
      >
        <header className="modal__header">
          <h2 id="settings-title">
            <Icon name="settings" size={16} />
            设置
          </h2>
          <button className="btn btn--ghost btn--small" onClick={() => requestClose()}>
            关闭
          </button>
        </header>

        <div className="settings-shell">
          <nav
            className="settings-nav"
            role="tablist"
            aria-label="设置分类"
            aria-orientation="vertical"
            onKeyDown={onTabKeyDown}
          >
            {TABS.map((tab) => {
              const active = activeTab === tab.id
              return (
                <button
                  key={tab.id}
                  ref={(el) => {
                    tabRefs.current[tab.id] = el
                  }}
                  id={`settings-tab-${tab.id}`}
                  className={`settings-nav__item${active ? ' is-active' : ''}`}
                  role="tab"
                  aria-selected={active}
                  aria-controls={`settings-panel-${tab.id}`}
                  tabIndex={active ? 0 : -1}
                  title={tab.id === 'model' && aiDirty ? '有未保存的修改' : undefined}
                  onClick={() => {
                    setActiveTab(tab.id)
                    setConfirmClose(false)
                  }}
                >
                  <Icon name={tab.icon} size={15} />
                  <span className="settings-nav__text">
                    <span className="settings-nav__label">{tab.label}</span>
                    <span className="settings-nav__hint">{tab.hint}</span>
                  </span>
                  {tab.id === 'model' && aiDirty && (
                    <span className="settings-nav__dot" aria-hidden="true" />
                  )}
                </button>
              )
            })}
          </nav>

          <div className="settings-main">
            <div className="settings-scroll">
              <div
                key={activeTab}
                className="settings-panel"
                id={`settings-panel-${activeTab}`}
                role="tabpanel"
                aria-labelledby={`settings-tab-${activeTab}`}
              >
                {activeTab === 'appearance' && renderAppearance()}
                {activeTab === 'model' && renderModel()}
                {activeTab === 'dictionary' && renderDictionary()}
              </div>
            </div>

            {confirmClose && (
              <div className="settings-unsaved" role="alert">
                <span className="settings-unsaved__text">模型设置还有未保存的修改。</span>
                <div className="settings-unsaved__actions">
                  <button
                    className="btn btn--ghost btn--small"
                    onClick={() => setConfirmClose(false)}
                  >
                    继续编辑
                  </button>
                  <button className="btn btn--small" onClick={discardAndClose}>
                    放弃修改
                  </button>
                  <button
                    className="btn btn--primary btn--small"
                    onClick={() => void saveAndClose()}
                    disabled={saving}
                  >
                    {saving ? '保存中…' : '保存并关闭'}
                  </button>
                </div>
              </div>
            )}

            <p className="settings-meta">
              数据目录：
              <code title={dataDir}>{dataDir || '读取中…'}</code>
            </p>
          </div>
        </div>
      </div>
    </div>
  )
}
