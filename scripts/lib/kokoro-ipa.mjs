// IPA → Kokoro(Misaki) 音素 归一化
//
// 词库音标来自 ipa-dict（英式/美式 IPA），Kokoro 的音素表是 Misaki 那一套
// （见 HeadTTS README Appendix B），两者不能直接互喂：
//   - 音标里的 eɪ / aɪ / aʊ / ɔɪ / oʊ / əʊ 在 Kokoro 里分别是 A / I / W / Y / O / Q；
//   - ɝ / ɚ 要拆成 ɜɹ；
//   - tʃ / dʒ 要换成 ʧ / ʤ；
//   - ASCII g / r 要换成 ɡ / ɹ。
// 不归一化时 tokenizer 会把不认识的字符静默丢掉（tokenizer.json 的 normalizer 是一条
// 白名单正则），听起来就是缺音、吞音。所以这里既做替换，也做「丢字符」检查并在构建报告里列出来。
//
// 本文件同时被 scripts/headtts-spike.mjs（M0）与 scripts/build-dict-audio.mjs（M3）使用。

/**
 * tokenizer.json normalizer 的白名单，逐字符照抄（取反字符类：命中 = 不允许）。
 * 来源：onnx-community/Kokoro-82M-v1.0-ONNX-timestamped 的 tokenizer.json。
 * 与它保持一致很重要：normalizer 会把不匹配的字符整段删掉，听感上就是吞音。
 */
const NOT_ALLOWED_RE = new RegExp(
  '[^$;:,.!?\\u2014\\u2026"()\\u201c\\u201d \\u0303\\u02a3\\u02a5\\u02a6\\u02a8\\u1d5d\\uab67AIOQSTWY\\u1d4a' +
    'abcdefhijklmnopqrstuvwxyz\\u0251\\u0250\\u0252\\u00e6\\u03b2\\u0254\\u0255\\u00e7\\u0256\\u00f0\\u02a4\\u0259' +
    '\\u025a\\u025b\\u025c\\u025f\\u0261\\u0265\\u0268\\u026a\\u029d\\u026f\\u0270\\u014b\\u0273\\u0272\\u0274\\u00f8' +
    '\\u0278\\u03b8\\u0153\\u0279\\u027e\\u027b\\u0281\\u027d\\u0282\\u0283\\u0288\\u02a7\\u028a\\u028b\\u028c\\u0263' +
    '\\u0264\\u03c7\\u028e\\u0292\\u0294\\u02c8\\u02cc\\u02d0\\u02b0\\u02b2\\u2193\\u2192\\u2197\\u2198\\u1d7b]'
)

export function isAllowedChar(ch) {
  return ch.length === 1 && !NOT_ALLOWED_RE.test(ch)
}

/** 音标归一化替换表，顺序敏感：先处理带重音的复合符号，再处理单元音/辅音 */
const REPLACEMENTS = [
  ['ˈɝ', 'ˈɜɹ'],
  ['ˌɝ', 'ˌɜɹ'],
  ['ɝ', 'ɜɹ'],
  ['ɚ', 'ɜɹ'],
  ['tʃ', 'ʧ'],
  ['dʒ', 'ʤ'],
  ['eɪ', 'A'],
  ['aɪ', 'I'],
  ['aʊ', 'W'],
  ['ɔɪ', 'Y'],
  ['oʊ', 'O'],
  ['əʊ', 'Q'],
  ['g', 'ɡ'],
  ['r', 'ɹ']
]

/**
 * 归一化一条 IPA 音标。
 * @param {string} ipa 词典里的音标（可带 ˈ / ˌ / ː）
 * @returns {{phonemes: string, dropped: string[]}} phonemes 可直接作为 HeadTTS phonetic 输入；dropped 是被白名单丢掉的字符（去重）
 */
export function normalizeIpa(ipa) {
  let s = String(ipa ?? '').trim()
  // 去掉空音标、占位符、括号等词典洁癖
  s = s.replace(/[()[\]{}]/g, '').replace(/\s+/g, ' ')
  for (const [from, to] of REPLACEMENTS) s = s.split(from).join(to)
  const dropped = []
  let out = ''
  for (const ch of s) {
    if (ch === ' ') continue
    if (isAllowedChar(ch)) out += ch
    else if (!dropped.includes(ch)) dropped.push(ch)
  }
  return { phonemes: out, dropped }
}

/** 只做检查：返回输入里不在白名单的字符（构建报告用，不修改内容） */
export function unknownChars(s) {
  const bad = []
  for (const ch of String(s ?? '')) if (ch !== ' ' && !isAllowedChar(ch) && !bad.includes(ch)) bad.push(ch)
  return bad
}

/** 是不是一条可用音标（不是空、不是「见词条」之类的中文占位） */
export function isUsableIpa(ipa) {
  if (!ipa) return false
  return /[a-zæɑɒɐɔəɜɛɪʊʌɚɝʃʒθðŋɹɡ]/.test(String(ipa))
}

/** 把一条音标装进 HeadTTS 的 phonetic 输入项（末尾留空格，与 README 示例一致） */
export function phoneticItem(ipa, word) {
  const { phonemes } = normalizeIpa(ipa)
  return { type: 'phonetic', value: phonemes + ' ', subtitles: `${word} ` }
}
