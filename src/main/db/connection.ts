import { DatabaseSync } from 'node:sqlite'
import { dbFile } from '../paths'
import { SCHEMA_SQL, SCHEMA_VERSION } from './schema'

/**
 * 数据库连接（单例）。
 *
 * 用 Electron 自带 Node 24 的内置 node:sqlite，而不是 better-sqlite3：
 * 后者是原生模块，要 MSVC 编译、要跟着 Electron ABI 重新 rebuild、打包时还要单独处理。
 * 内置模块零依赖、零编译，API 也更简单。代价是它相对年轻，将来若要换实现，
 * 只需改这一个文件——上层全部走 repository，不直接碰 SQLite。
 */
let db: DatabaseSync | null = null

export function getDb(): DatabaseSync {
  if (db) return db
  const handle = new DatabaseSync(dbFile())
  // WAL：读不阻塞写，翻页时保存进度不会卡住查询
  handle.exec('PRAGMA journal_mode = WAL')
  handle.exec('PRAGMA foreign_keys = ON')
  migrate(handle)
  db = handle
  return db
}

function migrate(handle: DatabaseSync): void {
  const row = handle.prepare('PRAGMA user_version').get() as { user_version: number } | undefined
  const current = row?.user_version ?? 0
  if (current >= SCHEMA_VERSION) return
  handle.exec(SCHEMA_SQL)
  handle.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`)
}

export function closeDb(): void {
  db?.close()
  db = null
}
