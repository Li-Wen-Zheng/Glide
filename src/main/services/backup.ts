import { app } from 'electron'
import { createHash, randomUUID } from 'node:crypto'
import {
  closeSync,
  copyFileSync,
  createReadStream,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeSync
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { Unzip, UnzipInflate, Zip, ZipDeflate, ZipPassThrough } from 'fflate'
import type { UnzipDecoderConstructor } from 'fflate'
import type {
  AutoBackupConfig,
  AutoBackupRunResult,
  BackupFileEntry,
  BackupManifest,
  BackupPreview,
  BackupRestoreOutcome
} from '@core/types'
import { DEFAULT_AUTO_BACKUP, normalizeAutoBackupConfig } from '@core/types'
import { booksDir, coverCacheDir, coversDir, dataDir, dbFile } from '../paths'
import { closeDb, getDb } from '../db/connection'
import { invalidateWordKnowledgeCache } from '../db/repositories/wordKnowledge'
import { SCHEMA_VERSION } from '../db/schema'
import { readSetting, writeSetting } from '../db/repositories/settings'
import log from '../logger'

/**
 * 备份 / 恢复（只做 Windows 桌面版）。
 *
 * 三条硬约束（见 docs/11 D50）：
 *  1. 数据库不能直接复制使用中的 `glide.db` / `-wal`：先用 `VACUUM INTO` 做一致性
 *     快照，再把快照放进 zip；
 *  2. 整个 zip 先写 `.tmp-*`，fsync 后再 rename，避免用户拿到写了一半的备份；
 *  3. 恢复在动现场数据之前，把全部文件解到临时目录并逐个校验 sha256；版本 /
 *     manifest / 缺文件 / 校验失败都在这之前拒绝，现场一个字节都不改。
 *
 * zip 内布局固定：`manifest.json`（第一个）→ `glide.db` → `library/**`。
 * manifest 第一个是为了预览时只读一个条目就能拿到清单。
 */

const MANIFEST_NAME = 'manifest.json'
const DB_ENTRY = 'glide.db'
const LIBRARY_PREFIX = 'library/'
const DEVICE_ID_KEY = 'device_id'
const BACKUP_DIR_KEY = 'backup_dir'
const AUTO_BACKUP_CONFIG_KEY = 'auto_backup_config'
const AUTO_BACKUP_PREFIX = 'Glide-auto-'
const DAY_MS = 24 * 60 * 60 * 1000

/** 备份 / 恢复进行中的引用计数：用于关闭窗口前保护，避免半途退出写坏快照 */
let backupBusyCount = 0

export function isBackupBusy(): boolean {
  return backupBusyCount > 0
}
const MAX_MANIFEST_BYTES = 8 * 1024 * 1024
/** fflate 写 zip 不支持 ZIP64，超过这个量级直接拒绝，别生成坏备份 */
const MAX_ENTRY_COUNT = 65535
const MAX_TOTAL_BYTES = 4 * 1024 * 1024 * 1024 - 64 * 1024 * 1024
/** fflate 的 .d.ts 漏了 UnzipInflate 上的静态 compression（运行时是 8），这里补个断言 */
const INFLATE_DECODER = UnzipInflate as unknown as UnzipDecoderConstructor

export interface CreateBackupSummary {
  path: string
  bytes: number
  fileCount: number
  createdAt: string
}

export interface ZipEntryInfo {
  name: string
  size: number
}

// ---------------------------------------------------------------- 路径 / 设备 / 目录记忆

export function defaultBackupFileName(): string {
  const now = new Date()
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `Glide-backup-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}.zip`
}

/** 上次备份 / 恢复用的目录，下次保存对话框从这里打开（可以选 OneDrive 等网盘目录） */
export function lastBackupDir(): string | null {
  return readSetting(BACKUP_DIR_KEY)
}

export function rememberBackupDir(filePath: string): void {
  try {
    writeSetting(BACKUP_DIR_KEY, dirname(filePath))
  } catch (error) {
    log.warn('failed to remember backup dir', error)
  }
}

/** 备份里的 deviceId 用来判断"是不是另一台机器的备份"；本机没有就生成一个 */
function getDeviceId(): string {
  const existing = readSetting(DEVICE_ID_KEY)
  if (existing) return existing
  const id = randomUUID()
  writeSetting(DEVICE_ID_KEY, id)
  return id
}

function escapeSqlPath(path: string): string {
  return path.replace(/'/g, "''")
}

// ---------------------------------------------------------------- 通用小工具

async function hashFile(filePath: string): Promise<{ size: number; sha256: string }> {
  const hash = createHash('sha256')
  let size = 0
  for await (const chunk of createReadStream(filePath)) {
    const buf = chunk as Buffer
    size += buf.length
    hash.update(buf)
  }
  return { size, sha256: hash.digest('hex') }
}

function fsyncFile(filePath: string): void {
  const fd = openSync(filePath, 'r+')
  try {
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}

function renameOrCopy(source: string, target: string): void {
  try {
    renameSync(source, target)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code !== 'EXDEV' && code !== 'EPERM' && code !== 'EEXIST') throw error
    copyFileSync(source, target)
    unlinkSync(source)
  }
}

function readZipDirectory(zipPath: string): ZipEntryInfo[] {
  const stats = statSync(zipPath)
  if (!stats.isFile() || stats.size < 22) throw new Error('备份文件太小，不是有效的 zip')
  const tailLen = Math.min(stats.size, 22 + 65535)
  const fd = openSync(zipPath, 'r')
  try {
    const tail = Buffer.alloc(tailLen)
    readSync(fd, tail, 0, tailLen, stats.size - tailLen)
    let eocd = -1
    for (let i = tail.length - 22; i >= 0; i -= 1) {
      if (tail.readUInt32LE(i) === 0x06054b50) {
        eocd = i
        break
      }
    }
    if (eocd < 0) throw new Error('备份文件已损坏或不是有效的 zip（找不到 zip 目录）')
    const count = tail.readUInt16LE(eocd + 10)
    const cdSize = tail.readUInt32LE(eocd + 12)
    const cdOffset = tail.readUInt32LE(eocd + 16)
    if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
      throw new Error('暂不支持 ZIP64 备份（备份文件超过 4GB）')
    }
    if (!count) throw new Error('备份 zip 是空的')
    if (cdOffset + cdSize > stats.size) throw new Error('备份文件已损坏（zip 目录越界）')
    const cd = Buffer.alloc(cdSize)
    readSync(fd, cd, 0, cdSize, cdOffset)
    const entries: ZipEntryInfo[] = []
    let p = 0
    for (let i = 0; i < count; i += 1) {
      if (p + 46 > cd.length || cd.readUInt32LE(p) !== 0x02014b50) {
        throw new Error('备份文件已损坏（zip 目录项不完整）')
      }
      const nameLen = cd.readUInt16LE(p + 28)
      const extraLen = cd.readUInt16LE(p + 30)
      const commentLen = cd.readUInt16LE(p + 32)
      const size = cd.readUInt32LE(p + 24)
      const nameEnd = p + 46 + nameLen
      if (nameEnd > cd.length) throw new Error('备份文件已损坏（文件名越界）')
      entries.push({ name: cd.toString('utf8', p + 46, nameEnd), size })
      p = nameEnd + extraLen + commentLen
    }
    return entries
  } finally {
    closeSync(fd)
  }
}

// ---------------------------------------------------------------- 生成备份

interface ZipSource {
  name: string
  bytes?: Uint8Array
  file?: string
}

/** 流式写 zip：文件按块读、压缩后立刻写盘，内存占用不随书库大小涨 */
async function writeZipArchive(target: string, sources: ZipSource[]): Promise<void> {
  // 用同步 fd 写：压缩回调是同步的，用 WriteStream + drain 会出现
  // "write() 返回 false 后流已 end、drain 再也不来"的挂起（实测踩过）。
  // 备份是低频操作，主进程顺序写盘换来的是简单和确定。
  const fd = openSync(target, 'w')
  let writeError: Error | null = null
  let finished = false
  const zip = new Zip((error, chunk, final) => {
    if (error) {
      writeError ??= error
      return
    }
    if (chunk?.length) {
      try {
        writeSync(fd, chunk)
      } catch (writeFailure) {
        writeError ??= writeFailure instanceof Error ? writeFailure : new Error(String(writeFailure))
      }
    }
    if (final) finished = true
  })

  try {
    for (const source of sources) {
      const handle = source.bytes
        ? new ZipPassThrough(source.name)
        : new ZipDeflate(source.name, { level: 6 })
      zip.add(handle)
      if (source.bytes) {
        handle.push(source.bytes, true)
      } else {
        for await (const chunk of createReadStream(source.file as string)) {
          handle.push(chunk as unknown as Uint8Array, false)
          if (writeError) throw writeError
        }
        handle.push(new Uint8Array(0), true)
      }
      if (writeError) throw writeError
    }
    zip.end()
  } catch (error) {
    writeError ??= error instanceof Error ? error : new Error(String(error))
  } finally {
    try {
      closeSync(fd)
    } catch {
      // 已经在错误路径上，关闭失败不再掩盖原始错误
    }
  }
  if (writeError) throw writeError
  if (!finished) throw new Error('备份文件写入没有完成')
  fsyncFile(target)
}

function listLibraryFiles(): string[] {
  const files: string[] = []
  const walk = (abs: string, rel: string): void => {
    if (!existsSync(abs)) return
    for (const name of readdirSync(abs)) {
      const childAbs = join(abs, name)
      const childRel = `${rel}/${name}`
      let stats
      try {
        stats = statSync(childAbs)
      } catch {
        continue
      }
      if (stats.isDirectory()) walk(childAbs, childRel)
      else if (stats.isFile()) files.push(childRel)
    }
  }
  walk(booksDir(), 'library/books')
  walk(coversDir(), 'library/covers')
  return files.sort()
}

/**
 * 生成备份到指定路径。
 *
 * 步骤：VACUUM INTO 快照 → 逐文件算 sha256 → 写 manifest → 流式压缩 → fsync →
 * rename。目标目录由调用方（系统保存对话框）提供。
 */
export async function createBackup(targetPath: string): Promise<CreateBackupSummary> {
  const trimmed = targetPath.trim()
  if (!trimmed) throw new Error('没有选择保存位置')
  const target = resolve(/\.zip$/i.test(trimmed) ? trimmed : `${trimmed}.zip`)
  if (existsSync(target) && statSync(target).isDirectory()) {
    throw new Error('保存位置是一个文件夹，请选择文件名')
  }
  mkdirSync(dirname(target), { recursive: true })

  const tmp = `${target}.tmp-${randomUUID()}`
  const snapshot = join(dataDir(), `.backup-snapshot-${randomUUID()}.db`)
  backupBusyCount += 1

  try {
    // 1. 一致性快照；不复制使用中的 db/wal
    getDb().exec(`VACUUM INTO '${escapeSqlPath(snapshot)}'`)

    // 2. 清单 + sha256（先读完再写 zip：manifest 必须是第一个条目，预览才能只读它）
    const libraryFiles = listLibraryFiles()
    const files: BackupFileEntry[] = []
    const snapshotInfo = await hashFile(snapshot)
    files.push({ path: DB_ENTRY, size: snapshotInfo.size, sha256: snapshotInfo.sha256 })
    for (const rel of libraryFiles) {
      const info = await hashFile(join(dataDir(), rel))
      files.push({ path: rel, size: info.size, sha256: info.sha256 })
    }

    const totalBytes = files.reduce((sum, file) => sum + file.size, 0)
    if (files.length > MAX_ENTRY_COUNT) throw new Error('书库文件太多，超过备份格式上限（65535 个文件）')
    if (totalBytes > MAX_TOTAL_BYTES) throw new Error('书库太大，超过备份格式上限（4GB）')

    const manifest: BackupManifest = {
      kind: 'glide-backup',
      schemaVersion: SCHEMA_VERSION,
      appVersion: app.getVersion(),
      deviceId: getDeviceId(),
      createdAt: new Date().toISOString(),
      files
    }

    // 3. 流式写 zip → fsync → 原子 rename
    const sources: ZipSource[] = [
      { name: MANIFEST_NAME, bytes: new TextEncoder().encode(JSON.stringify(manifest, null, 2)) },
      { name: DB_ENTRY, file: snapshot },
      ...libraryFiles.map((rel) => ({ name: rel, file: join(dataDir(), rel) }))
    ]
    await writeZipArchive(tmp, sources)
    fsyncFile(tmp)
    renameOrCopy(tmp, target)

    const size = statSync(target).size
    recordBackupTimestamp(Date.now())
    log.info('backup created', { target, bytes: size, files: files.length })
    return { path: target, bytes: size, fileCount: files.length, createdAt: manifest.createdAt }
  } finally {
    backupBusyCount = Math.max(0, backupBusyCount - 1)
    rmSync(snapshot, { force: true })
    rmSync(tmp, { force: true })
  }
}

// ---------------------------------------------------------------- 读取 / 校验 manifest

function assertSafeEntryPath(path: string): void {
  if (path === DB_ENTRY) return
  if (!path.startsWith(LIBRARY_PREFIX)) throw new Error(`备份里的文件位置不合法：${path}`)
  if (path.includes('\\') || path.includes('\u0000') || path.includes('..')) {
    throw new Error(`备份里的文件位置不合法：${path}`)
  }
  const rest = path.slice(LIBRARY_PREFIX.length)
  if (!/^(books|covers)\/[^/]+$/.test(rest)) {
    throw new Error(`备份里的文件位置不合法：${path}`)
  }
}

function parseManifest(bytes: Uint8Array): BackupManifest {
  let raw: unknown
  try {
    raw = JSON.parse(new TextDecoder().decode(bytes))
  } catch {
    throw new Error('备份里的 manifest.json 不是有效 JSON（文件可能损坏）')
  }
  const m = raw as Partial<BackupManifest> | null
  if (!m || typeof m !== 'object' || m.kind !== 'glide-backup') {
    throw new Error('这不是 Glide（通阅溯源）的备份文件（manifest 类型不对）')
  }
  const schemaVersion = m.schemaVersion
  if (typeof schemaVersion !== 'number' || !Number.isInteger(schemaVersion) || schemaVersion < 1) {
    throw new Error('备份的 schemaVersion 无效，无法恢复')
  }
  if (schemaVersion > SCHEMA_VERSION) {
    throw new Error(
      `备份来自更新版本的 Glide（数据版本 v${schemaVersion}，当前支持到 v${SCHEMA_VERSION}）。请先升级 Glide 再恢复。`
    )
  }
  if (
    typeof m.appVersion !== 'string' ||
    typeof m.deviceId !== 'string' ||
    typeof m.createdAt !== 'string'
  ) {
    throw new Error('备份的 manifest 缺字段（appVersion / deviceId / createdAt），无法恢复')
  }
  const files = Array.isArray(m.files) ? m.files : null
  if (!files || !files.length) throw new Error('备份的 manifest 里没有文件列表，无法恢复')

  const seen = new Set<string>()
  const clean: BackupFileEntry[] = []
  for (const file of files) {
    const entry = file as Partial<BackupFileEntry> | null
    if (
      !entry ||
      typeof entry.path !== 'string' ||
      typeof entry.size !== 'number' ||
      !Number.isInteger(entry.size) ||
      entry.size < 0 ||
      typeof entry.sha256 !== 'string' ||
      !/^[0-9a-f]{64}$/i.test(entry.sha256)
    ) {
      throw new Error('备份 manifest 里的文件条目无效，无法恢复')
    }
    assertSafeEntryPath(entry.path)
    if (seen.has(entry.path)) throw new Error(`备份 manifest 里有重复文件：${entry.path}`)
    seen.add(entry.path)
    clean.push({ path: entry.path, size: entry.size, sha256: entry.sha256.toLowerCase() })
  }
  if (!seen.has(DB_ENTRY)) throw new Error('备份里没有数据库快照（glide.db），无法恢复')

  return {
    kind: 'glide-backup',
    schemaVersion,
    appVersion: m.appVersion,
    deviceId: m.deviceId,
    createdAt: m.createdAt,
    files: clean
  }
}

/** 只把 manifest.json 解出来（它在 zip 第一个，解完就停，不读整包） */
async function readManifestBytes(zipPath: string): Promise<Uint8Array> {
  const chunks: Uint8Array[] = []
  let total = 0
  let done = false
  let fatal: Error | null = null

  const unzip = new Unzip((file) => {
    if (file.name !== MANIFEST_NAME) return
    file.ondata = (error, chunk, final) => {
      if (error) {
        fatal = error
        return
      }
      if (chunk?.length) {
        total += chunk.length
        if (total > MAX_MANIFEST_BYTES) {
          fatal = new Error('manifest.json 异常大，拒绝处理这个备份')
          return
        }
        chunks.push(chunk)
      }
      if (final) done = true
    }
    file.start()
  })
  unzip.register(INFLATE_DECODER)

  const stream = createReadStream(zipPath)
  try {
    for await (const chunk of stream) {
      unzip.push(chunk as unknown as Uint8Array, false)
      if (fatal) throw fatal
      if (done) break
    }
  } catch (error) {
    if (fatal) throw fatal
    throw new Error(`备份 zip 已损坏：${error instanceof Error ? error.message : String(error)}`)
  } finally {
    stream.destroy()
  }
  if (!done) throw new Error('备份 zip 已损坏（manifest.json 不完整）')

  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.length
  }
  return merged
}

