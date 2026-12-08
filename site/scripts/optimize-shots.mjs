// 把 .tmp/site-shots/out 里的 2x PNG 截图转成 WebP，并生成模糊占位清单。
// 用法：node scripts/optimize-shots.mjs
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const SRC = join(ROOT, '..', '.tmp', 'site-shots', 'out')
const OUT = join(ROOT, 'public', 'shots')
const MANIFEST = join(ROOT, 'src', 'generated', 'shots.json')

const WIDTH = 2000

const FILES = [
  '01-library-light',
  '02-settings-ui',
  '03-book-detail-heatmap',
  '04-book-context-menu',
  '05-library-sepia',
  '05-library-dark',
  '10-reader-spread-light',
  '11-reader-toc',
  '12-reader-typography',
  '13-reader-bookmark',
  '20-hover-word',
  '21-selection-menu',
  '22-dict-panel',
  '23-dict-occurrences',
  '24-dict-ai-streaming',
  '25-dict-ai-done',
  '26-ai-panel-streaming',
  '27-ai-panel-done',
  '28-tts-bar',
  '29-notes-panel',
  '30-reader-sepia',
  '30-reader-dark',
  '40-review-front',
  '41-review-revealed',
  '42-review-sentence-front',
  '43-review-sentence-revealed',
  '44-review-catalog',
]

await mkdir(OUT, { recursive: true })
await mkdir(dirname(MANIFEST), { recursive: true })

const manifest = {}
let bytes = 0

for (const name of FILES) {
  const src = join(SRC, `${name}.png`)
  if (!existsSync(src)) {
    console.warn(`skip (missing): ${name}`)
    continue
  }
  const buf = await readFile(src)
  const img = sharp(buf)
  const meta = await img.metadata()

  const main = await sharp(buf)
    .resize({ width: WIDTH, withoutEnlargement: true })
    .webp({ quality: 82, effort: 6 })
    .toBuffer()
  await writeFile(join(OUT, `${name}.webp`), main)
  bytes += main.byteLength

  const tiny = await sharp(buf)
    .resize({ width: 24 })
    .blur(1.2)
    .webp({ quality: 45 })
    .toBuffer()

  manifest[name] = {
    src: `/shots/${name}.webp`,
    w: meta.width,
    h: meta.height,
    ratio: Number((meta.width / meta.height).toFixed(4)),
    blur: `data:image/webp;base64,${tiny.toString('base64')}`,
    kb: Math.round(main.byteLength / 1024),
  }
  console.log(`${name}  ${manifest[name].kb} KB`)
}

await writeFile(MANIFEST, `${JSON.stringify(manifest, null, 2)}\n`)
console.log(`\n${Object.keys(manifest).length} 张，共 ${(bytes / 1048576).toFixed(2)} MB`)
