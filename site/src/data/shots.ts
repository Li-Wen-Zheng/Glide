import manifest from '../generated/shots.json'

export type ShotMeta = {
  src: string
  w: number
  h: number
  ratio: number
  blur: string
  kb: number
}

/**
 * 清单里的 src 是站点根路径（/shots/xxx.webp）。部署到 GitHub Pages 这类子路径时
 * 根路径会 404，这里统一按构建 base 解析成相对路径。
 */
function resolveBase(src: string): string {
  return `${import.meta.env.BASE_URL}${src.replace(/^\//, '')}`
}

export const shots = Object.fromEntries(
  Object.entries(manifest as Record<string, ShotMeta>).map(([name, meta]) => [
    name,
    { ...meta, src: resolveBase(meta.src) },
  ]),
) as unknown as Record<string, ShotMeta>

export type ShotName = keyof typeof manifest

export function shot(name: ShotName): ShotMeta {
  const meta = shots[name]
  if (!meta) throw new Error(`未知截图：${name}`)
  return meta
}
