import { clipboard, shell } from 'electron'
import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { TextDecoder } from 'node:util'
import type { EudicInfo, EudicOpenResult } from '@core/types'

/**
 * 欧路词典联动：只把「当前这个词」交给系统里装好的欧路。
 *
 * 探测顺序（Windows）：
 *   1. 常见安装目录（Program Files / Program Files(x86) / LOCALAPPDATA\Programs）
 *   2. 注册表卸载项里的 DisplayIcon / InstallLocation（看 DisplayName 是不是欧路）
 *   3. eudic:// 协议的注册项（\Software\Classes\eudic / HKCR\eudic，
 *      顺便从 shell\open\command 里抠出 exe 路径）
 *
 * 启动顺序：exe 存在 → spawn `eudic.exe "eudic://dict/词"`；
 * 否则协议已注册 → openExternal(同一个 URL)；都不行 → 查词时复制单词到剪贴板。
 *
 * 查词只把单词交给欧路；上下文只给 AI。加词 / 写笔记走 eudicApi.addEudicWord，
 * 那边才会按设置把原句作为 context_line 带上去。
 *
 * 为什么 URL 优先于旧的 `-w 单词`：URL Scheme 是官方给的唤起方式，
 * 而 `-w` 本来也只是社区试出来的参数，没有官方承诺（见 docs/11 D36）。
 *
 * 结果会缓存：探测要跑几次 reg.exe，不该每次划词都重来；Settings 里的「重新检测」
 * 通过 IPC 的 force 参数绕开缓存（见 ipc/eudic.ts）。
 */

const WORD_MAX_LENGTH = 100
const REG_TIMEOUT_MS = 4000
const REG_MAX_BUFFER = 8 * 1024 * 1024

/** 卸载项里的显示名/路径命中这些关键字就算欧路（大小写不敏感） */
const EUDIC_KEYWORDS = ['eudic', '欧路']

const UNINSTALL_ROOTS = [
  'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  'HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  'HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall'
]

/** 协议本身注册在 classes 下；HKCR 是 HKLM+HKCU classes 的合并视图 */
const PROTOCOL_CLASS_KEYS = ['HKCU\\Software\\Classes\\eudic', 'HKCR\\eudic']

/** shell\open\command 的默认值里带着真正的 exe 路径 */
const PROTOCOL_COMMAND_KEYS = [
  'HKCR\\eudic\\shell\\open\\command',
  'HKCU\\Software\\Classes\\eudic\\shell\\open\\command'
]

const EMPTY_INFO: EudicInfo = { found: false, exePath: null, protocol: false, source: null }

/** 探测结果缓存；openInEudic 在 spawn 失败时会把它清掉，下次重新探测 */
let cachedInfo: EudicInfo | null = null
/** 同一时刻只跑一份探测（点划词菜单时可能连续触发） */
let detecting: Promise<EudicInfo> | null = null
/** 强制重测时让旧的探测结果作废，避免慢查询覆盖新结果 */
let detectionSeq = 0

function emptyInfo(): EudicInfo {
  return { ...EMPTY_INFO }
}

