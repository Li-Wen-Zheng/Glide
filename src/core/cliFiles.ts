/**
 * 启动命令行参数与外部文件打开解析（纯逻辑，不依赖 Node/Electron）。
 *
 * 识别两类意图：
 * 1. Windows Jump List / 快捷方式参数：`--open-book=<id>`、`--open-review`、`--open-library`
 * 2. 外部关联文件 / 拖到程序图标上的图书路径：`.epub` / `.pdf` / `.mobi` / `.azw3` / `.fb2` / `.cbz` / `.txt`
 */

export const SUPPORTED_BOOK_EXTENSIONS = [
  '.epub',
  '.pdf',
  '.mobi',
  '.azw3',
  '.fb2',
  '.cbz',
  '.txt'
] as const

export interface ParsedLaunchArgs {
  bookFiles: string[]
  openBookId: string | null
  openReview: boolean
  openLibrary: boolean
}

export function isSupportedBookPath(filePath: string): boolean {
  const trimmed = filePath.trim().replace(/^["']|["']$/g, '')
  if (!trimmed || trimmed.startsWith('-')) return false
  const lower = trimmed.toLowerCase()
  return SUPPORTED_BOOK_EXTENSIONS.some((ext) => lower.endsWith(ext))
}

/**
 * 从 `process.argv` 或 `second-instance` 的 `commandLine` 解析图书路径与 Jump List 意图。
 *
 * 自动跳过第 0 个可执行程序路径；在开发环境（未打包）若传了 `.` 或脚本入口也会因扩展名不匹配被忽略。
 */
export function parseLaunchArgs(argv: readonly string[]): ParsedLaunchArgs {
  const bookFiles: string[] = []
  const seen = new Set<string>()
  let openBookId: string | null = null
  let openReview = false
  let openLibrary = false

  for (let i = 1; i < argv.length; i += 1) {
    const raw = (argv[i] ?? '').trim()
    if (!raw) continue

    if (raw === '--open-review') {
      openReview = true
      continue
    }
    if (raw === '--open-library') {
      openLibrary = true
      continue
    }
    if (raw.startsWith('--open-book=')) {
      const id = raw.slice('--open-book='.length).trim()
      if (id) openBookId = id
      continue
    }
    if (raw.startsWith('-')) {
      continue
    }

    const cleaned = raw.replace(/^["']|["']$/g, '')
    if (isSupportedBookPath(cleaned)) {
      const key = cleaned.toLowerCase()
      if (!seen.has(key)) {
        seen.add(key)
        bookFiles.push(cleaned)
      }
    }
  }

  return {
    bookFiles,
    openBookId,
    openReview,
    openLibrary
  }
}
