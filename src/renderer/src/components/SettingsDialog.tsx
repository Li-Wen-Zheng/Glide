import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  AiConfig,
  AiTestResult,
  BackupPreview,
  BookMotion,
  EudicConfig,
  EudicConfigInput,
  EudicInfo,
  EudicNoteMode,
  HighlightColor,
  HighlightStyle,
  InteractionSettings,
  ReaderTheme,
  SelectionModifier,
  TtsCacheInfo,
  TtsConfig,
  TtsTestResult
} from '@core/types'
import { DEFAULT_INTERACTION, HIGHLIGHT_COLORS, HIGHLIGHT_STYLES } from '@core/types'
import {
  DEFAULT_SHORTCUTS,
  SHORTCUT_ACTIONS,
  SHORTCUT_LABELS,
  assignShortcut,
  bindingFromEvent,
  formatBinding,
  sanitizeShortcuts
} from '@core/shortcuts'
import type { KeyBinding, ShortcutAction, ShortcutMap } from '@core/shortcuts'
import { getShell } from '../platform'
import { clearLogs, getLogs, subscribeLogs } from '../platform/debug-log'
import type { LogEntry } from '../platform/debug-log'
import {
  setAppearanceMotion,
  setAppearanceNoteColor,
  setAppearanceNoteStyle,
  setAppearanceTheme,
  useAppearance
} from '../lib/appearance'
import { BOOK_MOTION_SPECS } from '../lib/book-motion'
import BookMotionPicker from './BookMotionPicker'
import { Icon } from './Icon'
import type { IconName } from './Icon'
import '../styles/settings.css'

export type SettingsTab = 'appearance' | 'model' | 'dictionary' | 'tts' | 'backup'

interface SettingsDialogProps {
  onClose: () => void
  /** 保存成功后回调，用于让上层刷新"是否已配置"之类的状态 */
  onSaved?: (config: AiConfig) => void
  /** 从哪个分类进入：书库 → 界面；阅读器 AI 设置 → 模型设置 */
  initialTab?: SettingsTab
  /** 阅读器当前主题（可选，只是镜像）；缺省时动效试看跟全局 appearance.theme 走 */
  theme?: ReaderTheme
}

const MODIFIERS: Array<{ key: SelectionModifier; label: string }> = [
  { key: 'Shift', label: 'Shift' },
  { key: 'Alt', label: 'Alt' },
  { key: 'Control', label: 'Ctrl' }
]

/** 全局主题三档；书库、设置页、阅读器共用 appearance store 里的同一个值 */
const THEMES: Array<{ key: ReaderTheme; label: string }> = [
  { key: 'light', label: '白纸' },
  { key: 'sepia', label: '米黄' },
  { key: 'dark', label: '夜间' }
]

/**
 * 笔记四档显示样式 / 六色色点的中文名。
 * 顺序直接用 core/types 里的 HIGHLIGHT_STYLES / HIGHLIGHT_COLORS（按钮顺序 = 默认值顺序），
 * 这里只维护"值 → 中文"的文案，不在渲染里散写字符串。
 */
const NOTE_STYLE_LABEL: Record<HighlightStyle, string> = {
  underline: '下划线',
  background: '背景色',
  wavy: '波浪线',
  dashed: '虚线下划线'
}

const NOTE_COLOR_LABEL: Record<HighlightColor, string> = {
  amber: '琥珀',
  green: '绿',
  blue: '蓝',
  pink: '粉',
  purple: '紫',
  gray: '灰'
}

/** 主进程没热更新时 IPC 可能永不返回；给个上限，别让设置页卡死 */
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => {
      window.setTimeout(() => reject(new Error('朗读接口超时：请完全退出应用再打开')), ms)
    })
  ])
}

const TABS: Array<{ id: SettingsTab; label: string; hint: string; icon: IconName }> = [
  { id: 'appearance', label: '界面', hint: '动效与划词', icon: 'appearance' },
  { id: 'model', label: '模型设置', hint: '接口与回答', icon: 'sparkles' },
  { id: 'dictionary', label: '词典配置', hint: '欧路词典', icon: 'dict' },
  { id: 'tts', label: '朗读', hint: 'Edge / Azure', icon: 'speaker' },
  // 备份/恢复只有 Electron 桌面版有（主进程 + 系统对话框），浏览器/iOS 不显示
  { id: 'backup', label: '备份 / 恢复', hint: '导出与还原', icon: 'upload' }
]

/** 字节数给普通人看：一律按 1024 进，最多一位小数 */
function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  return `${unit === 0 || value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`
}

function formatBackupTime(iso: string): string {
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString('zh-CN', { hour12: false })
}

