import { app } from 'electron'
import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'

/**
 * 用户数据目录（默认 %APPDATA%\AYreader）。
 * 所有路径都从这里派生，绝不把绝对路径写进数据库——
 * 换机器、换用户名、改安装目录时，数据库里的相对路径依然成立。
 */
export const dataDir = (): string => app.getPath('userData')

export const dbFile = (): string => join(dataDir(), 'ayreader.db')

export const booksDir = (): string => join(dataDir(), 'library', 'books')

export const coversDir = (): string => join(dataDir(), 'library', 'covers')

/** 朗读音频缓存：按文本 hash 落 mp3，LRU 淘汰（见 services/tts.ts） */
export const ttsCacheDir = (): string => join(dataDir(), 'cache', 'tts')

/** 把数据库里存的相对路径（相对 dataDir）还原成绝对路径 */
export const resolveDataPath = (relative: string): string => join(dataDir(), relative)

/** 转成可入库的相对路径 */
export const toDataPath = (absolute: string): string => {
  const root = dataDir()
  return absolute.startsWith(root) ? absolute.slice(root.length + 1) : absolute
}

export function ensureDataDirs(): void {
  for (const dir of [booksDir(), coversDir(), ttsCacheDir(), dirname(dbFile())]) {
    mkdirSync(dir, { recursive: true })
  }
}
