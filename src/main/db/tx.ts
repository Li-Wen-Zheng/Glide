import { getDb } from './connection'

let txDepth = 0

/**
 * 在单个 SQLite 事务内执行操作；支持嵌套调用（内层自动退化为 SAVEPOINT）。
 * 任意异常都会回滚对应层级，保证数据库不留半截写入。
 */
export function withTx<T>(fn: () => T): T {
  const db = getDb()
  const depth = txDepth
  if (depth === 0) {
    db.exec('BEGIN')
  } else {
    db.exec(`SAVEPOINT glide_sp_${depth}`)
  }
  txDepth += 1
  try {
    const result = fn()
    if (depth === 0) {
      db.exec('COMMIT')
    } else {
      db.exec(`RELEASE SAVEPOINT glide_sp_${depth}`)
    }
    return result
  } catch (error) {
    try {
      if (depth === 0) {
        db.exec('ROLLBACK')
      } else {
        db.exec(`ROLLBACK TO SAVEPOINT glide_sp_${depth}`)
        db.exec(`RELEASE SAVEPOINT glide_sp_${depth}`)
      }
    } catch {
      // 连接已关闭等极端异常下忽略二次回滚错误，保留原始异常
    }
    throw error
  } finally {
    txDepth -= 1
  }
}
