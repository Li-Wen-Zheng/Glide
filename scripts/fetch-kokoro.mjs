// 下载 / 校验 Kokoro + HeadTTS 构建期资源到 scripts/.cache/kokoro/（不进仓库、不进安装包）
//
// 产物目录（供 build-dict-audio.mjs / headtts-spike.mjs / 打包脚本复用）：
//   scripts/.cache/kokoro/headtts/            HeadTTS npm 包解包 + node_modules（ws / @huggingface/transformers）
//   scripts/.cache/kokoro/headtts/dictionaries/en-us.txt   CMUdict→IPA→Misaki 字典（包自带，见 README Appendix B）
//   scripts/.cache/kokoro/voices/<voice>.bin  音色
//   scripts/.cache/kokoro/models/{fp32,fp16,q8}/          可直接传给 transformers.js from_pretrained 的本地目录
//   scripts/.cache/kokoro/manifest.json       版本 / 大小 / sha256 / 来源，供 check-dict-assets 与报告引用
//
// 校验：
//   - HF 大文件（LFS）比对官方 sha256（tree API 的 lfs.oid）；小文件无官方哈希，记录本地 sha256；
//   - npm 包比对 registry 的 shasum（sha1），同时记录 sha256；
//   - 已存在且哈希一致的文件跳过（断点续跑是这个脚本唯一的「续」语义，不做半文件恢复）。
//
// 用法：
//   node scripts/fetch-kokoro.mjs                 # 全部资源
//   node scripts/fetch-kokoro.mjs --dtype q8,fp16 # 只下指定模型档
//   node scripts/fetch-kokoro.mjs --skip-install  # 只下载，不装 Node 端依赖
//   node scripts/fetch-kokoro.mjs --check         # 只校验，不下载（CI/打包前用）
//
// 许可：HeadTTS MIT、Kokoro-82M Apache-2.0、CMUdict（简化 BSD）。无 eSpeak / GPL。

import { createHash } from 'node:crypto'
import { createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, linkSync, copyFileSync } from 'node:fs'
import { dirname, join, basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { pipeline } from 'node:stream/promises'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const CACHE = join(ROOT, 'scripts', '.cache', 'kokoro')
const DOWNLOADS = join(CACHE, 'downloads')
const HEADTTS_DIR = join(CACHE, 'headtts')
const VOICE_DIR = join(CACHE, 'voices')
const MODEL_ROOT = join(CACHE, 'models')
const MANIFEST = join(CACHE, 'manifest.json')

const HEADTTS_VERSION = '1.4.0'
const HEADTTS_REGISTRY = 'https://registry.npmmirror.com'
const HF_REPO = 'onnx-community/Kokoro-82M-v1.0-ONNX-timestamped'
// 国内直连 huggingface.co 常被墙（Node fetch 不走系统代理），默认走镜像；可用 KOKORO_HF_BASE 覆盖
const HF_BASES = [...new Set([process.env.KOKORO_HF_BASE || 'https://hf-mirror.com', 'https://huggingface.co'])]

// dtype → HF 里的 onnx 文件名（transformers.js 的 dtype 后缀映射）
const DTYPES = {
  fp32: { file: 'onnx/model.onnx', size: 325532171 },
  fp16: { file: 'onnx/model_fp16.onnx', size: 163232776 },
  q8: { file: 'onnx/model_quantized.onnx', size: 92361055 }
}
const VOICES = ['af_heart', 'af_bella', 'am_fenrir', 'bf_emma']
const SMALL_FILES = ['config.json', 'tokenizer.json', 'tokenizer_config.json']

// 官方 LFS sha256（2026-12 取自 HF tree API），无网也能校验
const KNOWN_SHA256 = {
  'onnx/model.onnx': '651ea8291843a92276a4a003581a215cb07d15e47dde6fcfb1b768f9a1682054',
  'onnx/model_fp16.onnx': '220724d5c5e0cc01be30f38faa6cf0c895a7cde6e7773e91db2973c8c7e5123c',
  'onnx/model_quantized.onnx': 'c0c02b3299fd97c34ea92a98e6d41eaa1a739c8f77bf685aac34bd7b34c1132c',
  'voices/af_heart.bin': 'd583ccff3cdca2f7fae535cb998ac07e9fcb90f09737b9a41fa2734ec44a8f0b',
  'voices/af_bella.bin': 'f69d836209b78eb8c66e75e3cda491e26ea838a3674257e9d4e5703cbaf55c8b',
  'voices/am_fenrir.bin': 'c27989f741f7ee34d273a39d8a595cc0837d35f5ced9a29b7cc162614616df43',
  'voices/bf_emma.bin': '669fe0647f9dd04fcab92f1439a40eeb4c8b4ab1f82e4996fe3d918ce4a63b73'
}

const log = (...a) => console.log(...a)
const warn = (...a) => console.warn(...a)
const ensureDir = (d) => mkdirSync(d, { recursive: true })
const mb = (n) => `${(n / 1024 / 1024).toFixed(1)}MB`

// ---------------------------------------------------------------- 参数

function parseArgs(argv) {
  const args = { dtype: Object.keys(DTYPES), install: true, check: false, force: false }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--dtype') {
      const list = argv[++i].split(',').map((s) => s.trim()).filter(Boolean)
      for (const d of list) if (!DTYPES[d]) throw new Error(`未知 dtype：${d}（可选 ${Object.keys(DTYPES).join('/')}）`)
      args.dtype = list
    } else if (a === '--skip-install') args.install = false
    else if (a === '--check') args.check = true
    else if (a === '--force') args.force = true
    else if (a === '--help' || a === '-h') {
      log(
        [
          '用法：node scripts/fetch-kokoro.mjs [选项]',
          '  --dtype q8,fp16   只下指定模型档（默认 fp32,fp16,q8）',
          '  --skip-install    不装 HeadTTS 的 Node 端依赖',
          '  --check           只校验本地资源，缺什么报什么，不下载',
          '  --force           忽略已有文件重新下载'
        ].join('\n')
      )
      process.exit(0)
    } else throw new Error(`未知参数：${a}`)
  }
  return args
}

