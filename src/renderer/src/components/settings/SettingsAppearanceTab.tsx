/**
 * 设置页 · 界面（主题、开合动效、固定分栏、高亮样式、划词交互、快捷键）标签页。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { MutableRefObject } from 'react'
import type {
  BookMotion,
  HighlightColor,
  HighlightStyle,
  HoverBoldColor,
  HoverEffect,
  InteractionSettings,
  ReaderTheme,
  SelectionModifier,
  WordHitMode
} from '@core/types'
import {
  HIGHLIGHT_COLORS,
  HIGHLIGHT_STYLES,
  HOVER_BOLD_COLORS,
  HOVER_EFFECTS,
  WORD_HIT_MODES
} from '@core/types'
import {
  DEFAULT_SHORTCUTS,
  SHORTCUT_GROUPS,
  SHORTCUT_LABELS,
  SHORTCUT_ROW_LABELS,
  assignShortcut,
  bindingFromEvent,
  formatBinding,
  type KeyBinding,
  type ShortcutAction,
  type ShortcutMap
} from '@core/shortcuts'
import {
  setAppearanceDictCardTilt,
  setAppearanceFollowSystemTheme,
  setAppearanceLibraryCardFloat,
  setAppearanceMotion,
  setAppearanceNoteColor,
  setAppearanceNoteStyle,
  setAppearancePinPanels,
  setAppearanceReopenLastBook,
  setAppearanceTheme,
  useAppearance
} from '../../lib/appearance'
import { BOOK_MOTION_SPECS } from '../../lib/book-motion'
import { setShortcutsSnapshot } from '../../lib/shortcuts-store'
import type { Shell } from '../../platform'
import BookMotionPicker from '../BookMotionPicker'
import { Icon } from '../Icon'
import {
  HOVER_BOLD_COLOR_LABEL,
  HOVER_EFFECT_LABEL,
  MODIFIERS,
  NOTE_COLOR_LABEL,
  NOTE_STYLE_LABEL,
  SettingsLoadingHint,
  THEMES,
  WORD_HIT_MODE_LABEL
} from './SettingsShared'

interface SettingsAppearanceTabProps {
  shell: Shell
  loading: boolean
  reduced: boolean
  theme?: ReaderTheme
  interaction: InteractionSettings
  setInteraction: (next: InteractionSettings) => void
  shortcuts: ShortcutMap
  setShortcuts: (next: ShortcutMap) => void
  recordingShortcutRef: MutableRefObject<ShortcutAction | null>
  autoPlayedRef: MutableRefObject<boolean>
}

export default function SettingsAppearanceTab({
  shell,
  loading,
  reduced,
  theme,
  interaction,
  setInteraction,
  shortcuts,
  setShortcuts,
  recordingShortcutRef,
  autoPlayedRef
}: SettingsAppearanceTabProps): React.JSX.Element {
  const appearance = useAppearance()
  const [recordingShortcut, setRecordingShortcut] = useState<ShortcutAction | null>(null)
  const [shortcutNotice, setShortcutNotice] = useState<string | null>(null)
  const [shortcutError, setShortcutError] = useState<string | null>(null)
  const [appearanceError, setAppearanceError] = useState<string | null>(null)
  const [pinPanelsError, setPinPanelsError] = useState<string | null>(null)
  const [interactionError, setInteractionError] = useState<string | null>(null)
  const [themeError, setThemeError] = useState<string | null>(null)
  const [noteStyleError, setNoteStyleError] = useState<string | null>(null)

  recordingShortcutRef.current = recordingShortcut
  useEffect(
    () => () => {
      recordingShortcutRef.current = null
    },
    [recordingShortcutRef]
  )

  const shortcutsRef = useRef(shortcuts)
  shortcutsRef.current = shortcuts

  const applyShortcut = useCallback(
    async (action: ShortcutAction, binding: KeyBinding | null): Promise<void> => {
      setRecordingShortcut(null)
      setShortcutError(null)
      const res = assignShortcut(shortcutsRef.current, action, binding)
      setShortcuts(res.map)
      setShortcutsSnapshot(res.map)
      if (!binding) {
        setShortcutNotice(`已解绑「${SHORTCUT_LABELS[action]}」。`)
      } else if (res.cleared.length) {
        setShortcutNotice(
          `「${SHORTCUT_LABELS[action]}」改成 ${formatBinding(binding)}；` +
            res.cleared.map((item) => `「${SHORTCUT_LABELS[item]}」的键已解除`).join('、')
        )
      } else {
        setShortcutNotice(null)
      }
      try {
        const saved = await window.api.settings.saveShortcuts(res.map)
        setShortcuts(saved)
        setShortcutsSnapshot(saved)
      } catch (e) {
        setShortcutError(`保存快捷键失败：${e instanceof Error ? e.message : String(e)}`)
      }
    },
    [setShortcuts]
  )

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
    setShortcutsSnapshot(DEFAULT_SHORTCUTS)
    setShortcutNotice('已恢复默认键位。')
    try {
      const saved = await window.api.settings.saveShortcuts(DEFAULT_SHORTCUTS)
      setShortcuts(saved)
      setShortcutsSnapshot(saved)
    } catch (e) {
      setShortcutError(`恢复默认失败：${e instanceof Error ? e.message : String(e)}`)
    }
  }

  const saveInteractionNext = async (next: InteractionSettings): Promise<void> => {
    const prev = interaction
    setInteractionError(null)
    setInteraction(next)
    try {
      const saved = await window.api.settings.saveInteraction(next)
      setInteraction(saved)
    } catch {
      setInteraction(prev)
      setInteractionError('没能保存划词设置，已恢复上一个选择。')
    }
  }

  const changeModifier = (modifier: SelectionModifier): Promise<void> =>
    saveInteractionNext({ ...interaction, sentenceModifier: modifier })
  const changeParagraphSelection = (enabled: boolean): Promise<void> =>
    saveInteractionNext({ ...interaction, paragraphSelection: enabled })
  const changeHoverInk = (enabled: boolean): Promise<void> =>
    saveInteractionNext({ ...interaction, hoverInk: enabled })
  const changeAltHoverGloss = (enabled: boolean): Promise<void> =>
    saveInteractionNext({ ...interaction, altHoverGloss: enabled })
  const changeEncounterHint = (enabled: boolean): Promise<void> =>
    saveInteractionNext({ ...interaction, encounterHint: enabled })
  const changeInstantAdd = (enabled: boolean): Promise<void> =>
    saveInteractionNext({ ...interaction, instantAdd: enabled })
  const changeHoverEffect = (effect: HoverEffect): Promise<void> =>
    saveInteractionNext({ ...interaction, hoverEffect: effect })
  const changeHoverBoldColor = (color: HoverBoldColor): Promise<void> =>
    saveInteractionNext({ ...interaction, hoverBoldColor: color })
  const changeWordHitMode = (mode: WordHitMode): Promise<void> =>
    saveInteractionNext({ ...interaction, wordHitMode: mode })

  const changeTheme = async (next: ReaderTheme): Promise<void> => {
    setThemeError(null)
    try {
      await setAppearanceTheme(next)
    } catch {
      setThemeError('没能保存主题切换，已恢复上一个选择。')
    }
  }

  const changeFollowSystemTheme = async (): Promise<void> => {
    setThemeError(null)
    try {
      await setAppearanceFollowSystemTheme(true)
    } catch {
      setThemeError('没能开启跟随系统主题，已恢复上一个选择。')
    }
  }

  const changeReopenLastBook = async (enabled: boolean): Promise<void> => {
    setPinPanelsError(null)
    try {
      await setAppearanceReopenLastBook(enabled)
    } catch {
      setPinPanelsError('没能保存启动恢复设置，已恢复上一个选择。')
    }
  }

  const changeNoteStyle = async (style: HighlightStyle): Promise<void> => {
    setNoteStyleError(null)
    try {
      await setAppearanceNoteStyle(style)
    } catch {
      setNoteStyleError('没能保存高亮样式，已恢复上一个选择。')
    }
  }

  const changeNoteColor = async (color: HighlightColor): Promise<void> => {
    setNoteStyleError(null)
    try {
      await setAppearanceNoteColor(color)
    } catch {
      setNoteStyleError('没能保存高亮颜色，已恢复上一个选择。')
    }
  }

  const changeDictCardTilt = async (enabled: boolean): Promise<void> => {
    setInteractionError(null)
    try {
      await setAppearanceDictCardTilt(enabled)
    } catch {
      setInteractionError('没能保存查词悬浮设置，已恢复上一个选择。')
    }
  }

  const changeLibraryCardFloat = async (enabled: boolean): Promise<void> => {
    setAppearanceError(null)
    try {
      await setAppearanceLibraryCardFloat(enabled)
    } catch {
      setAppearanceError('没能保存书库卡片浮动设置，已恢复上一个选择。')
    }
  }

  const changePinPanels = async (enabled: boolean): Promise<void> => {
    setPinPanelsError(null)
    try {
      await setAppearancePinPanels(enabled)
    } catch {
      setPinPanelsError('没能保存宽屏固定分栏设置，已恢复上一个选择。')
    }
  }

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

  const selectedMotionName = BOOK_MOTION_SPECS[appearance.motion].name
  const customMotion = appearance.motion !== 'paper'

  return (
    <>
      <section className="settings-section" id="settings-sec-theme">
        <h3 className="settings-section__title">
          <Icon name="appearance" size={13} />
          主题
        </h3>
        <p className="settings-hint">
          三档配色同时作用于书库、设置页和阅读器，也支持跟随系统深浅色自动切换。
        </p>
        <div className="settings-modifiers" role="group" aria-label="全局主题">
          {THEMES.map((item) => {
            const active = !appearance.followSystemTheme && appearance.theme === item.key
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
          <button
            type="button"
            className={`settings-theme-option${appearance.followSystemTheme ? ' is-active' : ''}`}
            data-theme-option="system"
            aria-pressed={appearance.followSystemTheme}
            onClick={() => void changeFollowSystemTheme()}
          >
            <span
              className="settings-theme-option__swatch settings-theme-option__swatch--system"
              aria-hidden="true"
            />
            跟随系统
            {appearance.followSystemTheme
              ? `（当前${appearance.theme === 'dark' ? '夜间' : '纸白'}）`
              : ''}
          </button>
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
            <button className="settings-section__action" onClick={() => void resetMotion()}>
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
          theme={theme ?? appearance.theme}
          reduced={reduced}
          autoPlay={!autoPlayedRef.current}
          onAutoPlayed={() => {
            autoPlayedRef.current = true
          }}
          onSelect={(motion) => void chooseMotion(motion)}
        />
        <div className="field" data-setting="libraryCardFloat">
          <span className="field__label">书库卡片浮动效果</span>
          <div className="settings-modifiers" role="group" aria-label="书库卡片浮动效果">
            {[true, false].map((enabled) => (
              <button
                key={String(enabled)}
                type="button"
                className={`btn btn--small${appearance.libraryCardFloat === enabled ? ' is-active' : ''}`}
                data-library-card-float={String(enabled)}
                aria-pressed={appearance.libraryCardFloat === enabled}
                onClick={() => void changeLibraryCardFloat(enabled)}
              >
                {enabled ? '开' : '关'}
              </button>
            ))}
          </div>
          <span className="field__hint">
            默认开。关闭后，书库书卡悬停时不上浮、不扫光，减少视觉晃动；选即保存。
          </span>
        </div>
        {appearanceError && (
          <div className="notice notice--bad" role="alert">
            {appearanceError}
          </div>
        )}
      </section>

      <section className="settings-section" id="settings-sec-layout">
        <h3 className="settings-section__title">
          <Icon name="appearance" size={13} />
          阅读器布局
        </h3>
        <p className="settings-hint">
          宽屏阅读时，把查词 / AI / 笔记面板停靠到正文右侧一栏：点词、翻页时原地刷新，
          不再浮在书页上挡字。窄窗口仍然按原来的浮层显示。
        </p>

        <div className="field" data-setting="pinPanels">
          <span className="field__label">宽屏固定分栏</span>
          <div className="settings-modifiers" role="group" aria-label="宽屏固定分栏">
            {[true, false].map((enabled) => (
              <button
                key={String(enabled)}
                type="button"
                className={`btn btn--small${appearance.pinPanels === enabled ? ' is-active' : ''}`}
                data-pin-panels={String(enabled)}
                aria-pressed={appearance.pinPanels === enabled}
                onClick={() => void changePinPanels(enabled)}
              >
                {enabled ? '开' : '关'}
              </button>
            ))}
          </div>
          <span className="field__hint">
            默认关。开启后，窗口宽度 ≥ 1200px 时查词 / AI / 笔记面板的头部会出现「固定到右侧」按钮，
            点一下停靠到右侧分栏（同一时间只停靠一个面板），再点「取消固定」回到浮窗。
            <br />
            停靠时正文页收窄、翻页与页码按收窄后的版心计算，分栏不参与翻页截图。
          </span>
        </div>

        <div className="field" data-setting="reopenLastBook">
          <span className="field__label">启动时恢复上次阅读的书</span>
          <div className="settings-modifiers" role="group" aria-label="启动时恢复上次阅读的书">
            {[true, false].map((enabled) => (
              <button
                key={String(enabled)}
                type="button"
                className={`btn btn--small${appearance.reopenLastBook === enabled ? ' is-active' : ''}`}
                aria-pressed={appearance.reopenLastBook === enabled}
                onClick={() => void changeReopenLastBook(enabled)}
              >
                {enabled ? '开' : '关'}
              </button>
            ))}
          </div>
          <span className="field__hint">
            默认开。如果关闭软件时正在阅读某本书，下次启动会直接回到那本书；先退回书库再关闭，则下次停在书库。
          </span>
        </div>

        {pinPanelsError && (
          <div className="notice notice--bad" role="alert">
            {pinPanelsError}
          </div>
        )}
      </section>

      <section className="settings-section" id="settings-sec-note-style">
        <h3 className="settings-section__title">
          <Icon name="highlight" size={13} />
          高亮样式
        </h3>
        <p className="settings-hint">
          新建高亮时的默认显示样式与颜色，选中后立即保存；
          已经存在的每一条仍可以在「高亮」面板里单独改。
        </p>

        <div className="field" data-setting="noteStyle">
          <span className="field__label">默认样式</span>
          <div className="settings-modifiers" role="group" aria-label="高亮默认样式">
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
                    高亮
                  </span>
                  {NOTE_STYLE_LABEL[style]}
                </button>
              )
            })}
          </div>
        </div>

        <div className="field" data-setting="noteColor">
          <span className="field__label">默认颜色</span>
          <div className="settings-note-colors" role="group" aria-label="高亮默认颜色">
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
          <SettingsLoadingHint text="读取中…" />
        ) : shell === 'electron' ? (
          <>
            <div className="field" data-setting="hoverInk">
              <span className="field__label">悬停单词效果</span>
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
                默认开。只影响普通悬停：关掉后鼠标移到词上不再显示悬停效果，
                按住 Shift / Alt / Ctrl 的整句与 Ctrl+Shift 的整段扩选仍然照常显示（同步使用下方所选样式）。
              </span>
            </div>

            <div className="field" data-setting="altHoverGloss">
              <span className="field__label">Alt 悬停微型释义</span>
              <div className="settings-modifiers">
                {[true, false].map((enabled) => (
                  <button
                    key={String(enabled)}
                    className={`btn btn--small${interaction.altHoverGloss === enabled ? ' is-active' : ''}`}
                    onClick={() => void changeAltHoverGloss(enabled)}
                  >
                    {enabled ? '开' : '关'}
                  </button>
                ))}
              </div>
              <span className="field__hint">
                默认开。按住 Alt 把鼠标停在英文单词上约 0.25 秒，词上方浮出一行中文释义；
                松开 Alt、移开、滚动、翻页或按 Esc 立即消失，不弹划词菜单。把「选中整句的修饰键」
                设成 Alt 时本项让位给整句扩选（避免两个手势打架）。
              </span>
            </div>

            <div className="field" data-setting="hoverEffect">
              <span className="field__label">悬停效果样式</span>
              <div
                className={`settings-modifiers${!interaction.hoverInk ? ' is-muted' : ''}`}
                role="group"
                aria-label="悬停单词视觉样式"
              >
                {HOVER_EFFECTS.map((effect) => {
                  const active = interaction.hoverEffect === effect
                  const sampleClass =
                    effect === 'bold'
                      ? `settings-hover-sample settings-hover-sample--bold settings-hover-sample--bold-${interaction.hoverBoldColor}`
                      : `settings-hover-sample settings-hover-sample--${effect}`
                  return (
                    <button
                      key={effect}
                      type="button"
                      className={`btn btn--small settings-hover-option${active ? ' is-active' : ''}`}
                      data-hover-effect={effect}
                      aria-pressed={active}
                      onClick={() => void changeHoverEffect(effect)}
                    >
                      <span className={sampleClass} aria-hidden="true">
                        Aa
                      </span>
                      {HOVER_EFFECT_LABEL[effect]}
                    </button>
                  )
                })}
              </div>
              {interaction.hoverEffect === 'bold' && (
                <div
                  className={`settings-hover-sub${!interaction.hoverInk ? ' is-muted' : ''}`}
                  data-setting="hoverBoldColor"
                >
                  <span className="settings-hover-sub__label">加粗文字配色</span>
                  <div className="settings-modifiers" role="group" aria-label="字体加粗配色">
                    {HOVER_BOLD_COLORS.map((color) => {
                      const active = interaction.hoverBoldColor === color
                      return (
                        <button
                          key={color}
                          type="button"
                          className={`btn btn--small settings-hover-color${active ? ' is-active' : ''}`}
                          data-hover-bold-color={color}
                          aria-pressed={active}
                          onClick={() => void changeHoverBoldColor(color)}
                        >
                          <span
                            className={`settings-hover-color__dot settings-hover-color__dot--${color}`}
                            aria-hidden="true"
                          />
                          {HOVER_BOLD_COLOR_LABEL[color]}
                        </button>
                      )
                    })}
                  </div>
                  <span className="field__hint">
                    不改变字符真实字宽，不会引起文字抖动或重新换行；配色随白纸 / 米黄 / 夜间主题自动调整。
                  </span>
                </div>
              )}
              <span className="field__hint">
                {interaction.hoverInk
                  ? '荧光底色：柔和圆角水彩衬底；字体加粗变色：原地变色加粗；柔光聚光灯：轻盈渐变光晕（悬停单词与选句/选段同步生效）。'
                  : '悬停效果当前已关闭，上方点「开」后将应用这里选中的样式；按住修饰键选句/选段仍会同步使用该样式。'}
              </span>
            </div>

            <div className="field" data-setting="wordHitMode">
              <span className="field__label">取词命中范围</span>
              <div className="settings-modifiers" role="group" aria-label="鼠标取词命中逻辑">
                {WORD_HIT_MODES.map((mode) => {
                  const active = interaction.wordHitMode === mode
                  return (
                    <button
                      key={mode}
                      type="button"
                      className={`btn btn--small${active ? ' is-active' : ''}`}
                      data-word-hit-mode={mode}
                      aria-pressed={active}
                      onClick={() => void changeWordHitMode(mode)}
                    >
                      {WORD_HIT_MODE_LABEL[mode]}
                    </button>
                  )
                })}
              </div>
              <span className="field__hint">
                宽松（默认）：词周带轻微热区容差，停在词间空格或标点上也会吸附相邻单词。
                <br />
                精准：只有鼠标真正放到单词字母身上才选中（悬停与左键点击保持一致），标点和空格不触发。
              </span>
            </div>

            <div className="field" data-setting="encounterHint">
              <span className="field__label">再遇见提示</span>
              <div className="settings-modifiers">
                {[true, false].map((enabled) => (
                  <button
                    key={String(enabled)}
                    className={`btn btn--small${interaction.encounterHint === enabled ? ' is-active' : ''}`}
                    onClick={() => void changeEncounterHint(enabled)}
                  >
                    {enabled ? '开' : '关'}
                  </button>
                ))}
              </div>
              <span className="field__hint">
                默认开。正在学习 / 待复习的词会在正文里显示极浅的虚线下划线，只标当前页，
                与高亮、笔记的样式区分开；点一下带线的词直接打开查词面板（不弹划词菜单）。
                关掉只影响这条提示，翻页时的「再遇见加成」照常计算。
              </span>
            </div>

            <div className="field" data-setting="instantAdd">
              <span className="field__label">快捷键静默收词</span>
              <div className="settings-modifiers">
                {[true, false].map((enabled) => (
                  <button
                    key={String(enabled)}
                    className={`btn btn--small${interaction.instantAdd === enabled ? ' is-active' : ''}`}
                    onClick={() => void changeInstantAdd(enabled)}
                  >
                    {enabled ? '开' : '关'}
                  </button>
                ))}
              </div>
              <span className="field__hint">
                默认关。打开后，划词菜单 / 查词面板的「加入复习」和快捷键
                「一键收入复习」（默认 <b>A</b>）都直接落库，不再弹预览窗：
                先用本地词库首义或个人释义占位，后台再补 AI 句意与整句翻译；
                底栏页码旁只闪一个「+1 / 已收过」小角标。关掉恢复先预览再落库。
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
                按住它点左键 = 一键翻译这一句（未配 AI Key 时自动用国内免费翻译；已配 AI 时默认进入 AI 精读）。
                <br />
                左键直接查词与鼠标放置查词开关可在「词典配置」中调整。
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

            <div className="field" data-setting="dictCardTilt">
              <span className="field__label">查词卡片悬浮效果</span>
              <div className="settings-modifiers" role="group" aria-label="查词卡片悬浮效果">
                {[true, false].map((enabled) => (
                  <button
                    key={String(enabled)}
                    type="button"
                    className={`btn btn--small${appearance.dictCardTilt === enabled ? ' is-active' : ''}`}
                    data-dict-card-tilt={String(enabled)}
                    aria-pressed={appearance.dictCardTilt === enabled}
                    onClick={() => void changeDictCardTilt(enabled)}
                  >
                    {enabled ? '开' : '关'}
                  </button>
                ))}
              </div>
              <span className="field__hint">
                默认关。打开后，鼠标悬停在查词卡片上时会像复习卡片一样随光标微微浮起与倾斜。
              </span>
            </div>
            {interactionError && (
              <div className="notice notice--bad" role="alert">
                {interactionError}
              </div>
            )}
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
          同页面内若和别的动作撞键，对方的键会自动解除并在下面提示（阅读页与复习页互不冲突）。
          书签默认 <b>M</b>：在有书签的那一页再按一次 = 取消这一页的书签。
        </p>

        {loading ? (
          <SettingsLoadingHint text="读取中…" />
        ) : (
          <div className="shortcut-groups" data-setting="shortcuts">
            {SHORTCUT_GROUPS.map((group) => (
              <div className="shortcut-group" data-shortcut-group={group.id} key={group.id}>
                <div className="shortcut-group__head">
                  <span className="shortcut-group__title">{group.title}</span>
                  <span className="shortcut-group__hint">{group.hint}</span>
                </div>
                <div className="shortcut-list">
                  {group.actions.map((action) => {
                    const binding = shortcuts[action]
                    const recording = recordingShortcut === action
                    const rowLabel = SHORTCUT_ROW_LABELS[action] ?? SHORTCUT_LABELS[action]
                    return (
                      <div className="field field--row shortcut-row" data-shortcut={action} key={action}>
                        <span className="field__label">{rowLabel}</span>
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
                {group.id === 'review' && (
                  <div className="shortcut-group__fixed" aria-label="复习页固定快捷键">
                    <span>
                      <kbd>1</kbd> 不认识 / 选错了
                    </span>
                    <span>
                      <kbd>2</kbd> / <kbd>空格</kbd> 认识 / 下一个
                    </span>
                    <span>
                      <kbd>←</kbd> 撤销
                    </span>
                    <span>
                      <kbd>Esc</kbd> 返回
                    </span>
                  </div>
                )}
              </div>
            ))}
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
          键位只在对应页面生效：在输入框里打字、设置弹窗打开时都不会触发。
        </p>
      </section>
    </>
  )
}
