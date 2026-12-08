import { app } from 'electron'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

/**
 * 解析打包态或开发态的 `resources/<subdir>` 目录。
 * 个别启动方式（直接用 electron.exe 跑仓库目录）可能误报 `isPackaged`，
 * 因此仅当 `process.resourcesPath/<subdir>` 真实存在时才走打包路径。
 */
export function resolveResourceDir(subdir: string): string {
  if (app.isPackaged) {
    const packed = join(process.resourcesPath, subdir)
    if (existsSync(packed)) return packed
  }
  return join(app.getAppPath(), 'resources', subdir)
}

/** 按语义化版本号降序挑选目录中最新版本的资源数据库文件 */
export function pickLatestVersionedDb(dir: string, pattern: RegExp): string | null {
  if (!existsSync(dir)) return null
  const files = readdirSync(dir)
    .filter((f) => pattern.test(f))
    .sort((a, b) => {
      const na = a.match(/\d+\.\d+\.\d+/)?.[0].split('.').map(Number) ?? [0, 0, 0]
      const nb = b.match(/\d+\.\d+\.\d+/)?.[0].split('.').map(Number) ?? [0, 0, 0]
      return nb[0] - na[0] || nb[1] - na[1] || nb[2] - na[2]
    })
  return files.length > 0 ? join(dir, files[0]) : null
}
