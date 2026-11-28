import { existsSync, readFileSync, statSync } from 'node:fs'
import { copyFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { MDD, MDX } from 'js-mdict'
import { app } from 'electron'
import type { DictEntry, DictInfo, DictLookupResult, DictProgress } from '@core/types'
import { readSetting, writeSetting } from '../db/repositories/settings'

/**
 * 本地牛津高阶（第 8 版双解）词典。
 *
 * 数据来自 MDict 的 .mdx/.mdd：
 *   - .mdx 是词条正文（HTML）
 *   - .mdd 是资源（发音 mp3、词条配图）
 * 用 js-mdict@6 读取。**注意锁 6.0.8**：7.0.0 起该库改为 AGPL-3.0，
 * 与本项目"只用 MIT/Apache、闭源可商用"的前提冲突（见 docs/02）。
 *
 * 词典文件复制到用户数据目录，不进安装包、不进仓库：这是有版权的商业词典，
 * 只允许每台机器从用户自己的副本安装一次。
 */

const DICT_DIR_NAME = 'dict'
const FILE_MDX = 'oalecd.mdx'
const FILE_MDD = 'oalecd.mdd'
const FILE_CSS = 'oalecd.css'

/** 首次使用时的默认来源目录（用户机器上的词典位置） */
const DEFAULT_SOURCE = 'E:\\牛津高阶8双解(推荐)'
const SOURCE_FILES = {
  mdx: '牛津高阶英汉双解词典(第8版).mdx',
  mdd: '牛津高阶英汉双解词典(第8版).mdd',
  css: 'oalecd8e.css'
} as const

const DICT_SETTING_KEY = 'dict'

interface DictSetting {
  sourcePath?: string
  installedAt?: number
}

export const dictDir = (): string => join(app.getPath('userData'), DICT_DIR_NAME)
export const dictPaths = (): { mdx: string; mdd: string; css: string } => ({
  mdx: join(dictDir(), FILE_MDX),
  mdd: join(dictDir(), FILE_MDD),
  css: join(dictDir(), FILE_CSS)
})

function readDictSetting(): DictSetting {
  const raw = readSetting(DICT_SETTING_KEY)
  if (!raw) return {}
  try {
    return JSON.parse(raw) as DictSetting
  } catch {
    return {}
  }
}

export function getDictInfo(): DictInfo {
  const paths = dictPaths()
  const installed = existsSync(paths.mdx) && existsSync(paths.mdd)
  return {
    installed,
    entryBytes: installed ? statSync(paths.mdx).size : 0,
    sourcePath: readDictSetting().sourcePath ?? (existsSync(DEFAULT_SOURCE) ? DEFAULT_SOURCE : null)
  }
}

export const defaultDictSource = (): string | null =>
  existsSync(DEFAULT_SOURCE) ? DEFAULT_SOURCE : null

/**
 * 把用户机器上的词典复制进数据目录。
 *
 * 复制 336MB（mdx 20MB + mdd 316MB）比"每次从原目录读"更稳：
 * 用户移动或删掉源目录后应用仍可用。进度只在文件粒度上报（copyFile 是系统级复制，很快）。
 */
export async function installDict(
  sourceDir: string | null,
  onProgress: (p: DictProgress) => void
): Promise<DictInfo> {
  const source = sourceDir?.trim() || defaultDictSource()
  if (!source) throw new Error('找不到词典目录，请手动选择')

  const sourceMdx = join(source, SOURCE_FILES.mdx)
  const sourceMdd = join(source, SOURCE_FILES.mdd)
  const sourceCss = join(source, SOURCE_FILES.css)
  if (!existsSync(sourceMdx)) throw new Error(`词典目录里没有 ${SOURCE_FILES.mdx}`)

  await mkdir(dictDir(), { recursive: true })
  const target = dictPaths()

  const steps: Array<[string, string, string]> = [
    ['mdx', sourceMdx, target.mdx],
    ['mdd', sourceMdd, target.mdd],
    ['css', sourceCss, target.css]
  ]

  let index = 0
  for (const [label, from, to] of steps) {
    onProgress({ stage: 'copying', file: label, percent: Math.round((index / steps.length) * 100) })
    // mdd 可能不存在（只装了文本词典时）；此时跳过而不是报错
    if (existsSync(from)) await copyFile(from, to)
    index += 1
    onProgress({ stage: 'copying', file: label, percent: Math.round((index / steps.length) * 100) })
  }

  if (!existsSync(target.mdx)) throw new Error('复制后没有找到词典文件')

  onProgress({ stage: 'opening', percent: 95 })
  // 打开一次，确认不是损坏文件，也让后续查询走已初始化的实例
  resetCache()
  const info = getDictInfo()
  if (!info.installed) throw new Error('词典资源不完整（缺少 .mdd）')

  writeSetting(DICT_SETTING_KEY, JSON.stringify({ sourcePath: source, installedAt: Date.now() }))
  onProgress({ stage: 'done', percent: 100 })
  return info
}

// ---------------------------------------------------------------- 查询

let mdxInstance: MDX | null = null
let mddInstance: MDD | null = null

function getMdx(): MDX {
  if (mdxInstance) return mdxInstance
  const { mdx } = dictPaths()
  if (!existsSync(mdx)) throw new Error('还没有安装词典')
  mdxInstance = new MDX(mdx)
  return mdxInstance
}

/** 资源（图片/音频）按需打开 .mdd：它 316MB，不必每次启动都建索引 */
function getMdd(): MDD {
  if (mddInstance) return mddInstance
  const { mdd } = dictPaths()
  if (!existsSync(mdd)) throw new Error('没有找到词典资源文件')
  mddInstance = new MDD(mdd)
  return mddInstance
}

export function resetCache(): void {
  try {
    mdxInstance?.close()
  } catch {
    // 关闭失败不影响后续重建
  }
  try {
    mddInstance?.close()
  } catch {
    // 同上
  }
  mdxInstance = null
  mddInstance = null
}

function mimeOf(key: string): string {
  const ext = key.toLowerCase().split('.').pop() ?? ''
  const map: Record<string, string> = {
    mp3: 'audio/mpeg',
    wav: 'audio/wav',
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    svg: 'image/svg+xml',
    css: 'text/css',
    woff: 'font/woff',
    woff2: 'font/woff2'
  }
  return map[ext] ?? 'application/octet-stream'
}

/**
 * MDD 的键是反斜杠开头的形式（`\uk\abandon__gb_1.mp3`），
 * 而词条 HTML 里写的是 `sound://uk/abandon__gb_1.mp3` 或 `src="uk_pron.png"`，
 * 这里统一归一化后再查。
 */
function readResource(rawKey: string): { bytes: Buffer; mime: string } | null {
  const normalized = '\\' + rawKey.replace(/^[\\/]+/, '').replace(/\//g, '\\')
  try {
    const { definition } = getMdd().locate(normalized)
    if (!definition) return null
    return { bytes: Buffer.from(definition, 'base64'), mime: mimeOf(normalized) }
  } catch {
    return null
  }
}

export function readResourceAsDataUrl(rawKey: string): string | null {
  const found = readResource(rawKey)
  if (!found) return null
  return `data:${found.mime};base64,${found.bytes.toString('base64')}`
}

/** 词形还原：先精确，再按常见后缀反推（词典里存的是原形） */
function lemmaCandidates(word: string): string[] {
  const w = word.toLowerCase()
  const out = [w]
  const add = (value: string): void => {
    if (value && value.length > 1 && !out.includes(value)) out.push(value)
  }

  if (w.endsWith("'s")) add(w.slice(0, -2))
  if (w.endsWith('ies')) add(w.slice(0, -3) + 'y')
  if (w.endsWith('es')) add(w.slice(0, -2))
  if (w.endsWith('s')) add(w.slice(0, -1))
  if (w.endsWith('ied')) add(w.slice(0, -3) + 'y')
  if (w.endsWith('ed')) {
    add(w.slice(0, -2))
    add(w.slice(0, -1))
  }
  if (w.endsWith('ing')) {
    add(w.slice(0, -3))
    add(w.slice(0, -3) + 'e')
    const stem = w.slice(0, -3)
    if (/([b-df-hj-np-tv-z])\1$/.test(stem)) add(stem.slice(0, -1))
  }
  if (w.endsWith('ier')) add(w.slice(0, -3) + 'y')
  if (w.endsWith('iest')) add(w.slice(0, -4) + 'y')
  if (w.endsWith('er')) add(w.slice(0, -2))
  if (w.endsWith('est')) add(w.slice(0, -3))
  return out
}

/**
 * @@@LINK= 是 MDict 的重定向语法（look after → look after yourself/sb/sth）。
 * 注意这些词条的正文串尾部常带 CR/LF 甚至 \0，必须先清掉再匹配，
 * 否则 `(.+)$` 会因为它跨行而匹配失败，把指令当成正文渲染出来。
 */
function followRedirect(definition: string): string | null {
  const cleaned = definition.replace(/[\u0000\r\n]+/g, ' ').trim()
  const match = cleaned.match(/^@@@LINK=(.+)$/)
  return match ? match[1].trim() : null
}

/** 把词条 HTML 处理成可直接放进 iframe 的形式 */
function prepareHtml(raw: string): string {
  let html = raw
    // 头部的样式表与脚本全部不要：样式由我们注入，脚本一律不执行
    .replace(/<link\b[^>]*>/gi, '')
    .replace(/<script\b[\s\S]*?<\/script>/gi, '')
    .replace(/<script\b[^>]*\/>/gi, '')
    // 发音链接改成 data-sound，点击时由界面播放，避免 book 内跳转
    .replace(/<a\b([^>]*?)\bhref\s*=\s*"sound:\/\/([^"]+)"([^>]*)>/gi, '<a$1data-sound="$2"$3>')
    // 其余相对资源（图片）内联成 data URL，避免依赖自定义协议
    .replace(/<img\b([^>]*?)\bsrc\s*=\s*"([^"]+)"([^>]*)>/gi, (whole, before: string, src: string, after: string) => {
      if (/^(?:data:|https?:)/i.test(src)) return whole
      const dataUrl = readResourceAsDataUrl(src)
      return dataUrl ? `<img${before}src="${dataUrl}"${after}>` : ''
    })
    // 任何残留的事件属性都去掉
    .replace(/\son[a-z]+\s*=\s*"[^"]*"/gi, '')
    .replace(/\son[a-z]+\s*=\s*'[^']*'/gi, '')

  return html
}

