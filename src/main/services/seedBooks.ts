/**
 * 预置书：安装包里带的公版英文书，首次启动时异步导入书库。
 *
 * 与窗口创建并行执行（在主进程用 async 读取 + 每本之间让出事件循环），
 * 避免同步解压 18 本 EPUB 阻塞首屏窗口与 Splash 渲染；
 * 同时通过 `ensureBundledBooksReady()` 与 `books:seeded` 事件保证首帧书架完整。
 */
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import * as booksRepo from '../db/repositories/books'
import * as settingsRepo from '../db/repositories/settings'
import log from '../logger'
import { errorMessage } from '../utils/errors'
import { readEpubMeta } from './epubMeta'
import { importBook, saveCover } from './import'
import { resolveResourceDir } from './packDir'

const SEED_KEY = 'bundled_books_seeded'
const GROUPED_KEY = 'bundled_books_grouped_v1'
const DEFAULT_BUNDLED_GROUP_ID = 'bundled-classics'
const DEFAULT_BUNDLED_GROUP_NAME = '经典公版书'

let seedPromise: Promise<void> | null = null

const yieldLoop = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

async function listBundledEpubs(dir: string): Promise<string[]> {
  const names = await readdir(dir)
  return names.filter((name) => name.toLowerCase().endsWith('.epub')).sort((a, b) => a.localeCompare(b, 'en'))
}

async function collectUngroupedBundledIds(dir: string): Promise<string[]> {
  const files = await listBundledEpubs(dir)
  const hashes: string[] = []
  for (const name of files) {
    const raw = await readFile(join(dir, name))
    hashes.push(createHash('sha1').update(raw).digest('hex'))
    await yieldLoop()
  }
  return booksRepo.findUngroupedIdsByHashes(hashes)
}

async function runSeedBundledBooks(onChanged?: () => void): Promise<void> {
  const alreadySeeded = Boolean(settingsRepo.readSetting(SEED_KEY))
  const alreadyGrouped = Boolean(settingsRepo.readSetting(GROUPED_KEY))
  if (alreadySeeded && alreadyGrouped) return

  const dir = resolveResourceDir('books')
  if (!existsSync(dir)) {
    if (!alreadySeeded) settingsRepo.writeSetting(SEED_KEY, String(Date.now()))
    if (!alreadyGrouped) settingsRepo.writeSetting(GROUPED_KEY, String(Date.now()))
    return
  }

  let imported = 0
  const failures: string[] = []
  const seededIds: string[] = []

  if (!alreadySeeded) {
    const files = await listBundledEpubs(dir)
    const base = Date.now()
    for (let index = 0; index < files.length; index += 1) {
      const name = files[index]
      try {
        const raw = await readFile(join(dir, name))
        const bytes = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)
        const result = importBook(name, bytes, base - index * 1000)
        seededIds.push(result.bookId)
        if (!result.duplicate) {
          const parsed = readEpubMeta(bytes)
          if (parsed) {
            booksRepo.updateMeta(result.bookId, parsed.meta)
            if (parsed.cover) saveCover(result.bookId, parsed.cover)
          }
          imported += 1
        }
      } catch (error) {
        failures.push(`${name}：${errorMessage(error)}`)
      }
      await yieldLoop()
    }
    settingsRepo.writeSetting(SEED_KEY, String(Date.now()))
  }

  let grouped = 0
  if (!alreadyGrouped) {
    const targetIds = seededIds.length > 0 ? seededIds : await collectUngroupedBundledIds(dir)
    if (targetIds.length > 0) {
      const group = booksRepo.ensureBookGroup(DEFAULT_BUNDLED_GROUP_ID, DEFAULT_BUNDLED_GROUP_NAME)
      booksRepo.assignBooksToGroup(targetIds, group.id)
      grouped = targetIds.length
    }
    settingsRepo.writeSetting(GROUPED_KEY, String(Date.now()))
  }

  log.info('[seed-books]', { dir, imported, grouped, failures })
  if (imported > 0 || grouped > 0) onChanged?.()
}

/** 窗口创建后在后台异步执行预置书补种；重复调用复用同一次任务 */
export function seedBundledBooksAsync(onChanged?: () => void): Promise<void> {
  if (!seedPromise) {
    seedPromise = runSeedBundledBooks(onChanged)
  }
  return seedPromise
}

/** 等待正在进行的预置书补种完成（已写完标记后 0ms 直接返回） */
export async function ensureBundledBooksReady(): Promise<void> {
  if (seedPromise) {
    await seedPromise
    return
  }
  const alreadySeeded = Boolean(settingsRepo.readSetting(SEED_KEY))
  const alreadyGrouped = Boolean(settingsRepo.readSetting(GROUPED_KEY))
  if (alreadySeeded && alreadyGrouped) return
  await seedBundledBooksAsync()
}