const args = parseArgs(process.argv.slice(2))

// ---------------------------------------------------------------- 工具

function sha256File(file) {
  const h = createHash('sha256')
  h.update(readFileSync(file))
  return h.digest('hex')
}

async function sha256Stream(stream) {
  const h = createHash('sha256')
  let bytes = 0
  for await (const chunk of stream) {
    h.update(chunk)
    bytes += chunk.length
  }
  return { sha256: h.digest('hex'), bytes }
}

async function getJson(url) {
  let lastError = null
  for (const base of HF_BASES) {
    const real = url.replace('{hf}', base)
    try {
      const res = await fetch(real, { headers: { 'user-agent': 'glide-fetch-kokoro/1' } })
      if (!res.ok) throw new Error(`GET ${real} → HTTP ${res.status}`)
      return res.json()
    } catch (error) {
      lastError = error
    }
  }
  throw lastError
}

/** HF 文件：镜像 → 官方依次尝试 */
async function downloadHf(relPath, dest, opts) {
  let lastError = null
  for (const base of HF_BASES) {
    try {
      return await download(`${base}/${HF_REPO}/resolve/main/${relPath}`, dest, opts)
    } catch (error) {
      lastError = error
      warn(`  换源：${relPath}（${error.message}）`)
    }
  }
  throw lastError
}