/** 单词清理：去控制字符、压空白、trim、最多 100 个字符 */
export function sanitizeWord(word: string): string {
  const cleaned = (word ?? '')
    .replace(/[\u0000-\u001F\u007F-\u009F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  // 按码点截断，别把代理对（emoji）切成半个
  return Array.from(cleaned).slice(0, WORD_MAX_LENGTH).join('')
}

// ---------------------------------------------------------------- 注册表

/**
 * 跑 reg.exe 并返回解码后的文本。
 *
 * reg.exe 的输出用系统代码页（中文 Windows 是 GBK），Node 默认按 UTF-8 读会变乱码：
 * 先按 UTF-8 解，出现替换字符再按 GBK 解一遍。查询失败（键不存在）返回空串。
 */
function queryRegistry(args: string[]): Promise<string> {
  return new Promise((resolve) => {
    try {
      execFile(
        'reg.exe',
        args,
        {
          windowsHide: true,
          timeout: REG_TIMEOUT_MS,
          maxBuffer: REG_MAX_BUFFER,
          encoding: 'buffer'
        },
        (error, stdout) => {
          if (error && (!stdout || stdout.length === 0)) {
            resolve('')
            return
          }
          resolve(decodeRegistryOutput(stdout))
        }
      )
    } catch {
      // 连 reg.exe 都起不来（极端情况）：当成没探测到
      resolve('')
    }
  })
}

function decodeRegistryOutput(buffer: Buffer | undefined): string {
  if (!buffer || buffer.length === 0) return ''
  const utf8 = buffer.toString('utf8')
  if (!utf8.includes('\uFFFD')) return utf8
  try {
    return new TextDecoder('gbk').decode(buffer)
  } catch {
    return buffer.toString('latin1')
  }
}

/** reg query 的输出按「键一行 + 缩进的值行」分组，值名统一小写方便找 */
function parseRegistryBlocks(text: string): Array<Record<string, string>> {
  const blocks: Array<Record<string, string>> = []
  let current: Record<string, string> | null = null
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) {
      current = null
      continue
    }
    if (!/^\s/.test(line)) {
      current = {}
      blocks.push(current)
      continue
    }
    if (!current) continue
    const match = /^\s{2,}(\S+)\s+(REG_[A-Z_]+)(?:\s+(.*))?$/.exec(line)
    if (!match) continue
    current[match[1].toLowerCase()] = (match[3] ?? '').trim()
  }
  return blocks
}

/** DisplayIcon 常写成 `"C:\...\eudic.exe",0`，去掉引号和图标序号 */
function normalizeRegistryPath(raw: string | null | undefined): string | null {
  if (!raw) return null
  let value = raw.trim()
  if (!value) return null
  if (value.startsWith('"')) {
    const end = value.indexOf('"', 1)
    value = end > 0 ? value.slice(1, end) : value.slice(1)
  } else {
    value = value.replace(/,\s*-?\d+\s*$/, '')
  }
  value = value.trim()
  return value || null
}

function isExeFile(path: string | null): path is string {
  if (!path) return false
  try {
    return existsSync(path)
  } catch {
    return false
  }
}

function resolveInstalledExe(raw: string | null | undefined): string | null {
  const cleaned = normalizeRegistryPath(raw)
  if (!cleaned) return null
  if (!/\.exe$/i.test(cleaned)) return null
  return isExeFile(cleaned) ? cleaned : null
}

// ---------------------------------------------------------------- 各探测来源

function knownInstallPaths(): string[] {
  const dirs: string[] = []
  const programFiles = process.env['ProgramFiles']
  const programFilesX86 = process.env['ProgramFiles(x86)']
  const localAppData = process.env['LOCALAPPDATA']
  if (programFiles) dirs.push(join(programFiles, 'eudic'))
  if (programFilesX86) dirs.push(join(programFilesX86, 'eudic'))
  if (localAppData) dirs.push(join(localAppData, 'Programs', 'eudic'))
  // Windows 文件系统大小写不敏感：eudic 目录 / Eudic.exe 都能被同一路径命中
  return dirs.map((dir) => join(dir, 'eudic.exe'))
}

function findKnownExe(): string | null {
  for (const candidate of knownInstallPaths()) {
    if (isExeFile(candidate)) return candidate
  }
  return null
}

function matchesEudic(entry: Record<string, string>): boolean {
  const haystack = [entry.displayname, entry.displayicon, entry.installlocation]
    .filter((value): value is string => Boolean(value))
    .join('\n')
    .toLowerCase()
  return EUDIC_KEYWORDS.some((keyword) => haystack.includes(keyword))
}

/**
 * 在卸载项里用 /f 搜关键字，返回命中的键名。
 * 比 `reg query <根> /s` 全量拉取快一个数量级（前者几十毫秒，后者常要几百毫秒）。
 */