/**
 * 读一个备份文件做预览与兼容性检查。
 * 不落盘、不改任何现场数据；失败信息直接给用户看。
 */
export async function inspectBackup(zipPath: string): Promise<BackupPreview> {
  const target = resolve(zipPath)
  let stats
  try {
    stats = statSync(target)
  } catch {
    throw new Error('找不到这个备份文件（可能已被移动或删除）')
  }
  if (!stats.isFile()) throw new Error('选择的不是备份文件')

  const entries = readZipDirectory(target)
  const byName = new Map<string, ZipEntryInfo>()
  for (const entry of entries) {
    if (byName.has(entry.name)) throw new Error(`备份 zip 里有重复条目：${entry.name}`)
    byName.set(entry.name, entry)
  }
  if (!byName.has(MANIFEST_NAME)) throw new Error('备份里缺少 manifest.json，可能不是 Glide 的备份')

  const manifest = parseManifest(await readManifestBytes(target))

  // 预览阶段就核对一遍：manifest 列出的文件必须都在 zip 里，大小也要对得上
  for (const file of manifest.files) {
    const entry = byName.get(file.path)
    if (!entry) throw new Error(`备份不完整：缺少文件 ${file.path}`)
    if (entry.size !== file.size) {
      throw new Error(`备份文件已损坏（大小不符）：${file.path}`)
    }
  }

  const warnings: string[] = []
  if (manifest.schemaVersion < SCHEMA_VERSION) {
    warnings.push(`备份来自旧版数据（v${manifest.schemaVersion}），恢复后会自动迁移到 v${SCHEMA_VERSION}。`)
  }
  if (manifest.deviceId !== getDeviceId()) {
    warnings.push('备份来自另一台设备。AI / 朗读的 API Key 不会随备份迁移，恢复后需要重新填写。')
  }

  const libraryFiles = manifest.files.filter((file) => file.path.startsWith(LIBRARY_PREFIX))
  return {
    path: target,
    bytes: stats.size,
    manifest,
    bookCount: libraryFiles.filter((file) => file.path.startsWith(`${LIBRARY_PREFIX}books/`)).length,
    coverCount: libraryFiles.filter((file) => file.path.startsWith(`${LIBRARY_PREFIX}covers/`)).length,
    libraryBytes: libraryFiles.reduce((sum, file) => sum + file.size, 0),
    warnings
  }
}

