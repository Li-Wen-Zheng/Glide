/**
 * 界面外观设置的渲染层单一来源。
 *
 * 为什么不用 context / prop 一层层传：设置弹窗挂在 Library 和 Reader 两个
 * 完全不同的分支里，而真正需要读"开合样式 / 全局主题"的是 App。让两边都订阅
 * 同一个模块级 store，比给两棵组件树各加一串 props 更稳，也不会因为外观变化
 * 把整个 Reader 重新渲染一遍。
 *
 * 启动时在 main.tsx 里先 hydrate 再 render，保证用户保存的样式和主题在第一次
 * 开书 / 首屏就生效，而不是先播一帧默认纸页再换。
 *
 * 主题落两处：root 的 `data-theme`（CSS 用它切三档配色）和 localStorage 的
 * boot key（index.html 的内联脚本在样式表之前读它，避免启动闪一下浅色）。
 */

import { useSyncExternalStore } from 'react'
import type {
  AppearanceSettings,
  BookMotion,
  HighlightColor,
  HighlightStyle,
  ReaderTheme,
  ReviewAutoPlayMode,
  SystemTheme
} from '@core/types'
import { DEFAULT_APPEARANCE, normalizeAppearance } from '@core/types'

/** index.html 首屏脚本读的就是这个 key，两处必须逐字一致 */
const BOOT_THEME_KEY = 'glide.boot-theme'

let state: AppearanceSettings = DEFAULT_APPEARANCE
let systemTheme: SystemTheme = 'light'
let systemThemeSubscribed = false
let hydrated = false
let hydrating: Promise<void> | null = null
/** 保存序号：只让最后一次保存的响应落到 store 上，防止旧响应覆盖新选择 */
let saveVersion = 0
/** 保存串行队列：两次快速点击（先 night 再 sepia）按顺序写盘，不会乱序 */
let saveQueue: Promise<void> = Promise.resolve()
const listeners = new Set<() => void>()

function resolveEffectiveTheme(appearance: AppearanceSettings, sysTheme: SystemTheme): ReaderTheme {
  return appearance.followSystemTheme ? sysTheme : appearance.theme
}

function ensureSystemThemeSubscription(): void {
  if (systemThemeSubscribed) return
  systemThemeSubscribed = true
  try {
    window.api?.app?.onSystemThemeChange?.((nextSys) => {
      systemTheme = nextSys === 'dark' ? 'dark' : 'light'
      if (!state.followSystemTheme) return
      const effective = resolveEffectiveTheme(state, systemTheme)
      if (effective !== state.theme) {
        state = { ...state, theme: effective }
        applyTheme(effective)
        emit()
      }
    })
  } catch {
    // 忽略非桌面环境差异
  }
}

function emit(): void {
  for (const listener of listeners) listener()
}

/**
 * 把主题写到根节点。
 *
 * `data-theme` 给 CSS 用（三档配色 / 书库 / 设置弹窗）；`color-scheme` 让滚动条、
 * 输入框、系统控件跟着明暗切换；boot key 留给下一次启动的首屏脚本。
 * localStorage 可能被隐私模式禁用，写失败只影响"下次启动不闪"这一件事，不能抛。
 */
export function applyTheme(theme: ReaderTheme): void {
  try {
    const root = document.documentElement
    root.dataset.theme = theme
    root.style.colorScheme = theme === 'dark' ? 'dark' : 'light'
  } catch {
    // document 已销毁（关窗/卸载）时忽略
  }
  try {
    localStorage.setItem(BOOT_THEME_KEY, theme)
  } catch {
    // 隐私模式 / 配额满：这次会话仍然生效，只是下次启动首屏可能闪一下
  }
}

export function getAppearanceSnapshot(): AppearanceSettings {
  return state
}