async function searchUninstallKeys(root: string, keyword: string): Promise<string[]> {
  const output = await queryRegistry(['query', root, '/s', '/f', keyword, '/d'])
  const keys: string[] = []
  for (const line of output.split(/\r?\n/)) {
    if (/^HKEY_/i.test(line)) keys.push(line.trim())
  }
  return keys
}

/** 从注册表卸载项里找欧路；DisplayIcon 是首选，InstallLocation + eudic.exe 兜底 */
async function findExeFromUninstall(): Promise<string | null> {
  const searches = await Promise.all(
    UNINSTALL_ROOTS.flatMap((root) =>
      EUDIC_KEYWORDS.map((keyword) => searchUninstallKeys(root, keyword))
    )
  )
  const keys = [...new Set(searches.flat())]
  // 命中的卸载项通常只有 0~2 个：逐个把完整值读出来再看路径
  for (const key of keys) {
    const output = await queryRegistry(['query', key])
    if (!output) continue
    const [entry] = parseRegistryBlocks(output)
    if (!entry || !matchesEudic(entry)) continue
    const fromIcon = resolveInstalledExe(entry.displayicon)
    if (fromIcon) return fromIcon
    const location = normalizeRegistryPath(entry.installlocation)
    if (location) {
      const fromLocation = resolveInstalledExe(join(location, 'eudic.exe'))
      if (fromLocation) return fromLocation
    }
  }
  return null
}

/** 协议注册项里 shell\open\command 的默认值形如 `"C:\...\eudic.exe" "%1"` */
function extractExeFromCommand(command: string): string | null {
  const quoted = /^"([^"]+\.exe)"/i.exec(command)
  if (quoted) return isExeFile(quoted[1]) ? quoted[1] : null
  const bare = /^(.+?\.exe)(?:\s|$)/i.exec(command)
  if (bare) return isExeFile(bare[1]) ? bare[1] : null
  return null
}

async function findExeFromProtocolCommand(): Promise<string | null> {
  const outputs = await Promise.all(
    PROTOCOL_COMMAND_KEYS.map((key) => queryRegistry(['query', key, '/ve']))
  )
  for (const output of outputs) {
    const match = /REG_SZ\s+(.+)/.exec(output)
    if (!match) continue
    const exePath = extractExeFromCommand(match[1].trim())
    if (exePath) return exePath
  }
  return null
}

async function detectProtocol(): Promise<boolean> {
  const outputs = await Promise.all(
    PROTOCOL_CLASS_KEYS.map((key) => queryRegistry(['query', key]))
  )
  return outputs.some((output) => output.trim().length > 0)
}

async function detectUncached(): Promise<EudicInfo> {
  const knownExe = findKnownExe()
  // 常见目录命中就不必再查卸载项；协议要单独确认，spawn 失败时靠它兜底。
  // 三个来源互不依赖，并行跑完再按优先级（常见路径 > 卸载项 > 协议命令）取结果。
  const [uninstallExe, commandExe, protocol] = await Promise.all([
    knownExe ? Promise.resolve<string | null>(null) : findExeFromUninstall(),
    knownExe ? Promise.resolve<string | null>(null) : findExeFromProtocolCommand(),
    detectProtocol()
  ])
  const exePath = knownExe ?? uninstallExe ?? commandExe
  if (exePath) return { found: true, exePath, protocol, source: 'exe' }
  if (protocol) return { found: true, exePath: null, protocol: true, source: 'protocol' }
  return emptyInfo()
}

// ---------------------------------------------------------------- 对外接口

/**
 * 探测本机的欧路词典。结果缓存，force=true 强制重新探测。
 * 非 Windows 平台永远返回「未找到」——手机/浏览器上查词直接走剪贴板。
 */
