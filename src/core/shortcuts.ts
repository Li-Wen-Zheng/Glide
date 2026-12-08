/**
 * 阅读器的可配置快捷键。
 *
 * 一份定义三处用：主进程存（settings 表里的 JSON）、渲染层匹配（Reader 的键盘监听）、
 * 设置页录入（点一下再按键）。所以这里只放纯函数与默认值，不碰 DOM、不碰 IPC。
 *
 * 为什么把「上一页」拆成 prev / prevJump / prevSpace 三个动作：
 * 阅读器里翻页本来就有三条入口（方向键、翻屏键、空格系），各自手感不同，
 * 用户想把「空格」改成别的键时不该被动改掉方向键。三个动作各绑一个键最直观，
 * 设置页也只需要「一行一个键」的简单形态。
 */

/** 可配置的动作：一个动作 = 一个键位 */
export type ShortcutAction =
  | 'prev'
  | 'next'
  | 'prevJump'
  | 'nextJump'
  | 'prevSpace'
  | 'nextSpace'
  | 'first'
  | 'last'
  | 'search'
  | 'bookmark'
  | 'reviewQuickAdd'
  | 'escape'
  | 'reviewSpeakWord'
  | 'reviewSpeakSentence'

export interface KeyBinding {
  /** 归一化后的主键：单字符小写 / 'space' / 'arrowleft' / 'escape' / 'f1' … */
  key: string
  /** Ctrl（macOS 上同时接受 Cmd） */
  ctrl: boolean
  shift: boolean
  alt: boolean
}

export type ShortcutMap = Record<ShortcutAction, KeyBinding | null>

/** 设置页与匹配逻辑共用的顺序（也是设置页从上到下的顺序） */
export const SHORTCUT_ACTIONS: ShortcutAction[] = [
  'prev',
  'next',
  'prevJump',
  'nextJump',
  'prevSpace',
  'nextSpace',
  'first',
  'last',
  'search',
  'bookmark',
  'reviewQuickAdd',
  'escape',
  'reviewSpeakWord',
  'reviewSpeakSentence'
]

/** 动作在设置页/提示里的名字 */
export const SHORTCUT_LABELS: Record<ShortcutAction, string> = {
  prev: '上一页',
  next: '下一页',
  prevJump: '上一页 · 翻屏键',
  nextJump: '下一页 · 翻屏键',
  prevSpace: '上一页 · 空格系',
  nextSpace: '下一页 · 空格',
  first: '跳到书开头',
  last: '跳到书结尾',
  search: '搜索本书',
  bookmark: '加 / 取消书签',
  reviewQuickAdd: '一键收入复习',
  escape: '关闭浮层 / 返回书库',
  reviewSpeakWord: '全局 · 单词 / 词组发音',
  reviewSpeakSentence: '全局 · 整句发音'
}

/** 快捷键分组内展示的简洁名称（分组标题已经写明所在页面） */
export const SHORTCUT_ROW_LABELS: Partial<Record<ShortcutAction, string>> = {
  reviewQuickAdd: '一键收入复习',
  reviewSpeakWord: '单词 / 词组发音',
  reviewSpeakSentence: '整句发音'
}

export type ShortcutScope = 'reader' | 'review'
export type ShortcutGroupId = 'reader-nav' | 'reader-tools' | 'review'

export interface ShortcutGroup {
  id: ShortcutGroupId
  scope: ShortcutScope
  title: string
  hint: string
  actions: ShortcutAction[]
}

export const SHORTCUT_GROUPS: ShortcutGroup[] = [
  {
    id: 'reader-nav',
    scope: 'reader',
    title: '阅读页 · 翻页与跳转',
    hint: '在书页内翻页或跳转到开头 / 结尾',
    actions: ['prev', 'next', 'prevJump', 'nextJump', 'prevSpace', 'nextSpace', 'first', 'last']
  },
  {
    id: 'reader-tools',
    scope: 'reader',
    title: '阅读页 · 工具与浮层',
    hint: '在书页内搜索、加书签、一键收词或逐层收起弹窗',
    actions: ['search', 'bookmark', 'reviewQuickAdd', 'escape']
  },
  {
    id: 'review',
    scope: 'review',
    title: '发音与复习（全局同步）',
    hint: '单词 / 整句发音键在阅读查词、AI 面板、全部卡片与复习卡片全局同步；复习页 1 / 2 / 空格、← 撤销与 Esc 为固定键位',
    actions: ['reviewSpeakWord', 'reviewSpeakSentence']
  }
]