/** 流式下载到 .part，成功后再改名，避免半文件被当成完整资源 */
async function download(url, dest, { expectBytes = 0, what = '' } = {}) {
  ensureDir(dirname(dest))
  const part = `${dest}.part`
  const started = Date.now()
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      rmSync(part, { force: true })
      const res = await fetch(url, { headers: { 'user-agent': 'glide-fetch-kokoro/1' } })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const total = Number(res.headers.get('content-length') ?? 0) || expectBytes
      const h = createHash('sha256')
      let bytes = 0
      let lastLog = 0
      const out = createWriteStream(part)
      await pipeline(
        res.body,
        async function* (source) {
          for await (const chunk of source) {
            h.update(chunk)
            bytes += chunk.length
            const now = Date.now()
            if (now - lastLog > 5000) {
              lastLog = now
              const pct = total ? ((bytes / total) * 100).toFixed(1) + '%' : ''
              log(`  ${what || basename(dest)} ${mb(bytes)}${total ? ` / ${mb(total)} ${pct}` : ''}`)
            }
            yield chunk
          }
        },
        out
      )
      const sha256 = h.digest('hex')
      if (expectBytes && bytes !== expectBytes) {
        throw new Error(`大小不符：${bytes} != ${expectBytes}`)
      }
      renameSync(part, dest)
      log(`  ✓ ${what || basename(dest)} ${mb(bytes)} ${(bytes / 1024 / 1024 / ((Date.now() - started) / 1000)).toFixed(1)}MB/s`)
      return { sha256, bytes }
    } catch (error) {
      rmSync(part, { force: true })
      if (attempt === 3) throw new Error(`下载失败 ${url}：${error.message}`)
      warn(`  重试 ${attempt}/2：${url}（${error.message}）`)
      await new Promise((r) => setTimeout(r, 1500 * attempt))
    }
  }
  throw new Error('unreachable')
}

function npm(argsArr, cwd) {
  const cmd = process.platform === 'win32' ? 'npm.cmd' : 'npm'
  const res = spawnSync(cmd, argsArr, { cwd, stdio: 'inherit', shell: process.platform === 'win32' })
  if (res.status !== 0) throw new Error(`npm ${argsArr.join(' ')} 失败（exit ${res.status}）`)
}

// ---------------------------------------------------------------- 校验清单

let previous = null
if (existsSync(MANIFEST)) {
  try {
    previous = JSON.parse(readFileSync(MANIFEST, 'utf8'))
  } catch {
    warn('manifest.json 解析失败，按首次运行处理')
  }
}

function verifyOne(entry, file) {
  if (!existsSync(file)) return { ok: false, reason: '缺失' }
  const size = statSync(file).size
  if (entry.bytes && size !== entry.bytes) return { ok: false, reason: `大小 ${size} != ${entry.bytes}` }
  const sha256 = sha256File(file)
  if (entry.sha256 && sha256 !== entry.sha256) return { ok: false, reason: `sha256 不符（本地 ${sha256.slice(0, 12)}…）` }
  return { ok: true, sha256, bytes: size }
}

// ---------------------------------------------------------------- 1. HeadTTS npm 包