// ---------------------------------------------------------------- 恢复

interface ExtractedFile {
  size: number
  sha256: string
}

/**
 * 把 zip 里 manifest 列出的文件解到临时目录，边解边算 sha256。
 * 任何解压错误 / 大小或哈希不符都会抛错，调用方在这之前不会碰现场数据。
 *
 * 这里同样用同步 `writeSync`：fflate 的 ondata 是同步回调，配合 WriteStream 的
 * drain 会在"写满缓冲区后条目不完整"时死等（实测踩过）；恢复是低频操作，
 * 顺序同步写更简单可靠。书文件再大也是按块过，内存不随书库涨。
 */
async function extractBackupFiles(
  zipPath: string,
  targets: Map<string, string>,
  expected: Map<string, BackupFileEntry>
): Promise<Map<string, ExtractedFile>> {
  const extracted = new Map<string, ExtractedFile>()
  const openFds = new Set<number>()
  let fatal: Error | null = null

  const unzip = new Unzip((file) => {
    const target = targets.get(file.name)
    if (!target) return
    mkdirSync(dirname(target), { recursive: true })
    const fd = openSync(target, 'w')
    openFds.add(fd)
    const hash = createHash('sha256')
    let size = 0

    file.ondata = (error, chunk, final) => {
      if (error) {
        fatal ??= error
        return
      }
      if (fatal) return
      if (chunk?.length) {
        size += chunk.length
        hash.update(chunk)
        try {
          writeSync(fd, chunk)
        } catch (writeFailure) {
          fatal ??= writeFailure instanceof Error ? writeFailure : new Error(String(writeFailure))
          return
        }
      }
      if (final) {
        openFds.delete(fd)
        closeSync(fd)
        extracted.set(file.name, { size, sha256: hash.digest('hex') })
      }
    }
    file.start()
  })
  unzip.register(INFLATE_DECODER)

  const stream = createReadStream(zipPath)
  try {
    for await (const chunk of stream) {
      unzip.push(chunk as unknown as Uint8Array, false)
      if (fatal) throw fatal
    }
    unzip.push(new Uint8Array(0), true)
    // 最后一次 push 里才炸的写失败不会回到上面的循环，必须在这里再查一次
    if (fatal) throw fatal
  } catch (error) {
    if (fatal) throw fatal
    throw new Error(`备份 zip 已损坏：${error instanceof Error ? error.message : String(error)}`)
  } finally {
    stream.destroy()
    // 成功路径上 openFds 已经空了；这里兜住「开了但没等到 final」的那些 fd，
    // 否则它们会一直占着句柄直到进程退出。
    for (const fd of openFds) {
      try {
        closeSync(fd)
      } catch {
        // 已经在错误路径上
      }
    }
    openFds.clear()
  }

  for (const [name, expectedEntry] of expected) {
    const got = extracted.get(name)
    if (!got) throw new Error(`备份不完整：缺少文件 ${name}`)
    if (got.size !== expectedEntry.size) throw new Error(`备份文件大小不符：${name}`)
    if (got.sha256 !== expectedEntry.sha256) {
      throw new Error(`备份文件校验失败（sha256 不匹配）：${name}`)
    }
  }
  return extracted
}

