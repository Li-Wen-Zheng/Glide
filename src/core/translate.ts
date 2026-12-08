/**
 * 免 Key 免费句子翻译的纯逻辑辅助函数（不依赖 Electron / Node）。
 *
 * 供主进程翻译服务与单元测试共用：
 *   - 自动识别中英翻译方向
 *   - 长句/长段按句界切块，避开单次请求字符上限
 *   - 解析微软必应中国（cn.bing.com）与网易有道（dict.youdao.com）回包
 */

export const FREE_TRANSLATE_PROVIDER_LABEL: Record<'bing' | 'youdao', string> = {
  bing: '微软必应翻译（国内）',
  youdao: '网易有道翻译（国内）'
}

export type TranslateTargetLang = 'zh-Hans' | 'en'

/**
 * 判定翻译目标语种：中文为主时翻成英文，其余（英文为主）翻成简体中文。
 */
export function detectTargetLanguage(text: string): TranslateTargetLang {
  const sample = (text ?? '').slice(0, 800)
  let cjk = 0
  let latin = 0
  for (let i = 0; i < sample.length; i += 1) {
    const code = sample.charCodeAt(i)
    if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0x3040 && code <= 0x30ff)
    ) {
      cjk += 1
    } else if ((code >= 65 && code <= 90) || (code >= 97 && code <= 122)) {
      latin += 1
    }
  }
  return cjk > latin && cjk >= 2 ? 'en' : 'zh-Hans'
}

/** 按硬上限切分过长片段：优先空格，其次直接切片 */
function splitLongSegment(segment: string, maxChars: number): string[] {
  const result: string[] = []
  let rest = segment.trim()
  while (rest.length > maxChars) {
    let cut = rest.lastIndexOf(' ', maxChars)
    if (cut < Math.floor(maxChars * 0.4)) cut = maxChars
    const head = rest.slice(0, cut).trim()
    if (head) result.push(head)
    rest = rest.slice(cut).trim()
  }
  if (rest) result.push(rest)
  return result
}

/**
 * 把待翻译文本切分成每段不超过 `maxChars` 的块，尽量在换行或句末标点处断开，
 * 避免长段落在机器翻译接口中被静默截断。
 */
export function splitTranslateChunks(text: string, maxChars: number): string[] {
  const normalized = String(text ?? '')
    .replace(/\r\n?/g, '\n')
    .trim()
  if (!normalized) return []
  const limit = Math.max(100, Math.floor(maxChars))
  if (normalized.length <= limit) return [normalized]

  const chunks: string[] = []
  const paragraphs = normalized
    .split(/\n+/)
    .map((p) => p.trim())
    .filter(Boolean)

  for (const para of paragraphs) {
    if (para.length <= limit) {
      chunks.push(para)
      continue
    }
    // 按中英文句末标点切成小句再合并装箱
    const sentences = para.match(/[^.!?。！？；;]+(?:[.!?。！？；;]+["'”’)\]]*)?|\S+/g) ?? [para]
    let current = ''
    for (const rawSentence of sentences) {
      const sentence = rawSentence.trim()
      if (!sentence) continue
      if (sentence.length > limit) {
        if (current) {
          chunks.push(current)
          current = ''
        }
        chunks.push(...splitLongSegment(sentence, limit))
        continue
      }
      if (!current) {
        current = sentence
      } else if (current.length + 1 + sentence.length <= limit) {
        current = `${current} ${sentence}`
      } else {
        chunks.push(current)
        current = sentence
      }
    }
    if (current) chunks.push(current)
  }

  return chunks
}

export interface BingAuthTokens {
  ig: string
  key: string
  token: string
}

/** 从 cn.bing.com/translator 页面脚本中提取匿名会话令牌 */
export function parseBingAuthTokens(html: string): BingAuthTokens | null {
  if (!html) return null
  const igMatch = html.match(/IG:\s*"([^"]+)"/)
  const helperMatch = html.match(/params_AbusePreventionHelper\s*=\s*\[(\d+),\s*"([^"]+)"/)
  if (!igMatch?.[1] || !helperMatch?.[1] || !helperMatch?.[2]) return null
  return {
    ig: igMatch[1],
    key: helperMatch[1],
    token: helperMatch[2]
  }
}

/** 解析必应 ttranslatev3 回包，异常或验证码响应返回 null */
export function parseBingTranslateResponse(data: unknown): string | null {
  if (!Array.isArray(data) || data.length === 0) return null
  const first = data[0] as { translations?: Array<{ text?: unknown }> } | null
  const translations = first?.translations
  if (!Array.isArray(translations) || translations.length === 0) return null
  const joined = translations
    .map((item) => (typeof item?.text === 'string' ? item.text : ''))
    .join('')
    .trim()
  return joined || null
}

/** 解析有道 jsonapi_s 回包（优先整句 fanyi，其次短语网络释义） */
export function parseYoudaoTranslateResponse(data: unknown, sourceText?: string): string | null {
  if (!data || typeof data !== 'object') return null
  const record = data as {
    fanyi?: { tran?: unknown }
    web_trans?: { 'web-translation'?: Array<{ trans?: Array<{ value?: unknown }> }> }
  }
  const fanyi = typeof record.fanyi?.tran === 'string' ? record.fanyi.tran.trim() : ''
  if (fanyi) return fanyi

  // 短语/单词有时不返回 fanyi 字段，尝试从首条网络释义兜底
  const words = (sourceText ?? '').trim().split(/\s+/).filter(Boolean).length
  if (words <= 6) {
    const webVal = record.web_trans?.['web-translation']?.[0]?.trans?.[0]?.value
    if (typeof webVal === 'string' && webVal.trim()) return webVal.trim()
  }
  return null
}