export function shortcutScope(action: ShortcutAction): ShortcutScope {
  return action === 'reviewSpeakWord' || action === 'reviewSpeakSentence' ? 'review' : 'reader'
}

function keyOf(value: string): KeyBinding {
  return { key: value, ctrl: false, shift: false, alt: false }
}

export const DEFAULT_SHORTCUTS: ShortcutMap = {
  prev: keyOf('arrowleft'),
  next: keyOf('arrowright'),
  prevJump: keyOf('pageup'),
  nextJump: keyOf('pagedown'),
  prevSpace: { key: 'space', ctrl: false, shift: true, alt: false },
  nextSpace: keyOf('space'),
  first: keyOf('home'),
  last: keyOf('end'),
  search: { key: 'f', ctrl: true, shift: false, alt: false },
  // 书签默认 M：单手就能按，不和浏览器的 Ctrl+D/Ctrl+B 撞
  bookmark: keyOf('m'),
  // 一键收入复习默认 A：选中词后按一下直接落库；可在设置里改绑 / 解绑
  reviewQuickAdd: keyOf('a'),
  escape: keyOf('escape'),
  // 复习发音键：W = 整句（默认主发音），S = 单词。与阅读器键位同一张表，可改可解绑
  reviewSpeakWord: keyOf('s'),
  reviewSpeakSentence: keyOf('w')
}

/** 只按了修饰键时要等真正的主键，不能当成一次绑定 */
const BARE_MODIFIERS = new Set(['control', 'shift', 'alt', 'meta', 'os', 'fn'])

/** 把 KeyboardEvent.key 归一化成存得住的字符串 */
export function normalizeKey(key: string): string {
  if (key === ' ' || key === 'Spacebar') return 'space'
  return key.toLowerCase()
}

/** 只取绑定需要的那几个字段，主进程 / 测试里也能直接传普通对象 */
export interface KeyLike {
  key: string
  ctrlKey?: boolean
  metaKey?: boolean
  shiftKey?: boolean
  altKey?: boolean
}

/**
 * 事件 → 绑定。只按了 Ctrl/Shift/Alt 时返回 null（等用户按下主键）。
 * `ctrl` 把 Cmd 也算进来：同一条绑定在 macOS 上按 Cmd 也能触发。
 */
export function bindingFromEvent(event: KeyLike): KeyBinding | null {
  const key = normalizeKey(event.key ?? '')
  if (!key || BARE_MODIFIERS.has(key)) return null
  return {
    key,
    ctrl: Boolean(event.ctrlKey || event.metaKey),
    shift: Boolean(event.shiftKey),
    alt: Boolean(event.altKey)
  }
}

const KEY_LABELS: Record<string, string> = {
  space: '空格',
  arrowleft: '←',
  arrowright: '→',
  arrowup: '↑',
  arrowdown: '↓',
  escape: 'Esc',
  pageup: 'PageUp',
  pagedown: 'PageDown',
  home: 'Home',
  end: 'End',
  enter: 'Enter',
  tab: 'Tab',
  backspace: 'Backspace',
  delete: 'Delete',
  insert: 'Insert'
}

export function formatKey(key: string): string {
  const named = KEY_LABELS[key]
  if (named) return named
  if (key.length === 1) return key.toUpperCase()
  return key.charAt(0).toUpperCase() + key.slice(1)
}

/** 给设置页和提示用的可读写法："Ctrl + F"、"Shift + 空格"、"M" */
export function formatBinding(binding: KeyBinding): string {
  const parts: string[] = []
  if (binding.ctrl) parts.push('Ctrl')
  if (binding.alt) parts.push('Alt')
  if (binding.shift) parts.push('Shift')
  parts.push(formatKey(binding.key))
  return parts.join(' + ')
}

