import { app } from 'electron'
import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'

/**
 * 用户数据目录（默认 %APPDATA%\Glide）。
 * 所有路径都从这里派生，绝不把绝对路径写进数据库——
 * 换机器、换用户名、改安装目录时，数据库里的相对路径依然成立。
 */
export const dataDir = (): string => app.getPath('userData')

export const dbFile = (): string => join(dataDir(), 'glide.db')

export const booksDir = (): string => join(dataDir(), 'library', 'books')

export const coversDir = (): string => join(dataDir(), 'library', 'covers')

/** 朗读音频缓存：按文本 hash 落 mp3，LRU 淘汰（见 services/tts.ts） */
export const ttsCacheDir = (): string => join(dataDir(), 'cache', 'tts')

/** 书架封面缩略图缓存：派生自 library/covers 原图，不进备份 zip，可随时重建 */
export const coverCacheDir = (): string => join(dataDir(), 'cache', 'covers')

/** 把数据库里存的相对路径（相对 dataDir）还原成绝对路径 */
export const resolveDataPath = (relative: string): string => join(dataDir(), relative)

/** 转成可入库的相对路径 */
export const toDataPath = (absolute: string): string => {
  const root = dataDir()
  return absolute.startsWith(root) ? absolute.slice(root.length + 1) : absolute
}

export function ensureDataDirs(): void {
  for (const dir of [booksDir(), coversDir(), coverCacheDir(), ttsCacheDir(), dirname(dbFile())]) {
    mkdirSync(dir, { recursive: true })
  }
}

/**
 * 渲染层传进来的显式保存路径是否放行。
 *
 * 导出 / 备份正常都走系统对话框，路径由用户亲手选。preload 里那些带 targetPath 的
 * 重载只是给冒烟测试用的（scripts/features-smoke.mjs 靠它拿到确定路径），但它们对
 * 渲染层完全开放——一旦书内 HTML 或别的什么造成 XSS，攻击者就能往任意路径写文件、
 * 或用一个任意 zip 覆盖整个书库。所以默认一律忽略渲染层给的路径，只在显式打开
 * 开关时才认。
 */
export const allowsExplicitPaths = (): boolean =>
  process.env.GLIDE_ALLOW_EXPLICIT_PATHS === '1'
