import { useEffect, useMemo, useRef, useState } from 'react'
import type {
  AiConfig,
  AiPromptKind,
  AiPromptOverrides,
  AiTestResult,
  FreeTranslateConfig,
  InteractionSettings,
  ReaderTheme,
  TtsCacheInfo,
  TtsConfig
} from '@core/types'
import { DEFAULT_AI_PROMPTS, DEFAULT_FREE_TRANSLATE, DEFAULT_INTERACTION } from '@core/types'
import { DEFAULT_AI_SYSTEM_PROMPTS, normalizeAiPrompts } from '@core/ai/prompt'
import { DEFAULT_SHORTCUTS, sanitizeShortcuts, type ShortcutAction, type ShortcutMap } from '@core/shortcuts'
import { getShell } from '../platform'
import { setShortcutsSnapshot } from '../lib/shortcuts-store'
import { Icon } from './Icon'
import type { IconName } from './Icon'
import { SlidingThumb } from './SlidingThumb'
import { useSlidingThumb } from '../lib/use-sliding-thumb'
import { useReducedMotion } from '../lib/reduced-motion'
import { useBackdropDismiss } from '../lib/use-modal-close'
import { useCloseGuard } from '../lib/close-guard'
import { withTimeout } from './settings/SettingsShared'
import SettingsAppearanceTab from './settings/SettingsAppearanceTab'
import SettingsDictionaryTab from './settings/SettingsDictionaryTab'
import SettingsModelTab from './settings/SettingsModelTab'
import SettingsTtsTab from './settings/SettingsTtsTab'
import SettingsBackupTab from './settings/SettingsBackupTab'
import SettingsAboutTab from './settings/SettingsAboutTab'
import '../styles/settings.css'

export type SettingsTab = 'appearance' | 'model' | 'dictionary' | 'tts' | 'backup' | 'about'

interface SettingsDialogProps {
  onClose: () => void
  /** 保存成功后回调，用于让上层刷新"是否已配置"之类的状态 */
  onSaved?: (config: AiConfig) => void
  /** 从哪个分类进入：书库 → 界面；阅读器 AI 设置 → 模型设置 */
  initialTab?: SettingsTab
  /** 阅读器当前主题（可选，只是镜像）；缺省时动效试看跟全局 appearance.theme 走 */
  theme?: ReaderTheme
}

const TABS: Array<{ id: SettingsTab; label: string; hint: string; icon: IconName }> = [
  { id: 'appearance', label: '界面', hint: '动效与划词', icon: 'appearance' },
  { id: 'model', label: '模型设置', hint: '免费翻译 · AI', icon: 'sparkles' },
  { id: 'dictionary', label: '词典配置', hint: '快捷查词与词库', icon: 'dict' },
  { id: 'tts', label: '朗读', hint: 'Edge', icon: 'speaker' },
  // 备份/恢复只有 Electron 桌面版有（主进程 + 系统对话框），浏览器不显示
  { id: 'backup', label: '备份 / 恢复', hint: '快照与存储', icon: 'upload' },
  { id: 'about', label: '关于', hint: '版本 · 更新 · 诊断', icon: 'info' }
]

function toPromptDrafts(prompts: AiPromptOverrides): AiPromptOverrides {
  return {
    explain: prompts.explain || DEFAULT_AI_SYSTEM_PROMPTS.explain,
    word: prompts.word || DEFAULT_AI_SYSTEM_PROMPTS.word,
    backbone: prompts.backbone || DEFAULT_AI_SYSTEM_PROMPTS.backbone
  }
}