export function sameBinding(a: KeyBinding | null, b: KeyBinding | null): boolean {
  if (!a || !b) return a === b
  return a.key === b.key && a.ctrl === b.ctrl && a.shift === b.shift && a.alt === b.alt
}

/**
 * 阅读器动作子集：复习发音键（reviewSpeakWord / reviewSpeakSentence）与阅读器共用
 * 一张存储表，但匹配不归 matchShortcut 管——复习卡片自己认自己的键，阅读页也不该
 * 因为按了 W/S 就吞掉按键。
 */
export const READER_SHORTCUT_ACTIONS: ShortcutAction[] = SHORTCUT_ACTIONS.filter(
  (action) => action !== 'reviewSpeakWord' && action !== 'reviewSpeakSentence'
)

/**
 * 事件是否命中某个动作。
 *
 * 完全按「主键 + 三个修饰键都相等」匹配：这样 Shift+空格（上一页）和空格（下一页）
 * 不会互相抢；用户改了键之后也不会因为多按一个 Ctrl 就误触发。
 * 只匹配阅读器动作；复习发音键由复习卡片单独匹配。
 */
export function matchShortcut(map: ShortcutMap, event: KeyLike): ShortcutAction | null {
  const binding = bindingFromEvent(event)
  if (!binding) return null
  for (const action of READER_SHORTCUT_ACTIONS) {
    if (sameBinding(map[action], binding)) return action
  }
  return null
}

function isBindingShape(value: unknown): value is KeyBinding {
  if (!value || typeof value !== 'object') return false
  const raw = value as Record<string, unknown>
  return typeof raw.key === 'string' && raw.key.length > 0 && raw.key.length <= 20
}

/**
 * 读库/读 localStorage 之后统一收口。
 *
 * - 缺字段（旧数据，没有 bookmark 这一项）→ 用默认值；
 * - 显式 `null` → 用户主动解绑，保持未设置；
 * - 形状不对 → 回到默认值，别让坏数据把键盘搞死。
 */
export function sanitizeShortcuts(input: unknown): ShortcutMap {
  const raw = (input ?? {}) as Record<string, unknown>
  const next = {} as ShortcutMap
  for (const action of SHORTCUT_ACTIONS) {
    if (!(action in raw)) {
      next[action] = DEFAULT_SHORTCUTS[action]
      continue
    }
    const value = raw[action]
    if (value === null) {
      next[action] = null
      continue
    }
    if (!isBindingShape(value)) {
      next[action] = DEFAULT_SHORTCUTS[action]
      continue
    }
    const key = normalizeKey(String(value.key))
    if (!key || BARE_MODIFIERS.has(key)) {
      next[action] = null
      continue
    }
    next[action] = {
      key,
      ctrl: Boolean(value.ctrl),
      shift: Boolean(value.shift),
      alt: Boolean(value.alt)
    }
  }
  return next
}

export interface AssignResult {
  map: ShortcutMap
  /** 因为冲突被解绑的其他动作（设置页拿去提示） */
  cleared: ShortcutAction[]
}

/**
 * 给某个动作指一个新键。
 *
 * 冲突处理：只在**同一页面作用域**内查重（阅读页和复习页互不抢键）；
 * 同作用域里新键如果和别的动作撞了，**解除对方的绑定**（不是交换），
 * 并且把被解除的动作报回去，设置页用一句话说清楚"谁的键被拿走了"。
 */
export function assignShortcut(
  map: ShortcutMap,
  action: ShortcutAction,
  binding: KeyBinding | null
): AssignResult {
  const next: ShortcutMap = { ...map, [action]: binding }
  const cleared: ShortcutAction[] = []
  if (binding) {
    const scope = shortcutScope(action)
    for (const other of SHORTCUT_ACTIONS) {
      if (other === action) continue
      if (shortcutScope(other) !== scope) continue
      if (sameBinding(next[other], binding)) {
        next[other] = null
        cleared.push(other)
      }
    }
  }
  return { map: next, cleared }
}