export default function SettingsDialog({
  onClose,
  onSaved,
  initialTab = 'appearance',
  theme
}: SettingsDialogProps): React.JSX.Element {
  /** 桌面/手机/浏览器：决定文案怎么写、哪些选项该藏起来 */
  const shell = getShell()
  /** 备份/恢复是 Windows 桌面版能力：其他 shell 连分类都不显示 */
  const tabs = shell === 'electron' ? TABS : TABS.filter((tab) => tab.id !== 'backup')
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
  /** 快捷键：动作 → 键位；录入时 recordingShortcut 指向正在录的那一行 */
  const [shortcuts, setShortcuts] = useState<ShortcutMap>(DEFAULT_SHORTCUTS)
  const [recordingShortcut, setRecordingShortcut] = useState<ShortcutAction | null>(null)
  const [shortcutNotice, setShortcutNotice] = useState<string | null>(null)
  const [shortcutError, setShortcutError] = useState<string | null>(null)
  const [eudic, setEudic] = useState<EudicInfo | null>(null)
  const [detectingEudic, setDetectingEudic] = useState(false)
  const [eudicConfig, setEudicConfig] = useState<EudicConfig | null>(null)
  const [eudicToken, setEudicToken] = useState('')
  const [eudicBusy, setEudicBusy] = useState(false)
  const [eudicResult, setEudicResult] = useState<{ ok: boolean; message: string } | null>(null)
  const [ttsConfig, setTtsConfig] = useState<TtsConfig | null>(null)
  const [ttsError, setTtsError] = useState<string | null>(null)
  const [ttsKey, setTtsKey] = useState('')
  const [ttsBusy, setTtsBusy] = useState(false)
  const [ttsResult, setTtsResult] = useState<TtsTestResult | null>(null)
  const [ttsCache, setTtsCache] = useState<TtsCacheInfo>({ files: 0, bytes: 0 })
  const [backupBusy, setBackupBusy] = useState<'create' | 'inspect' | 'restore' | null>(null)
  const [backupPreview, setBackupPreview] = useState<BackupPreview | null>(null)
  const [backupConfirm, setBackupConfirm] = useState(false)
  const [backupNotice, setBackupNotice] = useState<{ ok: boolean; text: string } | null>(null)
  const [logs, setLogs] = useState<LogEntry[]>(() => getLogs())
  const [copiedLogs, setCopiedLogs] = useState(false)
  const [closing, setClosing] = useState(false)
  const [confirmClose, setConfirmClose] = useState(false)
  const [appearanceError, setAppearanceError] = useState<string | null>(null)
  const [themeError, setThemeError] = useState<string | null>(null)
  /** 笔记样式 / 颜色保存失败提示；和 themeError 同一种"即改即存"错误处理 */
  const [noteStyleError, setNoteStyleError] = useState<string | null>(null)
  /** 右栏二级菜单里当前高亮的分组 */
  const [activeSection, setActiveSection] = useState('')

  // 切分类时退出快捷键录入态：否则点了键位框再切到模型设置，
  // 后面的按键仍会被捕获成新键位（弹窗自己的 Esc / 输入都没法用）。
  useEffect(() => {
    setRecordingShortcut(null)
  }, [activeTab])
  const scrollRef = useRef<HTMLDivElement | null>(null)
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
        const [config, dir, interactionSettings, eudicInfo, eudicCfg, shortcutMap] =
          await Promise.all([
            window.api.ai.getConfig(),
            window.api.app.getDataDir(),
            window.api.settings.getInteraction(),
            window.api.eudic.detect().catch(() => null),
            window.api.eudic.getConfig().catch(() => null),
            // 快捷键表读不出来（老主进程 / 本地存储坏）也不能让整页卡住
            window.api.settings.getShortcuts().catch(() => DEFAULT_SHORTCUTS)
          ])
        setBaseUrl(config.baseUrl)
        setModel(config.model)
        setThinking(config.thinking)
        setHasKey(config.hasKey)
        initialAiRef.current = config
        setDataDir(dir)
        setInteraction(interactionSettings)
        setShortcuts(sanitizeShortcuts(shortcutMap))
        setEudic(eudicInfo)
        setEudicConfig(eudicCfg)
        // 朗读配置单独读：主进程没热更新时这里会失败，不能让整个设置页卡在"读取中"
        try {
          if (!window.api.tts) throw new Error('当前版本没有朗读接口：请完全退出应用再打开')
          const [ttsCfg, ttsCacheInfo] = await Promise.all([
            withTimeout(window.api.tts.getConfig(), 4000),
            withTimeout(window.api.tts.cache(), 4000)
          ])
          setTtsConfig(ttsCfg)
          setTtsCache(ttsCacheInfo)
          setTtsError(null)
        } catch (e) {
          setTtsError(e instanceof Error ? e.message : String(e))
        }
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

  /** 「Ctrl+Shift 选整段」开关：同样是即改即存 */
  const changeParagraphSelection = async (enabled: boolean): Promise<void> => {
    const next = { ...interaction, paragraphSelection: enabled }
    setInteraction(next)
    try {
      const saved = await window.api.settings.saveInteraction(next)
      setInteraction(saved)
    } catch {
      // 保存失败就保留本地状态，下次打开会重新读
    }
  }

  /** 「悬停单词显示底色」开关：即改即存，失败保留本地选择（下次打开重读） */
  const changeHoverInk = async (enabled: boolean): Promise<void> => {
    const next = { ...interaction, hoverInk: enabled }
    setInteraction(next)
    try {
      const saved = await window.api.settings.saveInteraction(next)
      setInteraction(saved)
    } catch {
      // 保存失败就保留本地状态，下次打开会重新读
    }
  }

  // ---- 快捷键录入 ----

  /** 录入回调是稳定引用（键盘监听只在录入期间挂着），所以最新值走 ref 读 */
  const shortcutsRef = useRef(shortcuts)
  shortcutsRef.current = shortcuts

  /**
   * 写一个键位：先本地改（界面立刻有反馈），再落库。
   * 冲突时 `assignShortcut` 会把对方解绑，这里把"谁的键被拿走了"说清楚。
   */
  const applyShortcut = useCallback(
    async (action: ShortcutAction, binding: KeyBinding | null): Promise<void> => {
      setRecordingShortcut(null)
      setShortcutError(null)
      const result = assignShortcut(shortcutsRef.current, action, binding)
      setShortcuts(result.map)
      if (!binding) {
        setShortcutNotice(`已解绑「${SHORTCUT_LABELS[action]}」。`)
      } else if (result.cleared.length) {
        setShortcutNotice(
          `「${SHORTCUT_LABELS[action]}」改成 ${formatBinding(binding)}；` +
            result.cleared.map((item) => `「${SHORTCUT_LABELS[item]}」的键已解除`).join('、')
        )
      } else {
        setShortcutNotice(null)
      }
      try {
        setShortcuts(await window.api.settings.saveShortcuts(result.map))
      } catch (e) {
        setShortcutError(`保存快捷键失败：${e instanceof Error ? e.message : String(e)}`)
      }
    },
    []
  )

  /**
   * 录入态：捕获阶段吃掉键盘。
   *
   * 必须在捕获阶段并且 stopPropagation：否则设置弹窗自己的 Esc 会把弹窗关掉、
   * 空格会滚动右栏——用户按什么键都不该"顺手触发别的动作"。
   * 只按修饰键（Ctrl / Shift / Alt）时继续等主键；Backspace / Delete 视为解绑。
   */
  useEffect(() => {
    if (!recordingShortcut) return
    const action = recordingShortcut
    const onKey = (event: KeyboardEvent): void => {
      event.preventDefault()
      event.stopPropagation()
      if ((event.key === 'Backspace' || event.key === 'Delete') && !event.ctrlKey && !event.altKey) {
        void applyShortcut(action, null)
        return
      }
      const binding = bindingFromEvent(event)
      if (!binding) return
      void applyShortcut(action, binding)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [recordingShortcut, applyShortcut])

  const resetShortcuts = async (): Promise<void> => {
    setRecordingShortcut(null)
    setShortcutError(null)
    setShortcuts(DEFAULT_SHORTCUTS)
    setShortcutNotice('已恢复默认键位。')
    try {
      setShortcuts(await window.api.settings.saveShortcuts(DEFAULT_SHORTCUTS))
    } catch (e) {
      setShortcutError(`恢复默认失败：${e instanceof Error ? e.message : String(e)}`)
    }
  }

  /** 切全局主题：即改即存，书库 / 设置页 / 阅读器一起换 */
  const changeTheme = async (next: ReaderTheme): Promise<void> => {
    setThemeError(null)
    try {
      await setAppearanceTheme(next)
    } catch {
      setThemeError('没能保存主题切换，已恢复上一个选择。')
    }
  }

  // ---- 笔记样式（新建笔记的默认值）----

  /** 默认样式即选即存；失败由 appearance store 回滚，这里只负责提示 */
  const changeNoteStyle = async (style: HighlightStyle): Promise<void> => {
    setNoteStyleError(null)
    try {
      await setAppearanceNoteStyle(style)
    } catch {
      setNoteStyleError('没能保存笔记样式，已恢复上一个选择。')
    }
  }

  /** 默认颜色即选即存（六色之一） */
  const changeNoteColor = async (color: HighlightColor): Promise<void> => {
    setNoteStyleError(null)
    try {
      await setAppearanceNoteColor(color)
    } catch {
      setNoteStyleError('没能保存笔记颜色，已恢复上一个选择。')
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

  // ---------------------------------------------------------------- 朗读

  /** 引擎 / 音色 / 语速 / 区域：即选即存（和修饰键一样，这是手感设置） */
  const patchTts = async (patch: Partial<TtsConfig> & { azureKey?: string }): Promise<void> => {
    setTtsResult(null)
    try {
      setTtsConfig(await window.api.tts.saveConfig(patch))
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

  const saveTtsKey = async (): Promise<void> => {
    const key = ttsKey.trim()
    if (!key) {
      setTtsResult({ ok: false, engine: 'azure', message: '先粘贴 Azure 语音 Key' })
      return
    }
    setTtsBusy(true)
    setTtsResult(null)
    try {
      setTtsConfig(await window.api.tts.saveConfig({ azureKey: key }))
      setTtsKey('')
      setTtsResult(await window.api.tts.test())
    } catch (e) {
      setTtsResult({ ok: false, engine: 'azure', message: e instanceof Error ? e.message : String(e) })
    } finally {
      setTtsBusy(false)
    }
  }

  const removeTtsKey = async (): Promise<void> => {
    setTtsBusy(true)
    try {
      setTtsConfig(await window.api.tts.saveConfig({ azureKey: '' }))
      setTtsResult({ ok: true, engine: 'azure', message: '已清除 Azure 语音 Key' })
    } catch (e) {
      setTtsResult({ ok: false, engine: 'azure', message: e instanceof Error ? e.message : String(e) })
    } finally {
      setTtsBusy(false)
    }
  }

  const clearTtsCache = async (): Promise<void> => {
    try {
      setTtsCache(await window.api.tts.clearCache())
    } catch {
      // 清缓存失败不打扰用户
    }
  }

  /** 读取失败时手动重试；主进程刚重启过时也能把状态救回来 */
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

  const formatBytes = (bytes: number): string =>
    bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`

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

  /**
   * 左栏每个分类在右栏的分组（二级菜单）。
   *
   * 不为了做菜单去重新组织 JSX：分组就是已有的 `.settings-section`，这里只维护
   * 「id + 标题」这张表，点击滚到对应 section。隐藏的分组（手机上的诊断日志、
   * 非 Azure 的 Key 区）不列出来，免得点了个不存在的锚点。
   */
  const sections = useMemo((): Array<{ id: string; label: string }> => {
    if (activeTab === 'appearance') {
      return [
        { id: 'settings-sec-theme', label: '主题' },
        { id: 'settings-sec-motion', label: '开书 / 合书动画' },
        { id: 'settings-sec-note-style', label: '笔记样式' },
        { id: 'settings-sec-selection', label: '划词交互' },
        { id: 'settings-sec-keys', label: '快捷键' }
      ]
    }
    if (activeTab === 'model') {
      return shell === 'electron'
        ? [{ id: 'settings-sec-ai', label: 'AI 服务' }]
        : [
            { id: 'settings-sec-ai', label: 'AI 服务' },
            { id: 'settings-sec-log', label: '诊断日志' }
          ]
    }
    if (activeTab === 'dictionary') {
      if (shell !== 'electron') return [{ id: 'settings-sec-eudic', label: '本机欧路词典' }]
      return [
        { id: 'settings-sec-eudic', label: '本机欧路词典' },
        { id: 'settings-sec-eudic-account', label: '欧路账号' },
        { id: 'settings-sec-eudic-note', label: '加词时写笔记' }
      ]
    }
    if (activeTab === 'backup') {
      return [{ id: 'settings-sec-backup', label: '备份 / 恢复' }]
    }
    const items = [
      { id: 'settings-sec-tts-engine', label: '朗读引擎' },
      { id: 'settings-sec-tts-voice', label: '音色与语速' }
    ]
    if (ttsConfig?.engine === 'azure') items.push({ id: 'settings-sec-tts-key', label: 'Azure Key' })
    return items
  }, [activeTab, shell, ttsConfig?.engine])

  /** 切分类：右栏回到顶部，二级菜单回到第一项。
      只认 activeTab：切朗读引擎会让分组表多/少一项，那时不该把右栏滚回顶部。 */
  const sectionsRef = useRef(sections)
  sectionsRef.current = sections
  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0 })
    setActiveSection(sectionsRef.current[0]?.id ?? '')
  }, [activeTab])

  /** 分组不存在（例如朗读引擎从 Azure 切回 Edge）时退到第一项，别留一个点不中的高亮 */
  useEffect(() => {
    if (sections.some((section) => section.id === activeSection)) return
    setActiveSection(sections[0]?.id ?? '')
  }, [sections, activeSection])

  /** 滚动时高亮"当前看到的那个分组"：取最后一个已经滚过分组顶部的项 */
  useEffect(() => {
    const scroller = scrollRef.current
    if (!scroller) return
    let frame = 0
    const measure = (): void => {
      frame = 0
      const base = scroller.getBoundingClientRect().top
      let current = sections[0]?.id ?? ''
      for (const section of sections) {
        const el = document.getElementById(section.id)
        if (!el) continue
        if (el.getBoundingClientRect().top - base <= 30) current = section.id
      }
      setActiveSection(current)
    }
    const onScroll = (): void => {
      if (frame) return
      frame = window.requestAnimationFrame(measure)
    }
    measure()
    scroller.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      scroller.removeEventListener('scroll', onScroll)
      if (frame) window.cancelAnimationFrame(frame)
    }
  }, [sections])

  /** 点二级菜单：把分组标题滚到可视区顶部（留 6px，不贴边） */
  const jumpToSection = (id: string): void => {
    const scroller = scrollRef.current
    const el = document.getElementById(id)
    if (!scroller || !el) return
    const top =
      el.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - 6
    scroller.scrollTo({ top, behavior: reduced ? 'auto' : 'smooth' })
    setActiveSection(id)
  }

  const onTabKeyDown = (event: React.KeyboardEvent<HTMLElement>): void => {
    const index = tabs.findIndex((tab) => tab.id === activeTab)
    let next = -1
    if (event.key === 'ArrowDown' || event.key === 'ArrowRight') next = (index + 1) % tabs.length
    else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') next = (index - 1 + tabs.length) % tabs.length
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = tabs.length - 1
    if (next < 0) return
    event.preventDefault()
    focusTab(tabs[next].id)
  }

  const renderLoading = (text: string): React.JSX.Element => (
    <p className="settings-hint settings-hint--center">{text}</p>
  )

  const selectedMotionName = BOOK_MOTION_SPECS[appearance.motion].name
  const customMotion = appearance.motion !== 'paper'

  const renderAppearance = (): React.JSX.Element => (
    <>
      <section className="settings-section" id="settings-sec-theme">
        <h3 className="settings-section__title">
          <Icon name="appearance" size={13} />
          主题
        </h3>
        <p className="settings-hint">
          三档配色同时作用于书库、设置页和阅读器，选中后立即保存。
        </p>
        <div className="settings-modifiers" role="group" aria-label="全局主题">
          {THEMES.map((item) => {
            const active = appearance.theme === item.key
            return (
              <button
                key={item.key}
                type="button"
                className={`settings-theme-option${active ? ' is-active' : ''}`}
                data-theme-option={item.key}
                aria-pressed={active}
                onClick={() => void changeTheme(item.key)}
              >
                <span
                  className={`settings-theme-option__swatch settings-theme-option__swatch--${item.key}`}
                  data-theme-swatch={item.key}
                  aria-hidden="true"
                />
                {item.label}
              </button>
            )
          })}
        </div>
        {themeError && (
          <div className="notice notice--bad" role="alert">
            {themeError}
          </div>
        )}
      </section>

      <section className="settings-section" id="settings-sec-motion">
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
          // 阅读器传进来的主题只是镜像；书库打开设置时没有 prop，直接跟全局主题，试看纸色才对
          theme={theme ?? appearance.theme}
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

      <section className="settings-section" id="settings-sec-note-style">
        <h3 className="settings-section__title">
          <Icon name="highlight" size={13} />
          笔记样式
        </h3>
        <p className="settings-hint">
          新建高亮 / 笔记时的默认显示样式与颜色，选中后立即保存；
          已经存在的每一条仍可以在「高亮与笔记」面板里单独改。
        </p>

        <div className="field" data-setting="noteStyle">
          <span className="field__label">默认样式</span>
          <div className="settings-modifiers" role="group" aria-label="笔记默认样式">
            {HIGHLIGHT_STYLES.map((style) => {
              const active = appearance.noteStyle === style
              return (
                <button
                  key={style}
                  type="button"
                  className={`btn btn--small settings-note-style${active ? ' is-active' : ''}`}
                  data-note-style={style}
                  aria-pressed={active}
                  onClick={() => void changeNoteStyle(style)}
                >
                  <span
                    className={`settings-note-style__sample settings-note-style__sample--${style}`}
                    aria-hidden="true"
                  >
                    笔记
                  </span>
                  {NOTE_STYLE_LABEL[style]}
                </button>
              )
            })}
          </div>
        </div>

        <div className="field" data-setting="noteColor">
          <span className="field__label">默认颜色</span>
          <div className="settings-note-colors" role="group" aria-label="笔记默认颜色">
            {HIGHLIGHT_COLORS.map((color) => {
              const active = appearance.noteColor === color
              return (
                <button
                  key={color}
                  type="button"
                  className={`settings-note-color settings-note-color--${color}${
                    active ? ' is-active' : ''
                  }`}
                  data-note-color={color}
                  title={NOTE_COLOR_LABEL[color]}
                  aria-label={`默认用${NOTE_COLOR_LABEL[color]}色`}
                  aria-pressed={active}
                  onClick={() => void changeNoteColor(color)}
                >
                  {active && <Icon name="check" size={10} />}
                </button>
              )
            })}
          </div>
        </div>

        {noteStyleError && (
          <div className="notice notice--bad" role="alert">
            {noteStyleError}
          </div>
        )}
      </section>

      <section className="settings-section" id="settings-sec-selection">
        <h3 className="settings-section__title">
          <Icon name="sparkles" size={13} />
          划词交互
        </h3>
        {loading ? (
          renderLoading('读取中…')
        ) : shell === 'electron' ? (
          <>
            <div className="field" data-setting="hoverInk">
              <span className="field__label">悬停单词显示底色</span>
              <div className="settings-modifiers">
                {[true, false].map((enabled) => (
                  <button
                    key={String(enabled)}
                    className={`btn btn--small${interaction.hoverInk === enabled ? ' is-active' : ''}`}
                    onClick={() => void changeHoverInk(enabled)}
                  >
                    {enabled ? '开' : '关'}
                  </button>
                ))}
              </div>
              <span className="field__hint">
                默认开。只影响普通悬停：关掉后单词上不再铺一层淡底色，
                按住 Shift / Alt / Ctrl 的整句与 Ctrl+Shift 的整段扩选仍然照常显示。
              </span>
            </div>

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

            <div className="field">
              <span className="field__label">Ctrl+Shift 选整段</span>
              <div className="settings-modifiers">
                {[true, false].map((enabled) => (
                  <button
                    key={String(enabled)}
                    className={`btn btn--small${interaction.paragraphSelection === enabled ? ' is-active' : ''}`}
                    onClick={() => void changeParagraphSelection(enabled)}
                  >
                    {enabled ? '开' : '关'}
                  </button>
                ))}
              </div>
              <span className="field__hint">
                按住 Ctrl+Shift 移到书上 = 高亮整段；按住 Ctrl+Shift 点左键 = 把整段发给 AI。
                <br />
                关掉后 Ctrl+Shift 会落回「整句修饰键」的行为。默认开。
              </span>
            </div>
          </>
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

      <section className="settings-section" id="settings-sec-keys">
        <div className="settings-section__head">
          <h3 className="settings-section__title">
            <Icon name="bookmark" size={13} />
            快捷键
          </h3>
          <button className="settings-section__action" onClick={() => void resetShortcuts()}>
            恢复默认
          </button>
        </div>
        <p className="settings-hint">
          点右边的键位框，再按下你想用的键（可以带 Ctrl / Alt / Shift）；只按修饰键会继续等主键。
          再点一次同一个框 = 取消录入，按 Backspace 则解绑这一项。
          <br />
          录到的键如果和别的动作撞了，对方的键会自动解除并在下面提示。
          书签默认 <b>M</b>：在有书签的那一页再按一次 = 取消这一页的书签。
        </p>

        {loading ? (
          renderLoading('读取中…')
        ) : (
          <div className="shortcut-list" data-setting="shortcuts">
            {SHORTCUT_ACTIONS.map((action) => {
              const binding = shortcuts[action]
              const recording = recordingShortcut === action
              return (
                <div className="field field--row shortcut-row" data-shortcut={action} key={action}>
                  <span className="field__label">{SHORTCUT_LABELS[action]}</span>
                  <button
                    type="button"
                    className={`shortcut-key${recording ? ' is-recording' : ''}${
                      binding ? '' : ' is-empty'
                    }`}
                    data-shortcut-key={action}
                    aria-label={`${SHORTCUT_LABELS[action]}：${
                      binding ? formatBinding(binding) : '未设置'
                    }，点一下再按新键`}
                    onClick={() => {
                      setShortcutError(null)
                      setShortcutNotice(null)
                      setRecordingShortcut(recording ? null : action)
                    }}
                  >
                    {recording ? '按下新键…' : binding ? formatBinding(binding) : '未设置'}
                  </button>
                </div>
              )
            })}
          </div>
        )}

        {shortcutNotice && (
          <div className="notice notice--info" role="status">
            {shortcutNotice}
          </div>
        )}
        {shortcutError && (
          <div className="notice notice--bad" role="alert">
            {shortcutError}
          </div>
        )}
        <p className="settings-hint">
          键位只在阅读页生效：在输入框里打字、设置弹窗打开时都不会触发。
        </p>
      </section>
    </>
  )

  const renderModel = (): React.JSX.Element => (
    <>
      <section className="settings-section" id="settings-sec-ai">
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

  const renderDictionary = (): React.JSX.Element => (
    <>
      <section className="settings-section" id="settings-sec-eudic">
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
          <section className="settings-section" id="settings-sec-eudic-account">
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

          <section className="settings-section" id="settings-sec-eudic-note">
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

  const renderTts = (): React.JSX.Element => {
    // 配置没读出来时不要显示"读取配置…"转圈到天荒地老：明确报错并给重试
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
          renderLoading('读取配置…')
        ) : (
          <>
            {shell !== 'electron' && (
              <div className="notice notice--info" role="status">
                Edge / Azure 只在桌面版可用；手机和浏览器会用系统语音朗读。
              </div>
            )}
            <div className="settings-modifiers">
              <button
                className={`btn btn--small${ttsConfig.engine === 'edge' ? ' is-active' : ''}`}
                onClick={() => void patchTts({ engine: 'edge' })}
              >
                Edge（免费）
              </button>
              <button
                className={`btn btn--small${ttsConfig.engine === 'azure' ? ' is-active' : ''}`}
                onClick={() => void patchTts({ engine: 'azure' })}
              >
                Azure（官方）
              </button>
            </div>
            <p className="field__hint">
              <strong>Edge</strong>：就是 Edge 浏览器「大声朗读」用的那批神经网络音色，免 Key、
              免费用，听感接近真人。代价是要联网，而且是
              <strong>非官方接口</strong>（微软没给商用授权）：自己用没问题，要发布给别人就该换 Azure。
              <br />
              <strong>Azure</strong>：微软官方语音接口，音色和 Edge 是同一批；每月 50 万字符免费，
              超出约 ¥107 / 百万字符。需要自己申请 Key 和区域，发布版建议用它。
              <br />
              <strong>逐词高亮只有 Edge 档有</strong>（Edge 会回传每个词的时间戳）；Azure 官方 REST
              接口只返回音频、没有词边界，朗读时整段亮起。发布版仍建议 Azure，授权优先。
              <br />
              两种引擎读的都是合成音，不是真人录音；同一次点击的结果会缓存在本地，第二次不用重新合成。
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
          renderLoading('读取配置…')
        ) : (
          <>
            <label className="field">
              <span className="field__label">音色</span>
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
              <span className="field__hint">
                现在的音色都是英音/美音，读英文书最自然；读中文书会带口音，中文内容建议另配中文音色。
              </span>
            </label>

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

            <div className="modal__actions">
              <button className="btn btn--small" onClick={() => void testTts()} disabled={ttsBusy}>
                {ttsBusy ? '测试中…' : '测试发音'}
              </button>
              <button className="btn btn--small btn--ghost" onClick={() => void clearTtsCache()}>
                清空缓存（{ttsCache.files} 个 · {formatBytes(ttsCache.bytes)}）
              </button>
            </div>
            {ttsResult && (
              <p className={`settings-eudic__result${ttsResult.ok ? ' is-ok' : ' is-bad'}`}>
                {ttsResult.message}
              </p>
            )}
            <p className="field__hint">
              缓存按「引擎 + 音色 + 语速 + 文本」存本地 mp3，上限 200MB，最久没播过的先删。
            </p>
          </>
        )}
      </section>

      {ttsConfig?.engine === 'azure' && (
        <section className="settings-section" id="settings-sec-tts-key">
          <h3 className="settings-section__title">
            <Icon name="dict" size={13} />
            Azure 语音 Key
          </h3>
          <label className="field">
            <span className="field__label">区域</span>
            <input
              className="field__input"
              value={ttsConfig.azureRegion}
              onChange={(e) => void patchTts({ azureRegion: e.target.value })}
              placeholder="eastasia"
              spellCheck={false}
            />
            <span className="field__hint">
              在 Azure 门户「语音服务」资源里看到的区域，例如 eastasia、eastus、southeastasia。
            </span>
          </label>
          <label className="field">
            <span className="field__label">
              Key
              {ttsConfig.hasAzureKey && <span className="badge">已保存</span>}
            </span>
            <div className="settings-eudic__token">
              <input
                className="field__input"
                type="password"
                value={ttsKey}
                onChange={(e) => setTtsKey(e.target.value)}
                placeholder={ttsConfig.hasAzureKey ? '已保存 Key，留空表示不改' : '粘贴 Azure 语音 Key'}
                spellCheck={false}
                autoComplete="off"
              />
              <button
                className="btn btn--small"
                onClick={() => void saveTtsKey()}
                disabled={ttsBusy}
              >
                {ttsBusy ? '测试中…' : '保存并测试'}
              </button>
              {ttsConfig.hasAzureKey && (
                <button className="btn btn--small" onClick={() => void removeTtsKey()} disabled={ttsBusy}>
                  清除
                </button>
              )}
            </div>
            <span className="field__hint">
              Key 用系统加密存储（Windows DPAPI），不进数据库、不上传、界面永远不回显明文。
              在 Azure 门户「语音服务」里可以免费领 50 万字符/月（F0 层）。
            </span>
          </label>
        </section>
      )}
    </>
    )
  }

  // ---------------------------------------------------------------- 备份 / 恢复

  const resetBackupPreview = (): void => {
    if (backupBusy) return
    setBackupPreview(null)
    setBackupConfirm(false)
  }

  const createBackupNow = async (): Promise<void> => {
    setBackupBusy('create')
    setBackupNotice(null)
    try {
      const result = await window.api.backup.create()
      if (result.canceled) return
      if (result.error) {
        setBackupNotice({ ok: false, text: `备份失败：${result.error}` })
        return
      }
      setBackupNotice({
        ok: true,
        text: `备份完成：${result.path}（${result.fileCount ?? 0} 个文件，${formatBytes(result.bytes ?? 0)}）`
      })
    } catch (error) {
      setBackupNotice({
        ok: false,
        text: `备份失败：${error instanceof Error ? error.message : String(error)}`
      })
    } finally {
      setBackupBusy(null)
    }
  }

  const inspectBackupNow = async (): Promise<void> => {
    setBackupBusy('inspect')
    setBackupNotice(null)
    setBackupPreview(null)
    setBackupConfirm(false)
    try {
      const result = await window.api.backup.inspect()
      if (result.canceled) return
      if (result.error || !result.preview) {
        setBackupNotice({ ok: false, text: `无法读取备份：${result.error ?? '未知原因'}` })
        return
      }
      setBackupPreview(result.preview)
    } catch (error) {
      setBackupNotice({
        ok: false,
        text: `无法读取备份：${error instanceof Error ? error.message : String(error)}`
      })
    } finally {
      setBackupBusy(null)
    }
  }

  const restoreBackupNow = async (): Promise<void> => {
    if (!backupPreview) return
    setBackupBusy('restore')
    setBackupNotice(null)
    try {
      const outcome = await window.api.backup.restore(backupPreview.path)
      if (!outcome.ok || !outcome.result) {
        setBackupNotice({ ok: false, text: `恢复失败：${outcome.error ?? '未知原因'}` })
        setBackupConfirm(false)
        return
      }
      const result = outcome.result
      setBackupPreview(null)
      setBackupConfirm(false)
      setBackupNotice({
        ok: true,
        text: result.migratedFrom
          ? `恢复完成（数据从 v${result.migratedFrom} 迁移到当前版本），正在重新载入…`
          : '恢复完成，正在重新载入…'
      })
      window.setTimeout(() => window.location.reload(), 900)
    } catch (error) {
      setBackupNotice({
        ok: false,
        text: `恢复失败：${error instanceof Error ? error.message : String(error)}`
      })
      setBackupConfirm(false)
    } finally {
      setBackupBusy(null)
    }
  }

  const renderBackup = (): React.JSX.Element => {
    const preview = backupPreview
    return (
      <section className="settings-section" id="settings-sec-backup">
        <h3 className="settings-section__title">
          <Icon name="upload" size={13} />
          备份 / 恢复
        </h3>
        <p className="field__hint">
          备份是一个 .zip：数据库一致性快照（VACUUM INTO）、书文件、封面，以及列出
          schemaVersion / appVersion / deviceId / createdAt 和逐文件 sha256 的 manifest.json。
          不包含 API Key、朗读缓存和日志；可以存到 OneDrive 这类网盘目录。
        </p>
        <div className="modal__actions">
          <button className="btn" onClick={() => void createBackupNow()} disabled={backupBusy !== null}>
            {backupBusy === 'create' ? '正在备份…' : '新建备份'}
          </button>
          <button
            className="btn btn--primary"
            onClick={() => void inspectBackupNow()}
            disabled={backupBusy !== null}
          >
            {backupBusy === 'inspect' ? '读取中…' : '从备份恢复…'}
          </button>
        </div>
        <p className="field__hint">
          恢复会覆盖当前书库、阅读进度与设置。确认前会先预览备份内容，并在恢复前把当前数据库
          另存一份安全快照（数据目录下 <code>backups/</code>）。
        </p>

        {backupNotice && (
          <div
            className={`notice ${backupNotice.ok ? 'notice--ok' : 'notice--bad'}`}
            role="status"
            aria-live="polite"
          >
            {backupNotice.text}
          </div>
        )}

        {preview && (
          <div className="backup-preview">
            <div className="backup-preview__head">
              <span className="backup-preview__title">备份预览</span>
              <button
                className="btn btn--ghost btn--small"
                onClick={resetBackupPreview}
                disabled={backupBusy !== null}
              >
                关闭预览
              </button>
            </div>
            <dl className="backup-preview__meta">
              <div>
                <dt>备份时间</dt>
                <dd>{formatBackupTime(preview.manifest.createdAt)}</dd>
              </div>
              <div>
                <dt>AYreader 版本</dt>
                <dd>{preview.manifest.appVersion || '未知'}</dd>
              </div>
              <div>
                <dt>数据版本</dt>
                <dd>v{preview.manifest.schemaVersion}</dd>
              </div>
              <div>
                <dt>书 / 封面</dt>
                <dd>
                  {preview.bookCount} 本 / {preview.coverCount} 张
                </dd>
              </div>
              <div>
                <dt>书文件大小</dt>
                <dd>{formatBytes(preview.libraryBytes)}</dd>
              </div>
              <div>
                <dt>备份文件大小</dt>
                <dd>{formatBytes(preview.bytes)}</dd>
              </div>
              <div className="backup-preview__wide">
                <dt>文件</dt>
                <dd className="backup-preview__path" title={preview.path}>
                  {preview.path}
                </dd>
              </div>
            </dl>
            {preview.warnings.map((warning) => (
              <p className="field__hint" key={warning}>
                {warning}
              </p>
            ))}

            {!backupConfirm ? (
              <div className="modal__actions">
                <button
                  className="btn btn--primary"
                  onClick={() => setBackupConfirm(true)}
                  disabled={backupBusy !== null}
                >
                  恢复这个备份
                </button>
              </div>
            ) : (
              <div className="settings-unsaved" role="alert">
                <span className="settings-unsaved__text">
                  确认覆盖当前书库、阅读进度与设置？此操作无法撤销（当前数据库会先另存快照）。
                </span>
                <div className="settings-unsaved__actions">
                  <button
                    className="btn btn--ghost btn--small"
                    onClick={() => setBackupConfirm(false)}
                    disabled={backupBusy !== null}
                  >
                    取消
                  </button>
                  <button
                    className="btn btn--small"
                    onClick={() => void restoreBackupNow()}
                    disabled={backupBusy !== null}
                  >
                    {backupBusy === 'restore' ? '正在恢复…' : '确认恢复'}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </section>
    )
  }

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
            {tabs.map((tab) => {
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

          {/* 二级菜单：当前分类里的分组，点一下滚过去，滚动时跟着高亮 */}
          <nav className="settings-subnav" aria-label="当前分类的分组">
            {sections.map((section) => (
              <button
                key={section.id}
                className={`settings-subnav__item${
                  activeSection === section.id ? ' is-active' : ''
                }`}
                onClick={() => jumpToSection(section.id)}
              >
                {section.label}
              </button>
            ))}
          </nav>

          <div className="settings-main">
            <div className="settings-scroll" ref={scrollRef}>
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
                {activeTab === 'tts' && renderTts()}
                {activeTab === 'backup' && renderBackup()}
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
