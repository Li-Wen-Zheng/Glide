import { DatabaseSync } from 'node:sqlite'
import { dbFile } from '../paths'
import { MIGRATIONS } from './schema'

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
  // WAL 下默认的 synchronous=FULL 会让每次提交都 fsync。翻页保存进度是高频写，
  // 书库一大就明显拖慢主线程。NORMAL 在 WAL 下仍然保证崩溃一致性（只可能在断电时
  // 丢掉最后一笔事务），是 SQLite 官方推荐的 WAL 配置。
  handle.exec('PRAGMA synchronous = NORMAL')
  // 并发读写撞锁时先等一会儿再报错，而不是立刻抛 SQLITE_BUSY
  handle.exec('PRAGMA busy_timeout = 5000')
  migrate(handle)
  db = handle
  return db
}

/**
 * 按版本逐条补迁移。
 * 已经升级过的库只会执行版本号更大的那几条，不会重跑老 SQL。
 */
function migrate(handle: DatabaseSync): void {
  const row = handle.prepare('PRAGMA user_version').get() as { user_version: number } | undefined
  const current = row?.user_version ?? 0

  for (const migration of MIGRATIONS) {
    if (current >= migration.version) continue
    handle.exec('BEGIN')
    try {
      if (migration.sql) handle.exec(migration.sql)
      if (migration.run) migration.run(handle)
      handle.exec(`PRAGMA user_version = ${migration.version}`)
      handle.exec('COMMIT')
    } catch (error) {
      handle.exec('ROLLBACK')
      throw error
    }
  }
}

export function closeDb(): void {
  db?.close()
  db = null
}
