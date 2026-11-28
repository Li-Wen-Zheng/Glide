import { app, safeStorage } from 'electron'
import { readFile, unlink, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

/**
 * API Key 的存取。
 *
 * 三条硬约束：
 *   1. **不进数据库、不进 config.json、不进日志**——用户备份数据库时会带走一切，
 *      Key 不该躺在里面。
 *   2. 用 Electron 的 safeStorage 加密（Windows 底层是 DPAPI，绑定当前用户）。
 *   3. 界面上只暴露"有没有配"，永远不回传明文。
 *
 * 用异步 API：Electron 45 起 isEncryptionAvailable / encryptString / decryptString
 * 都标了 deprecation，同步版本会在将来移除。
 */
const secretFile = (): string => join(app.getPath('userData'), 'secrets.bin')

export async function saveApiKey(apiKey: string): Promise<void> {
  const trimmed = apiKey.trim()
  if (!trimmed) {
    await clearApiKey()
    return
  }
  const available = await safeStorage.isAsyncEncryptionAvailable()
  if (!available) {
    throw new Error('当前系统不支持安全存储，无法保存 API Key')
  }
  const encrypted = await safeStorage.encryptStringAsync(trimmed)
  await writeFile(secretFile(), encrypted)
}

export async function loadApiKey(): Promise<string | null> {
  if (!existsSync(secretFile())) return null
  try {
    const encrypted = await readFile(secretFile())
    const decrypted = await safeStorage.decryptStringAsync(encrypted)
    // 系统密钥轮换后，Electron 会要求用新密钥重新加密一次，否则下次可能解不开
    if (decrypted.shouldReEncrypt) {
      const reEncrypted = await safeStorage.encryptStringAsync(decrypted.result)
      await writeFile(secretFile(), reEncrypted)
    }
    return decrypted.result.trim() || null
  } catch {
    // 换了 Windows 账号、或 DPAPI 数据损坏时解不出来；当作没配，让用户重填
    return null
  }
}

export async function clearApiKey(): Promise<void> {
  if (existsSync(secretFile())) await unlink(secretFile())
}