async function fetchHeadtts() {
  log('· HeadTTS 包')
  ensureDir(HEADTTS_DIR)
  const meta = await getJson(`${HEADTTS_REGISTRY}/@met4citizen%2fheadtts/${HEADTTS_VERSION}`)
  const tarball = meta.dist.tarball
  const tgz = join(DOWNLOADS, `headtts-${HEADTTS_VERSION}.tgz`)
  const prev = previous?.headtts
  const skipExisting = !args.force && existsSync(tgz) && prev?.shasum && sha256File(tgz) === prev.sha256

  if (!skipExisting) {
    if (args.check) return { ...(prev ?? {}), present: false }
    const got = await download(tarball, tgz, { what: tgz })
    if (meta.dist.shasum) {
      const sha1 = createHash('sha1').update(readFileSync(tgz)).digest('hex')
      if (sha1 !== meta.dist.shasum) throw new Error(`HeadTTS 包 shasum 不符：${sha1}`)
    }
    log(`  ✓ shasum 校验通过（v${HEADTTS_VERSION}）`)
    // 解包：显式用 Windows 自带的 bsdtar；Git Bash 的 GNU tar 会把 "E:\..." 当成远程主机
    const tmp = join(DOWNLOADS, 'headtts-extract')
    rmSync(tmp, { recursive: true, force: true })
    ensureDir(tmp)
    const tarBin = process.platform === 'win32'
      ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe')
      : 'tar'
    const tar = spawnSync(tarBin, ['-xzf', tgz, '-C', tmp], { stdio: 'inherit' })
    if (tar.status !== 0) throw new Error('解包 HeadTTS 失败')
    const pkgDir = join(tmp, 'package')
    if (!existsSync(join(pkgDir, 'modules', 'headtts-node.mjs'))) throw new Error('HeadTTS 包结构不符：缺 modules/headtts-node.mjs')
    rmSync(HEADTTS_DIR, { recursive: true, force: true })
    renameSync(pkgDir, HEADTTS_DIR)
    rmSync(tmp, { recursive: true, force: true })
    log('  ✓ 已解包到 scripts/.cache/kokoro/headtts')
  } else {
    log('  ✓ 已存在，跳过下载')
  }

  const dict = join(HEADTTS_DIR, 'dictionaries', 'en-us.txt')
  if (!existsSync(dict)) throw new Error('HeadTTS 包缺 dictionaries/en-us.txt')
  const dictSha = sha256File(dict)

  if (args.install && !args.check) {
    const marker = join(HEADTTS_DIR, 'node_modules', '@huggingface', 'transformers', 'package.json')
    const ortMarker = join(HEADTTS_DIR, 'node_modules', 'onnxruntime-node', 'package.json')
    if (!existsSync(marker) || !existsSync(ortMarker)) {
      log('· 安装 HeadTTS Node 端依赖（ws / @huggingface/transformers，--ignore-scripts）')
      // --ignore-scripts：包的 postinstall 是 POSIX 的 mkdir -p -m 777，Windows 会失败；不影响运行
      npm(['install', '--ignore-scripts', '--omit=dev', '--no-audit', '--no-fund', '--loglevel=error'], HEADTTS_DIR)
      if (!existsSync(marker)) throw new Error('依赖安装后仍找不到 @huggingface/transformers')
      log('  ✓ 依赖就绪')
    } else {
      log('  ✓ 依赖已存在')
    }
  }

  return {
    version: HEADTTS_VERSION,
    tarball,
    sha256: sha256File(tgz),
    dictionary: { file: 'headtts/dictionaries/en-us.txt', sha256: dictSha, bytes: statSync(dict).size },
    license: 'MIT'
  }
}

// ---------------------------------------------------------------- 2. 模型 + 音色

async function fetchModels() {
  log('· Kokoro ONNX 模型')
  ensureDir(MODEL_ROOT)
  // tree API 只用来补官方哈希，拿不到就用内置表，不影响下载
  let official = new Map()
  try {
    const tree = await getJson(`{hf}/api/models/${HF_REPO}/tree/main?recursive=true`)
    official = new Map(tree.map((e) => [e.path, e.lfs?.oid ?? '']))
  } catch (error) {
    warn(`  官方哈希列表不可用（${error.message}），使用内置哈希`)
  }

  const models = {}
  for (const [dtype, def] of Object.entries(DTYPES)) {
    if (!args.dtype.includes(dtype)) continue
    const src = join(CACHE, def.file.replace('/', '_'))
    const expectedSha = official.get(def.file) || KNOWN_SHA256[def.file] || ''
    const prev = previous?.models?.[dtype]
    let entry = prev && prev.sha256 === expectedSha ? prev : null

    if (entry && verifyOne(entry, src).ok && existsSync(src)) {
      log(`  ✓ ${dtype} 已存在（${mb(statSync(src).size)}）`)
    } else if (args.check) {
      models[dtype] = { file: def.file, sha256: expectedSha, bytes: def.size, present: false }
      continue
    } else {
      const got = await downloadHf(def.file, src, { expectBytes: def.size, what: `model(${dtype})` })
      if (expectedSha && got.sha256 !== expectedSha) throw new Error(`sha256 不符：${def.file}`)
      entry = { file: def.file, sha256: got.sha256, bytes: got.bytes, verified: Boolean(expectedSha) }
    }

    // 组成本地目录：config/tokenizer 齐备，onnx 文件名按 transformers dtype 后缀
    const dir = join(MODEL_ROOT, dtype)
    ensureDir(join(dir, 'onnx'))
    for (const name of SMALL_FILES) {
      const dest = join(dir, name)
      if (!existsSync(dest)) {
        const hf = join(CACHE, name)
        if (!existsSync(hf)) await downloadHf(name, hf, { what: name })
        copyFileSync(hf, dest)
      }
    }
    const onnxDest = join(dir, 'onnx', basename(def.file))
    if (!existsSync(onnxDest)) {
      try {
        linkSync(src, onnxDest) // 同卷硬链接，不额外占盘
      } catch {
        copyFileSync(src, onnxDest)
      }
    }
    models[dtype] = { ...entry, dir, size: statSync(onnxDest).size }
  }

  log('· 音色')
  ensureDir(VOICE_DIR)
  const voices = {}
  for (const v of VOICES) {
    const dest = join(VOICE_DIR, `${v}.bin`)
    const file = `voices/${v}.bin`
    const expectedSha = official.get(file) || KNOWN_SHA256[file] || ''
    const prev = previous?.voices?.[v]
    if (!args.force && existsSync(dest) && prev?.sha256 === expectedSha && verifyOne(prev, dest).ok) {
      log(`  ✓ ${v}`)
      voices[v] = prev
      continue
    }
    if (args.check) {
      voices[v] = { sha256: expectedSha, present: false }
      continue
    }
    const got = await downloadHf(file, dest, { expectBytes: 522240, what: `voice ${v}` })
    if (expectedSha && got.sha256 !== expectedSha) throw new Error(`sha256 不符：${file}`)
    voices[v] = { sha256: got.sha256, bytes: got.bytes }
  }
  return { models, voices }
}