export default function SettingsDialog({
  onClose,
  onSaved,
  initialTab = 'appearance',
  theme
}: SettingsDialogProps): React.JSX.Element {
  /** 桌面/浏览器：决定文案怎么写、哪些选项该藏起来 */
  const shell = getShell()
  /** 备份/恢复是 Windows 桌面版能力：其他 shell 连分类都不显示 */
  const tabs = useMemo(
    () => (shell === 'electron' ? TABS : TABS.filter((tab) => tab.id !== 'backup')),
    [shell]
  )
  const tabOrder = useMemo(() => tabs.map((tab) => tab.id), [tabs])
  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab)
  const [baseUrl, setBaseUrl] = useState('')
  const [model, setModel] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [thinking, setThinking] = useState(false)
  const [hasKey, setHasKey] = useState(false)
  const [promptDrafts, setPromptDrafts] = useState<AiPromptOverrides>(() =>
    toPromptDrafts(DEFAULT_AI_PROMPTS)
  )
  const [promptSavedNotice, setPromptSavedNotice] = useState<string | null>(null)
  const [dataDir, setDataDir] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [result, setResult] = useState<AiTestResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [interaction, setInteraction] = useState<InteractionSettings>(DEFAULT_INTERACTION)
  const [shortcuts, setShortcuts] = useState<ShortcutMap>(DEFAULT_SHORTCUTS)
  const [freeTranslate, setFreeTranslate] = useState<FreeTranslateConfig>(DEFAULT_FREE_TRANSLATE)
  const [translateTesting, setTranslateTesting] = useState(false)
  const [translateTestResult, setTranslateTestResult] = useState<AiTestResult | null>(null)
  const [translateError, setTranslateError] = useState<string | null>(null)
  const [ttsConfig, setTtsConfig] = useState<TtsConfig | null>(null)
  const [ttsError, setTtsError] = useState<string | null>(null)
  const [ttsCache, setTtsCache] = useState<TtsCacheInfo>({ files: 0, bytes: 0 })
  const [closing, setClosing] = useState(false)
  const [confirmClose, setConfirmClose] = useState(false)
  const [copiedPath, setCopiedPath] = useState(false)
  /** 右栏二级菜单里当前高亮的分组 */
  const [activeSection, setActiveSection] = useState('')

  const scrollRef = useRef<HTMLDivElement | null>(null)
  const closingRef = useRef(false)
  const closeTimerRef = useRef<number | null>(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  const initialAiRef = useRef<AiConfig | null>(null)
  const autoPlayedRef = useRef(false)
  const tabRefs = useRef<Partial<Record<SettingsTab, HTMLButtonElement | null>>>({})
  const recordingShortcutRef = useRef<ShortcutAction | null>(null)
  const reduced = useReducedMotion()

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

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      if (recordingShortcutRef.current) return
      event.preventDefault()
      event.stopPropagation()
      requestCloseRef.current()
    }
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      if (closeTimerRef.current) window.clearTimeout(closeTimerRef.current)
    }
  }, [])

  useEffect(() => {
    void (async () => {
      try {
        const [config, dir, interactionSettings, shortcutMap, freeTranslateCfg] = await Promise.all([
          window.api.ai.getConfig(),
          window.api.app.getDataDir(),
          window.api.settings.getInteraction(),
          // 快捷键表读不出来（老主进程 / 本地存储坏）也不能让整页卡住
          window.api.settings.getShortcuts().catch(() => DEFAULT_SHORTCUTS),
          window.api.translate?.getConfig?.().catch(() => DEFAULT_FREE_TRANSLATE) ??
            Promise.resolve(DEFAULT_FREE_TRANSLATE)
        ])
        setBaseUrl(config.baseUrl)
        setModel(config.model)
        setThinking(config.thinking)
        setHasKey(config.hasKey)
        setPromptDrafts(toPromptDrafts(config.prompts))
        initialAiRef.current = config
        setDataDir(dir)
        setInteraction(interactionSettings)
        setFreeTranslate(freeTranslateCfg)
        const cleanShortcuts = sanitizeShortcuts(shortcutMap)
        setShortcuts(cleanShortcuts)
        setShortcutsSnapshot(cleanShortcuts)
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
  const normalizedDraftPrompts = useMemo(() => normalizeAiPrompts(promptDrafts), [promptDrafts])
  const promptsDirty =
    initialAi !== null &&
    (normalizedDraftPrompts.explain !== initialAi.prompts.explain ||
      normalizedDraftPrompts.word !== initialAi.prompts.word ||
      normalizedDraftPrompts.backbone !== initialAi.prompts.backbone)
  const aiDirty =
    initialAi !== null &&
    (baseUrl !== initialAi.baseUrl ||
      model !== initialAi.model ||
      thinking !== initialAi.thinking ||
      apiKey.trim().length > 0 ||
      promptsDirty)

  useCloseGuard(aiDirty, '设置页里的模型配置还有未保存的修改')

  const updatePromptDraft = (kind: AiPromptKind, value: string): void => {
    setPromptSavedNotice(null)
    setPromptDrafts((prev) => ({ ...prev, [kind]: value }))
  }

  const resetPromptDraft = (kind: AiPromptKind): void => {
    setPromptSavedNotice(null)
    setPromptDrafts((prev) => ({ ...prev, [kind]: DEFAULT_AI_SYSTEM_PROMPTS[kind] }))
  }

  const save = async (): Promise<AiConfig | null> => {
    setSaving(true)
    setError(null)
    setPromptSavedNotice(null)
    try {
      const config = await window.api.ai.saveConfig({
        baseUrl,
        model,
        thinking,
        // 留空表示不改动已保存的 Key（界面上永远不回显明文）
        apiKey: apiKey.trim() ? apiKey.trim() : undefined,
        prompts: normalizedDraftPrompts
      })
      setBaseUrl(config.baseUrl)
      setModel(config.model)
      setThinking(config.thinking)
      setHasKey(config.hasKey)
      setApiKey('')
      setPromptDrafts(toPromptDrafts(config.prompts))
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

  const savePrompts = async (): Promise<void> => {
    const saved = await save()
    if (saved) {
      setPromptSavedNotice('提示词已保存，后续 AI 精读将立即按新提示词生效。')
    }
  }

  const test = async (): Promise<void> => {
    setTesting(true)
    setResult(null)
    try {
      const saved = await save()
      if (!saved) return
      setResult(await window.api.ai.test())
    } finally {
      setTesting(false)
    }
  }

  const clearAiKey = async (): Promise<void> => {
    setSaving(true)
    setError(null)
    setResult(null)
    try {
      const config = await window.api.ai.saveConfig({
        baseUrl,
        model,
        thinking,
        apiKey: ''
      })
      setBaseUrl(config.baseUrl)
      setModel(config.model)
      setThinking(config.thinking)
      setHasKey(config.hasKey)
      setApiKey('')
      initialAiRef.current = config
      onSaved?.(config)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setSaving(false)
    }
  }

  const updateFreeTranslate = async (patch: Partial<FreeTranslateConfig>): Promise<void> => {
    const prev = freeTranslate
    setTranslateError(null)
    setTranslateTestResult(null)
    setFreeTranslate({ ...prev, ...patch })
    try {
      const saved = await window.api.translate.saveConfig(patch)
      setFreeTranslate(saved)
    } catch (e) {
      setFreeTranslate(prev)
      setTranslateError(e instanceof Error ? e.message : String(e))
    }
  }

  const testFreeTranslate = async (): Promise<void> => {
    setTranslateTesting(true)
    setTranslateTestResult(null)
    setTranslateError(null)
    try {
      setTranslateTestResult(await window.api.translate.test())
    } catch (e) {
      setTranslateTestResult({
        ok: false,
        message: e instanceof Error ? e.message : String(e)
      })
    } finally {
      setTranslateTesting(false)
    }
  }

  const discardAndClose = (): void => {
    const initial = initialAiRef.current
    if (initial) {
      setBaseUrl(initial.baseUrl)
      setModel(initial.model)
      setThinking(initial.thinking)
      setPromptDrafts(toPromptDrafts(initial.prompts))
    }
    setApiKey('')
    setPromptSavedNotice(null)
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
   */
  const sections = useMemo((): Array<{ id: string; label: string }> => {
    if (activeTab === 'appearance') {
      return [
        { id: 'settings-sec-theme', label: '主题' },
        { id: 'settings-sec-motion', label: '开书 / 合书动画' },
        { id: 'settings-sec-layout', label: '阅读器布局' },
        { id: 'settings-sec-note-style', label: '高亮样式' },
        { id: 'settings-sec-selection', label: '划词交互' },
        { id: 'settings-sec-keys', label: '快捷键' }
      ]
    }
    if (activeTab === 'model') {
      return shell === 'electron'
        ? [
            { id: 'settings-sec-translate', label: '免费句子翻译' },
            { id: 'settings-sec-ai', label: '自定义 AI（可选）' },
            { id: 'settings-sec-prompts', label: 'AI 精读提示词' }
          ]
        : [
            { id: 'settings-sec-translate', label: '免费句子翻译' },
            { id: 'settings-sec-ai', label: '自定义 AI（可选）' },
            { id: 'settings-sec-prompts', label: 'AI 精读提示词' },
            { id: 'settings-sec-log', label: '诊断日志' }
          ]
    }
    if (activeTab === 'dictionary') {
      return [
        { id: 'settings-sec-dict-lookup', label: '快捷查词' },
        { id: 'settings-sec-dict-pack', label: '离线词库与词包' }
      ]
    }
    if (activeTab === 'backup') {
      return [
        { id: 'settings-sec-backup', label: '备份 / 恢复' },
        { id: 'settings-sec-auto-backup', label: '自动备份与提醒' },
        { id: 'settings-sec-storage', label: '存储与缓存' }
      ]
    }
    if (activeTab === 'about') {
      return shell === 'electron'
        ? [
            { id: 'settings-sec-about-version', label: '版本与更新' },
            { id: 'settings-sec-about-diag', label: '诊断与排障' }
          ]
        : [{ id: 'settings-sec-about-version', label: '版本与更新' }]
    }
    return [
      { id: 'settings-sec-tts-engine', label: '朗读引擎' },
      { id: 'settings-sec-tts-voice', label: '音色与语速' },
      { id: 'settings-sec-tts-auto', label: '自动发音' }
    ]
  }, [activeTab, shell])

  const sectionsRef = useRef(sections)
  sectionsRef.current = sections
  const activeSectionRef = useRef(activeSection)
  activeSectionRef.current = activeSection
  const jumpTargetRef = useRef<string | null>(null)
  const jumpTimerRef = useRef<number | null>(null)

  useEffect(() => {
    jumpTargetRef.current = null
    if (jumpTimerRef.current) {
      window.clearTimeout(jumpTimerRef.current)
      jumpTimerRef.current = null
    }
    scrollRef.current?.scrollTo({ top: 0 })
    setActiveSection(sectionsRef.current[0]?.id ?? '')
  }, [activeTab])

  useEffect(() => {
    if (sections.some((section) => section.id === activeSection)) return
    setActiveSection(sections[0]?.id ?? '')
  }, [sections, activeSection])

  useEffect(() => {
    const scroller = scrollRef.current
    if (!scroller) return
    let frame = 0
    const isAtBottom = (): boolean =>
      scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2

    const measure = (): void => {
      frame = 0
      const base = scroller.getBoundingClientRect().top
      let current = sections[0]?.id ?? ''
      if (isAtBottom()) {
        current = sections[sections.length - 1]?.id ?? current
      } else {
        for (const section of sections) {
          const el = document.getElementById(section.id)
          if (!el) continue
          if (el.getBoundingClientRect().top - base <= 30) current = section.id
        }
      }
      if (current === activeSectionRef.current) return
      setActiveSection(current)
    }

    const onScroll = (): void => {
      const target = jumpTargetRef.current
      if (target) {
        const el = document.getElementById(target)
        const base = scroller.getBoundingClientRect().top
        const arrived =
          !el || isAtBottom() || Math.abs(el.getBoundingClientRect().top - base - 6) <= 2
        if (!arrived) return
        jumpTargetRef.current = null
        if (jumpTimerRef.current) {
          window.clearTimeout(jumpTimerRef.current)
          jumpTimerRef.current = null
        }
        measure()
        return
      }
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

  const jumpToSection = (id: string): void => {
    const scroller = scrollRef.current
    const el = document.getElementById(id)
    if (!scroller || !el) return
    setActiveSection(id)
    activeSectionRef.current = id

    const maxTop = scroller.scrollHeight - scroller.clientHeight
    const top = Math.max(
      0,
      Math.min(
        el.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - 6,
        maxTop
      )
    )
    if (Math.abs(scroller.scrollTop - top) < 1) {
      jumpTargetRef.current = null
      return
    }
    jumpTargetRef.current = id
    if (jumpTimerRef.current) window.clearTimeout(jumpTimerRef.current)
    jumpTimerRef.current = window.setTimeout(() => {
      jumpTimerRef.current = null
      jumpTargetRef.current = null
    }, 800)
    scroller.scrollTo({ top, behavior: reduced ? 'auto' : 'smooth' })
  }

  const sectionOrder = useMemo(() => sections.map((section) => section.id), [sections])

  const navThumb = useSlidingThumb({
    value: activeTab,
    order: tabOrder,
    onChange: (next) => {
      setActiveTab(next)
      setConfirmClose(false)
    },
    orientation: 'auto',
    handleKeyboard: false,
    layoutKey: aiDirty ? 1 : 0
  })

  const subnavThumb = useSlidingThumb({
    value: activeSection,
    order: sectionOrder,
    onChange: jumpToSection,
    resetKey: activeTab,
    orientation: 'vertical'
  })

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

  const backdropProps = useBackdropDismiss(() => requestClose(), closing)

  return (
    <div
      className={`modal-backdrop${closing ? ' is-closing' : ''}`}
      {...backdropProps}
      role="presentation"
    >
      <div
        className="modal modal--settings"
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
            ref={navThumb.trackRef}
            className={`settings-nav${navThumb.scrubbing ? ' is-scrubbing' : ''}`}
            role="tablist"
            aria-label="设置分类"
            aria-orientation="vertical"
            onKeyDown={onTabKeyDown}
            onPointerDown={navThumb.trackProps.onPointerDown}
          >
            <SlidingThumb thumbProps={navThumb.thumbProps} />
            {tabs.map((tab) => {
              const active = activeTab === tab.id
              const setNavItemRef = navThumb.setItemRef(tab.id)
              return (
                <button
                  key={tab.id}
                  ref={(el) => {
                    tabRefs.current[tab.id] = el
                    setNavItemRef(el)
                  }}
                  id={`settings-tab-${tab.id}`}
                  className={`settings-nav__item${active ? ' is-active' : ''}`}
                  role="tab"
                  aria-selected={active}
                  aria-controls={`settings-panel-${tab.id}`}
                  tabIndex={active ? 0 : -1}
                  title={tab.id === 'model' && aiDirty ? '有未保存的修改' : undefined}
                  onClick={() => {
                    if (navThumb.shouldSuppressClick()) return
                    setActiveTab(tab.id)
                    setConfirmClose(false)
                  }}
                >
                  <span className="sliding-item__inner">
                    <Icon name={tab.icon} size={15} />
                    <span className="settings-nav__text">
                      <span className="settings-nav__label">{tab.label}</span>
                      <span className="settings-nav__hint">{tab.hint}</span>
                    </span>
                    {tab.id === 'model' && aiDirty && (
                      <span className="settings-nav__dot" aria-hidden="true" />
                    )}
                  </span>
                </button>
              )
            })}
          </nav>

          {/* 二级菜单：当前分类里的分组，点一下滚过去，滚动时跟着高亮 */}
          <nav
            ref={subnavThumb.trackRef}
            className={`settings-subnav${subnavThumb.scrubbing ? ' is-scrubbing' : ''}`}
            aria-label="当前分类的分组"
            {...subnavThumb.trackProps}
          >
            <SlidingThumb thumbProps={subnavThumb.thumbProps} />
            {sections.map((section) => (
              <button
                key={section.id}
                ref={subnavThumb.setItemRef(section.id)}
                className={`settings-subnav__item${
                  activeSection === section.id ? ' is-active' : ''
                }`}
                onClick={() => {
                  if (subnavThumb.shouldSuppressClick()) return
                  jumpToSection(section.id)
                }}
              >
                <span className="sliding-item__inner">{section.label}</span>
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
                {activeTab === 'appearance' && (
                  <SettingsAppearanceTab
                    shell={shell}
                    loading={loading}
                    reduced={reduced}
                    theme={theme}
                    interaction={interaction}
                    setInteraction={setInteraction}
                    shortcuts={shortcuts}
                    setShortcuts={setShortcuts}
                    recordingShortcutRef={recordingShortcutRef}
                    autoPlayedRef={autoPlayedRef}
                  />
                )}
                {activeTab === 'model' && (
                  <SettingsModelTab
                    shell={shell}
                    loading={loading}
                    freeTranslate={freeTranslate}
                    onUpdateFreeTranslate={updateFreeTranslate}
                    translateTesting={translateTesting}
                    translateTestResult={translateTestResult}
                    translateError={translateError}
                    onTestFreeTranslate={testFreeTranslate}
                    baseUrl={baseUrl}
                    setBaseUrl={setBaseUrl}
                    model={model}
                    setModel={setModel}
                    apiKey={apiKey}
                    setApiKey={setApiKey}
                    thinking={thinking}
                    setThinking={setThinking}
                    hasKey={hasKey}
                    saving={saving}
                    testing={testing}
                    result={result}
                    error={error}
                    onSave={save}
                    onTest={test}
                    onClearKey={clearAiKey}
                    promptDrafts={promptDrafts}
                    normalizedPrompts={normalizedDraftPrompts}
                    promptsDirty={promptsDirty}
                    promptSavedNotice={promptSavedNotice}
                    onUpdatePrompt={updatePromptDraft}
                    onResetPrompt={resetPromptDraft}
                    onSavePrompts={savePrompts}
                  />
                )}
                {activeTab === 'dictionary' && (
                  <SettingsDictionaryTab
                    shell={shell}
                    loading={loading}
                    interaction={interaction}
                    setInteraction={setInteraction}
                  />
                )}
                {activeTab === 'tts' && (
                  <SettingsTtsTab
                    shell={shell}
                    loading={loading}
                    ttsConfig={ttsConfig}
                    setTtsConfig={setTtsConfig}
                    ttsError={ttsError}
                    setTtsError={setTtsError}
                    ttsCache={ttsCache}
                    setTtsCache={setTtsCache}
                  />
                )}
                {activeTab === 'backup' && <SettingsBackupTab />}
                {activeTab === 'about' && <SettingsAboutTab shell={shell} />}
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

            <div className="settings-meta">
              <span className="settings-meta__path">
                数据目录：
                <code title={dataDir}>{dataDir || '读取中…'}</code>
              </span>
              {shell === 'electron' && dataDir && (
                <div className="settings-meta__actions">
                  <button
                    type="button"
                    className="btn btn--ghost btn--small"
                    onClick={() => void window.api.app.openDataDir()}
                  >
                    打开目录
                  </button>
                  <button
                    type="button"
                    className="btn btn--ghost btn--small"
                    onClick={() => {
                      void navigator.clipboard?.writeText(dataDir).then(() => {
                        setCopiedPath(true)
                        window.setTimeout(() => setCopiedPath(false), 1800)
                      })
                    }}
                  >
                    {copiedPath ? '已复制' : '复制路径'}
                  </button>
                  <button
                    type="button"
                    className="btn btn--ghost btn--small"
                    onClick={() => void window.api.app.openLogsDir()}
                  >
                    日志目录
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