function lookupOne(word: string): { headword: string; html: string } | null {
  const result = getMdx().lookup(word)
  if (!result?.definition) return null
  let definition = result.definition
  let key = result.keyText ?? word

  // 跟随 @@@LINK= 重定向，最多三跳，防止词典里出现环
  for (let hop = 0; hop < 3; hop++) {
    const target = followRedirect(definition)
    if (!target) break
    const next = getMdx().lookup(target)
    if (!next?.definition) break
    definition = next.definition
    key = next.keyText ?? target
  }

  // 跟完仍然是重定向（目标词条不存在）→ 当作没查到，别把 "@@@LINK=" 渲染给用户看
  if (followRedirect(definition)) return null

  const html = prepareHtml(definition)
  if (!html.trim()) return null
  return { headword: key, html }
}

export function lookupDict(word: string): DictLookupResult {
  const cleaned = word.trim().replace(/^[^\w\u4e00-\u9fa5]+|[^\w\u4e00-\u9fa5]+$/g, '')
  if (!cleaned) return { word, entries: [], suggestions: [], lemmatized: null }

  const candidates = lemmaCandidates(cleaned)
  for (const candidate of candidates) {
    const hit = lookupOne(candidate)
    if (hit) {
      return {
        word: cleaned,
        entries: [hit],
        suggestions: [],
        lemmatized: candidate === cleaned.toLowerCase() ? null : candidate
      }
    }
  }

  let suggestions: string[] = []
  try {
    suggestions = getMdx()
      .suggest(cleaned, 2)
      .slice(0, 8)
      .map((item) => item.keyText)
  } catch {
    suggestions = []
  }

  return { word: cleaned, entries: [], suggestions, lemmatized: null }
}

/** 词条可点但我们在主进程里没法播：返回数据给渲染进程自行播放 */
export function readAudio(soundKey: string): string | null {
  return readResourceAsDataUrl(soundKey)
}

/** 词典自带的样式表；没装或缺失时返回空串，面板用内置兜底样式 */
export function readStylesheet(): string {
  const { css } = dictPaths()
  try {
    return existsSync(css) ? readFileSync(css, 'utf8') : ''
  } catch {
    return ''
  }
}
