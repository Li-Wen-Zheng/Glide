/**
 * 轻量 SemVer 解析与比较（纯函数，用于设置页「检查更新」）。
 */

export interface SemverParts {
  major: number
  minor: number
  patch: number
  prerelease: string[]
}

const SEMVER_RE = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/

export function parseSemver(input: string): SemverParts | null {
  const match = SEMVER_RE.exec(input.trim())
  if (!match) return null
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split('.').filter(Boolean) : []
  }
}

/**
 * 比较两个版本号：`a > b` 返回 `1`，`a < b` 返回 `-1`，相等返回 `0`。
 * 任一版本不可解析时返回 `0`。
 */
export function compareSemver(a: string, b: string): -1 | 0 | 1 {
  const pa = parseSemver(a)
  const pb = parseSemver(b)
  if (!pa || !pb) return 0

  if (pa.major !== pb.major) return pa.major > pb.major ? 1 : -1
  if (pa.minor !== pb.minor) return pa.minor > pb.minor ? 1 : -1
  if (pa.patch !== pb.patch) return pa.patch > pb.patch ? 1 : -1

  // 正式版 > 预发布版
  const aPre = pa.prerelease
  const bPre = pb.prerelease
  if (aPre.length === 0 && bPre.length === 0) return 0
  if (aPre.length === 0) return 1
  if (bPre.length === 0) return -1

  const len = Math.max(aPre.length, bPre.length)
  for (let i = 0; i < len; i += 1) {
    const ai = aPre[i]
    const bi = bPre[i]
    if (ai === undefined) return -1
    if (bi === undefined) return 1
    if (ai === bi) continue
    const aNum = /^\d+$/.test(ai) ? Number(ai) : null
    const bNum = /^\d+$/.test(bi) ? Number(bi) : null
    if (aNum !== null && bNum !== null) return aNum > bNum ? 1 : -1
    if (aNum !== null) return -1
    if (bNum !== null) return 1
    return ai > bi ? 1 : -1
  }
  return 0
}

export function isNewerVersion(candidate: string, current: string): boolean {
  return compareSemver(candidate, current) > 0
}