export function subscribeAppearance(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/**
 * 读一次持久化设置。失败时保留默认值——外观不是启动的必要条件，
 * 读不到不该把整个界面卡住（主题按默认 light 处理，和 index.html 首屏一致）。
 */
export function hydrateAppearance(): Promise<void> {
  if (hydrated) return Promise.resolve()
  if (hydrating) return hydrating
  hydrating = (async () => {
    ensureSystemThemeSubscription()
    try {
      const [saved, detectedSys] = await Promise.all([
        window.api.settings.getAppearance(),
        window.api.app?.getSystemTheme?.().catch(() => 'light' as SystemTheme) ??
          Promise.resolve('light' as SystemTheme)
      ])
      systemTheme = detectedSys === 'dark' ? 'dark' : 'light'
      const normalized = normalizeAppearance(saved)
      const effectiveTheme = resolveEffectiveTheme(normalized, systemTheme)
      state = { ...normalized, theme: effectiveTheme }
      hydrated = true
      applyTheme(state.theme)
      emit()
    } catch (error) {
      console.warn('读取界面外观设置失败，使用默认纸页', error)
      hydrated = true
      // 主进程 / 浏览器实现读不出来时不要沿用 boot 脚本里的旧值：明确回到默认 light
      applyTheme(DEFAULT_APPEARANCE.theme)
      emit()
    } finally {
      hydrating = null
    }
  })()
  return hydrating
}

/**
 * 选中即保存（乐观更新）。先改本地状态让界面立刻有反馈，失败再回滚。
 *
 * 所有字段（开合样式 / 主题 / 笔记默认样式 / 笔记默认颜色）共用一条串行保存链：
 * 保存序号递增，旧响应（序号落后）直接丢掉，
 * 这样连续点主题时最后停在用户最后选的那一档，而不是被先发后到的响应改回去。
 */
async function patchAppearance(patch: Partial<AppearanceSettings>): Promise<void> {
  if (!hydrated) await hydrateAppearance()

  const previous = state
  const next = { ...state, ...patch }
  // 每个字段都要比：只比 motion/theme 的话，改笔记样式/颜色会被这里当成"没变"直接吞掉，
  // 既不 emit 界面也不保存（点色点没有任何反应）。新增 AppearanceSettings 字段时
  // 必须同步加进这张表——漏掉就等于"这个开关点了没反应"。
  if (
    next.motion === state.motion &&
    next.theme === state.theme &&
    next.followSystemTheme === state.followSystemTheme &&
    next.reopenLastBook === state.reopenLastBook &&
    next.noteStyle === state.noteStyle &&
    next.noteColor === state.noteColor &&
    next.dictCardTilt === state.dictCardTilt &&
    next.libraryCardFloat === state.libraryCardFloat &&
    next.dictAutoPlay === state.dictAutoPlay &&
    next.reviewAutoPlay === state.reviewAutoPlay &&
    next.pinPanels === state.pinPanels
  ) {
    return
  }

  state = next
  // 主题是纯前端表现：先切根节点，保存是否成功不影响这一帧的观感
  if (patch.theme !== undefined || patch.followSystemTheme !== undefined) applyTheme(next.theme)
  emit()

  const version = ++saveVersion
  const task = async (): Promise<void> => {
    // 已经有更新的保存排在后面：它会把最新状态整体写进去，这一次可以省掉
    if (version !== saveVersion) return
    try {
      const saved = await window.api.settings.saveAppearance(state)
      if (version !== saveVersion) return
      const normalized = normalizeAppearance(saved)
      state = { ...normalized, theme: resolveEffectiveTheme(normalized, systemTheme) }
      applyTheme(state.theme)
      emit()
    } catch (error) {
      if (version !== saveVersion) return
      state = previous
      applyTheme(previous.theme)
      emit()
      throw error
    }
  }
  const run = saveQueue.then(task, task)
  // 队列自身不因一次失败断掉（失败由 run 的调用方感知）
  saveQueue = run.then(
    () => undefined,
    () => undefined
  )
  return run
}

/** 选中开合样式即保存（一套样式同时决定开与合，只写一个值） */
export async function setAppearanceMotion(motion: BookMotion): Promise<void> {
  await patchAppearance({ motion })
}

/** 切全局主题：书库 / 设置 / 阅读器一起换，关闭跟随系统，并写 boot key 供下次启动首屏用 */
export async function setAppearanceTheme(theme: ReaderTheme): Promise<void> {
  await patchAppearance({ theme, followSystemTheme: false })
}

/** 开启「跟随系统深浅色」：立即同步当前系统明暗并监听后续变化 */
export async function setAppearanceFollowSystemTheme(enabled: boolean): Promise<void> {
  ensureSystemThemeSubscription()
  if (enabled) {
    try {
      const detected = await window.api.app?.getSystemTheme?.()
      if (detected === 'dark' || detected === 'light') systemTheme = detected
    } catch {
      // 使用现有 systemTheme
    }
    await patchAppearance({ followSystemTheme: true, theme: systemTheme })
  } else {
    await patchAppearance({ followSystemTheme: false })
  }
}

/** 启动时是否自动恢复上次关闭前正在阅读的书 */
export async function setAppearanceReopenLastBook(enabled: boolean): Promise<void> {
  await patchAppearance({ reopenLastBook: enabled })
}

/**
 * 新建笔记的默认显示样式（下划线 / 背景色 / 波浪线 / 虚线下划线）。
 * 只是"下一条的默认值"：已经存在的每条笔记仍可在笔记面板里单独覆盖。
 */
export async function setAppearanceNoteStyle(style: HighlightStyle): Promise<void> {
  await patchAppearance({ noteStyle: style })
}

/** 新建笔记的默认颜色（琥珀 / 绿 / 蓝 / 粉 / 紫 / 灰六档之一） */
export async function setAppearanceNoteColor(color: HighlightColor): Promise<void> {
  await patchAppearance({ noteColor: color })
}

/** 查词卡片鼠标悬停时的 3D 悬浮倾斜效果（默认关闭） */
export async function setAppearanceDictCardTilt(enabled: boolean): Promise<void> {
  await patchAppearance({ dictCardTilt: enabled })
}

/** 书库书卡鼠标悬停时的上浮与扫光效果（默认打开） */
export async function setAppearanceLibraryCardFloat(enabled: boolean): Promise<void> {
  await patchAppearance({ libraryCardFloat: enabled })
}

/** 查词弹窗打开后自动播放单词发音（默认打开） */
export async function setAppearanceDictAutoPlay(enabled: boolean): Promise<void> {
  await patchAppearance({ dictAutoPlay: enabled })
}

/** 复习新卡片进入时的默认自动朗读方式（默认读原句 / 读单词 / 关闭） */
export async function setAppearanceReviewAutoPlay(mode: ReviewAutoPlayMode): Promise<void> {
  await patchAppearance({ reviewAutoPlay: mode })
}

/**
 * 宽屏固定分栏（默认关闭）：窗口 ≥ 1200px 时把查词 / AI / 笔记停靠到正文右侧。
 *
 * 走 store 的同一条串行保存链，和主题 / 笔记样式共享 saveQueue：
 * 这样「先开分栏再切主题」时，后一次保存不会拿旧快照把分栏开关冲回默认值。
 */
export async function setAppearancePinPanels(enabled: boolean): Promise<void> {
  await patchAppearance({ pinPanels: enabled })
}

/** 设置页订阅用；App 这种只读一次的场景直接取 snapshot */
export function useAppearance(): AppearanceSettings {
  return useSyncExternalStore(subscribeAppearance, getAppearanceSnapshot, getAppearanceSnapshot)
}