const MAX_PRE_RESTORE_BACKUPS = 3

function safetySnapshotPath(): string {
  const now = new Date()
  const pad = (n: number): string => String(n).padStart(2, '0')
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  const dir = join(dataDir(), 'backups')
  mkdirSync(dir, { recursive: true })
  return join(dir, `pre-restore-${stamp}-${randomUUID().slice(0, 6)}.db`)
}

/** 只保留最近几次恢复前的安全快照，防止 backups 目录无限累积 */
function pruneSafetySnapshots(): void {
  const dir = join(dataDir(), 'backups')
  if (!existsSync(dir)) return
  try {
    const entries = readdirSync(dir)
      .filter((name) => /^pre-restore-.*\.db$/.test(name))
      .map((name) => {
        const full = join(dir, name)
        return { full, mtime: statSync(full).mtimeMs }
      })
      .sort((a, b) => b.mtime - a.mtime)
    for (const stale of entries.slice(MAX_PRE_RESTORE_BACKUPS)) {
      rmSync(stale.full, { force: true })
    }
  } catch {
    // 清理旧快照失败不影响恢复流程
  }
}

/** 恢复后清空封面缩略图缓存，避免旧书库残图盖住恢复后的书封 */
function clearCoverThumbCache(): void {
  try {
    const dir = coverCacheDir()
    if (!existsSync(dir)) return
    for (const name of readdirSync(dir)) {
      rmSync(join(dir, name), { force: true })
    }
  } catch {
    // 忽略缩略图缓存清理失败
  }
}

