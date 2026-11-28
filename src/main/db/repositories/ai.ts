import { getDb } from '../connection'

export function getCachedAnswer(promptHash: string): string | null {
  const row = getDb()
    .prepare('SELECT response_text FROM ai_requests WHERE prompt_hash = ?')
    .get(promptHash) as { response_text: string | null } | undefined
  return row?.response_text ?? null
}

export interface CacheRow {
  promptHash: string
  bookId: string | null
  cfi: string | null
  templateId: string
  model: string
  responseText: string
  inputTokens?: number
  outputTokens?: number
  latencyMs?: number
}

export function saveCachedAnswer(row: CacheRow): void {
  getDb()
    .prepare(
      `INSERT INTO ai_requests
         (prompt_hash, book_id, cfi, template_id, model, response_text, input_tokens, output_tokens, latency_ms, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(prompt_hash) DO UPDATE SET
         response_text = excluded.response_text,
         input_tokens  = excluded.input_tokens,
         output_tokens = excluded.output_tokens,
         latency_ms    = excluded.latency_ms,
         created_at    = excluded.created_at`
    )
    .run(
      row.promptHash,
      row.bookId,
      row.cfi,
      row.templateId,
      row.model,
      row.responseText,
      row.inputTokens ?? null,
      row.outputTokens ?? null,
      row.latencyMs ?? null,
      Date.now()
    )
}

export interface AiUsageStats {
  calls: number
  inputTokens: number
  outputTokens: number
}

export function getAiUsageStats(): AiUsageStats {
  const row = getDb()
    .prepare(
      `SELECT COUNT(*) AS calls,
              COALESCE(SUM(input_tokens), 0)  AS input_tokens,
              COALESCE(SUM(output_tokens), 0) AS output_tokens
         FROM ai_requests`
    )
    .get() as { calls: number; input_tokens: number; output_tokens: number }
  return { calls: row.calls, inputTokens: row.input_tokens, outputTokens: row.output_tokens }
}
