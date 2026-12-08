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