/**
 * 恢复一个已预览过的备份。
 *
 * 顺序：重新校验 manifest → 解到临时目录并校验 sha256 → 给当前数据库做安全快照
 * （VACUUM INTO）→ 关库 → 替换 db / 书文件 → 重开库（旧版本会自动迁移）。
 * 关库之后出错会尝试用安全快照回滚数据库；恢复前所有校验失败都不会改动现场。
 */
export async function restoreBackup(zipPath: string): Promise<BackupRestoreOutcome> {
  let tempDir: string | null = null
  backupBusyCount += 1
  try {
    const target = resolve(zipPath)
    const preview = await inspectBackup(target)
    if (preview.manifest.schemaVersion > SCHEMA_VERSION) {
      throw new Error('备份版本比当前程序新，已拒绝恢复')
    }

    // 1. 解压到数据目录下的临时目录（同卷，后面 rename 才能原子）
    tempDir = join(dataDir(), `.restore-${randomUUID()}`)
    mkdirSync(tempDir, { recursive: true })
    const targets = new Map<string, string>()
    const expected = new Map<string, BackupFileEntry>()
    for (const file of preview.manifest.files) {
      targets.set(file.path, join(tempDir, ...file.path.split('/')))
      expected.set(file.path, file)
    }
    await extractBackupFiles(target, targets, expected)

    // 2. 当前数据库安全快照（万一替换后打不开还能回去）
    const safety = safetySnapshotPath()
    getDb().exec(`VACUUM INTO '${escapeSqlPath(safety)}'`)
    const dbPath = dbFile()
    const tempDb = join(tempDir, DB_ENTRY)

    // 3. 替换数据库：先关库，删掉 WAL/SHM（快照是独立文件，留着会被当成旧日志）
    closeDb()
    try {
      for (const suffix of ['-wal', '-shm']) rmSync(dbPath + suffix, { force: true })
      renameOrCopy(tempDb, dbPath)

      // 4. 书文件按 manifest 落位；文件名是内容 sha1，覆盖同路径等价于同内容
      for (const file of preview.manifest.files) {
        if (file.path === DB_ENTRY) continue
        const source = join(tempDir, ...file.path.split('/'))
        const destination = join(dataDir(), ...file.path.split('/'))
        mkdirSync(dirname(destination), { recursive: true })
        renameOrCopy(source, destination)
      }

      // 5. 重开库（旧版本备份在这里自动迁移），失效知识缓存并清理缩略图缓存与多余快照
      getDb()
      invalidateWordKnowledgeCache()
      clearCoverThumbCache()
      pruneSafetySnapshots()
    } catch (error) {
      // 回滚：用恢复前的安全快照把数据库换回去，别让用户卡在一个打不开的库上
      try {
        closeDb()
        for (const suffix of ['-wal', '-shm']) rmSync(dbPath + suffix, { force: true })
        if (existsSync(safety)) copyFileSync(safety, dbPath)
        getDb()
      } catch (rollbackError) {
        log.error('backup restore rollback failed', rollbackError)
      }
      throw error
    }

    const row = getDb().prepare('PRAGMA user_version').get() as { user_version: number } | undefined
    const migratedFrom =
      preview.manifest.schemaVersion < (row?.user_version ?? SCHEMA_VERSION)
        ? preview.manifest.schemaVersion
        : undefined
    log.info('backup restored', { source: target, safety, migratedFrom })

    return {
      ok: true,
      result: {
        schemaVersion: preview.manifest.schemaVersion,
        appVersion: preview.manifest.appVersion,
        deviceId: preview.manifest.deviceId,
        createdAt: preview.manifest.createdAt,
        restoredFiles: preview.manifest.files.length,
        safetyBackup: safety,
        ...(migratedFrom ? { migratedFrom } : {})
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    log.warn('backup restore failed', { zipPath, message })
    return { ok: false, error: message }
  } finally {
    backupBusyCount = Math.max(0, backupBusyCount - 1)
    if (tempDir) rmSync(tempDir, { recursive: true, force: true })
  }
}

// ---------------------------------------------------------------- 自动定期备份与提醒

export function getAutoBackupConfig(): AutoBackupConfig {
  try {
    const raw = readSetting(AUTO_BACKUP_CONFIG_KEY)
    if (!raw) return { ...DEFAULT_AUTO_BACKUP }
    return normalizeAutoBackupConfig(JSON.parse(raw))
  } catch {
    return { ...DEFAULT_AUTO_BACKUP }
  }
}

export function saveAutoBackupConfig(patch: Partial<AutoBackupConfig>): AutoBackupConfig {
  const current = getAutoBackupConfig()
  const next = normalizeAutoBackupConfig({ ...current, ...patch })
  writeSetting(AUTO_BACKUP_CONFIG_KEY, JSON.stringify(next))
  return next
}

export function recordBackupTimestamp(timestamp = Date.now()): void {
  try {
    const current = getAutoBackupConfig()
    writeSetting(
      AUTO_BACKUP_CONFIG_KEY,
      JSON.stringify({ ...current, lastBackupAt: Math.round(timestamp) })
    )
  } catch (error) {
    log.warn('recordBackupTimestamp failed', error)
  }
}

function autoBackupFileName(): string {
  const now = new Date()
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${AUTO_BACKUP_PREFIX}${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}.zip`
}

function pruneOldAutoBackups(dir: string, keepCount: number): number {
  if (!existsSync(dir)) return 0
  const files: Array<{ path: string; mtimeMs: number }> = []
  try {
    for (const name of readdirSync(dir)) {
      if (!name.startsWith(AUTO_BACKUP_PREFIX) || !name.endsWith('.zip')) continue
      const full = join(dir, name)
      try {
        const st = statSync(full)
        if (st.isFile()) files.push({ path: full, mtimeMs: st.mtimeMs })
      } catch {
        // 忽略不可读文件
      }
    }
  } catch {
    return 0
  }
  files.sort((a, b) => b.mtimeMs - a.mtimeMs)
  let pruned = 0
  for (const stale of files.slice(Math.max(1, keepCount))) {
    try {
      rmSync(stale.path, { force: true })
      pruned += 1
    } catch {
      // 文件被占用时下次再清
    }
  }
  return pruned
}

/**
 * 执行自动备份：`force = false` 时仅在已开启且距上次备份超过 intervalDays 时执行；
 * `force = true` 为用户点击「立即执行一次」。
 */
export async function runAutoBackup(force = false): Promise<AutoBackupRunResult> {
  const cfg = getAutoBackupConfig()
  if (!cfg.dir) {
    return force
      ? { ok: false, error: '请先选择自动备份存放目录' }
      : { ok: true, skipped: true }
  }
  if (!force) {
    if (!cfg.enabled) return { ok: true, skipped: true }
    const elapsed = cfg.lastBackupAt ? Date.now() - cfg.lastBackupAt : Number.POSITIVE_INFINITY
    if (elapsed < cfg.intervalDays * DAY_MS) {
      return { ok: true, skipped: true }
    }
  }

  try {
    mkdirSync(cfg.dir, { recursive: true })
    const target = join(cfg.dir, autoBackupFileName())
    const summary = await createBackup(target)
    const prunedCount = pruneOldAutoBackups(cfg.dir, cfg.keepCount)
    log.info('auto backup finished', { target: summary.path, bytes: summary.bytes, prunedCount })
    return {
      ok: true,
      path: summary.path,
      bytes: summary.bytes,
      prunedCount
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    log.warn('auto backup failed', message)
    return { ok: false, error: message }
  }
}