// ---------------------------------------------------------------- 3. 汇总

function writeManifest(data) {
  const rel = (p) => (p ? p.slice(CACHE.length + 1).replace(/\\/g, '/') : p)
  const manifest = {
    format: 'glide-kokoro-assets',
    fetchedAt: new Date().toISOString(),
    engine: { name: 'Kokoro-82M', license: 'Apache-2.0', repo: HF_REPO },
    headtts: data.headtts,
    models: Object.fromEntries(
      Object.entries(data.models).map(([dtype, m]) => [
        dtype,
        { file: m.file, dir: rel(m.dir), sha256: m.sha256, bytes: m.bytes ?? m.size, verified: m.verified ?? false, present: m.present }
      ])
    ),
    voices: data.voices
  }
  writeFileSync(MANIFEST, JSON.stringify(manifest, null, 2) + '\n')
  log(`· manifest → ${MANIFEST}`)
  return manifest
}

// ---------------------------------------------------------------- 主流程

async function main() {
  ensureDir(CACHE)
  ensureDir(DOWNLOADS)
  log(`Kokoro 资源 → ${CACHE}${args.check ? '（仅校验）' : ''}\n`)

  const headtts = await fetchHeadtts()
  const rest = await fetchModels()
  const manifest = writeManifest({ headtts, ...rest })

  const total =
    Object.values(manifest.models).reduce((n, m) => n + (m.bytes ?? m.size ?? 0), 0) +
    Object.values(manifest.voices).reduce((n, v) => n + (v.bytes ?? 0), 0)
  log(`\n合计：模型 ${Object.keys(manifest.models).join('/')}，音色 ${Object.keys(manifest.voices).join('/')}，${mb(total)}`)

  if (args.check) {
    const missing = []
    for (const [dtype, m] of Object.entries(manifest.models)) if (m.present === false) missing.push(`模型 ${dtype}`)
    for (const [v, e] of Object.entries(manifest.voices)) if (e.present === false) missing.push(`音色 ${v}`)
    if (!existsSync(join(HEADTTS_DIR, 'modules', 'headtts-node.mjs'))) missing.push('HeadTTS 包')
    if (missing.length) {
      warn(`\n缺失：${missing.join('、')}\n修复：node scripts/fetch-kokoro.mjs`)
      process.exit(1)
    }
    log('\n校验通过。')
  }
}

main().catch((error) => {
  console.error(`\n✗ ${error.message}`)
  process.exit(1)
})
