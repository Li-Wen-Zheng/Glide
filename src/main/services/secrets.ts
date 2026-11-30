import { app, safeStorage } from 'electron'
import { readFile, unlink, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

/**
 * 密钥的存取（AI API Key、欧路授权码）。
 *
 * 三条硬约束：
 *   1. **不进数据库、不进 config.json、不进日志**——用户备份数据库时会带走一切，
 *      Key 不该躺在里面。
 *   2. 用 Electron 的 safeStorage 加密（Windows 底层是 DPAPI，绑定当前用户）。
 *   3. 界面上只暴露"有没有配"，永远不回传明文。
 *
 * 用异步 API：Electron 45 起 isEncryptionAvailable / encryptString / decryptString
 * 都标了 deprecation，同步版本会在将来移除。
 *
 * 每个密钥一个文件：AI Key 沿用历史文件名 secrets.bin，欧路授权码用 secrets-eudic.bin，
 * 这样老用户的 secrets.bin 不用迁移，两个功能也不会互相覆盖。
 */
type SecretName = 'ai' | 'eudic' | 'tts'

const SECRET_FILES: Record<SecretName, string> = {
  ai: 'secrets.bin',
  eudic: 'secrets-eudic.bin',
  tts: 'secrets-tts.bin'
}

const secretFile = (name: SecretName): string =>
  join(app.getPath('userData'), SECRET_FILES[name])

/** 报错时给用户看的名字，避免把欧路授权码说成 API Key */
const SECRET_LABEL: Record<SecretName, string> = {
  ai: 'API Key',
  eudic: '欧路授权码',
  tts: 'Azure 语音 Key'
}

async function saveSecret(name: SecretName, value: string): Promise<void> {
  const trimmed = value.trim()
  if (!trimmed) {
    await clearSecret(name)
    return
  }
  const available = await safeStorage.isAsyncEncryptionAvailable()
  if (!available) {
    throw new Error(`当前系统不支持安全存储，无法保存${SECRET_LABEL[name]}`)
  }
  const encrypted = await safeStorage.encryptStringAsync(trimmed)
  await writeFile(secretFile(name), encrypted)
}

async function loadSecret(name: SecretName): Promise<string | null> {
  const file = secretFile(name)
  if (!existsSync(file)) return null
  try {
    const encrypted = await readFile(file)
    const decrypted = await safeStorage.decryptStringAsync(encrypted)
    // 系统密钥轮换后，Electron 会要求用新密钥重新加密一次，否则下次可能解不开
    if (decrypted.shouldReEncrypt) {
      const reEncrypted = await safeStorage.encryptStringAsync(decrypted.result)
      await writeFile(file, reEncrypted)
    }
    return decrypted.result.trim() || null
  } catch {
    // 换了 Windows 账号、或 DPAPI 数据损坏时解不出来；当作没配，让用户重填
    return null
  }
}

async function clearSecret(name: SecretName): Promise<void> {
  const file = secretFile(name)
  if (existsSync(file)) await unlink(file)
}

// ---------------------------------------------------------------- AI Key

export const saveApiKey = (apiKey: string): Promise<void> => saveSecret('ai', apiKey)
export const loadApiKey = (): Promise<string | null> => loadSecret('ai')
export const clearApiKey = (): Promise<void> => clearSecret('ai')

// ---------------------------------------------------------------- 欧路授权码

/** 欧路 OpenAPI 的授权码形如 `NIS xxxxx`，前缀由主进程统一补齐（见 eudicApi.ts） */
export const saveEudicToken = (token: string): Promise<void> => saveSecret('eudic', token)
export const loadEudicToken = (): Promise<string | null> => loadSecret('eudic')
export const clearEudicToken = (): Promise<void> => clearSecret('eudic')

// ---------------------------------------------------------------- Azure 语音 Key

export const saveTtsKey = (key: string): Promise<void> => saveSecret('tts', key)
export const loadTtsKey = (): Promise<string | null> => loadSecret('tts')
export const clearTtsKey = (): Promise<void> => clearSecret('tts')