export async function detectEudic(force = false): Promise<EudicInfo> {
  if (process.platform !== 'win32') return emptyInfo()
  if (!force) {
    if (cachedInfo) return cachedInfo
    if (detecting) return detecting
  }

  const seq = ++detectionSeq
  const task = detectUncached()
    .catch(() => emptyInfo())
    .then((info) => {
      // 期间可能又发起了强制重测：旧结果不覆盖新缓存
      if (seq === detectionSeq) {
        cachedInfo = info
        detecting = null
      }
      return info
    })
  detecting = task
  return task
}

function copyWordToClipboard(word: string): EudicOpenResult {
  try {
    clipboard.writeText(word)
    return { ok: false, method: 'clipboard', message: '未找到欧路词典，已复制单词' }
  } catch {
    return { ok: false, method: 'failed', message: '未找到欧路词典，也复制不了单词' }
  }
}

/**
 * 官方 URL Scheme 拼装。
 * 文档：https://docs.eudic.net/1/jin-jie-gong-neng/url-scheme
 *   eudic://dict/<词>
 *
 * 只拼单词：上下文只给 AI，查词永远不往 URL 里塞原句。
 */
export function buildDictUrl(word: string): string {
  return `eudic://dict/${encodeURIComponent(word)}`
}

/** 进入欧路的单词复习页；复习节奏、记忆曲线全在欧路里 */
export const EUDIC_RECITE_URL = 'eudic://recite'

/**
 * 把完整 URL 交给欧路。
 *
 * 注册表里 `eudic` 协议的命令是 `"D:\eudic\eudic.exe" %1`，说明 exe 直接吃 URL，
 * 所以拿到 exe 路径时用 spawn 传 URL（可检测失败），只有协议可用时才走 shell。
 */
function launchEudicUrl(exePath: string, url: string): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      const child = spawn(exePath, [url], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true
      })
      let settled = false
      const done = (ok: boolean): void => {
        if (settled) return
        settled = true
        resolve(ok)
      }
      // spawn 事件才是“进程真的起来了”；ENOENT / 权限错误会走 error
      child.once('spawn', () => {
        child.unref()
        done(true)
      })
      child.once('error', () => {
        cachedInfo = null
        done(false)
      })
      // 极端情况下 spawn/error 都不触发：按已启动处理，避免查词卡住
      setTimeout(() => done(true), 200)
    } catch {
      cachedInfo = null
      resolve(false)
    }
  })
}

/** 三层兜底：exe + URL → 协议 → （查词时）剪贴板 */
async function openUrlInEudic(url: string, fallbackWord: string | null): Promise<EudicOpenResult> {
  const info = await detectEudic()

  if (info.exePath) {
    if (isExeFile(info.exePath)) {
      if (await launchEudicUrl(info.exePath, url)) return { ok: true, method: 'exe' }
    } else {
      // 缓存里的路径被卸载/挪走了：作废，继续试协议
      cachedInfo = null
    }
  }

  if (info.protocol) {
    try {
      await shell.openExternal(url)
      return { ok: true, method: 'protocol' }
    } catch {
      // 协议注册信息过期
    }
  }

  if (fallbackWord) return copyWordToClipboard(fallbackWord)
  return { ok: false, method: 'failed', message: '没找到欧路词典，打不开复习页' }
}

/**
 * 用欧路查词：打开欧路才算成功；打不开就把单词放进剪贴板并返回提示文案。
 * 只把清理后的单词交给欧路，不发送任何上下文。
 */
export async function openInEudic(word: string): Promise<EudicOpenResult> {
  const cleaned = sanitizeWord(word)
  if (!cleaned) return { ok: false, method: 'failed', message: '没有要查的词' }
  if (process.platform !== 'win32') return copyWordToClipboard(cleaned)

  return openUrlInEudic(buildDictUrl(cleaned), cleaned)
}

/** 打开欧路的单词复习页；失败时不复制任何东西 */
export async function openEudicRecite(): Promise<EudicOpenResult> {
  if (process.platform !== 'win32') {
    return { ok: false, method: 'failed', message: '当前设备没有欧路词典' }
  }
  return openUrlInEudic(EUDIC_RECITE_URL, null)
}
