import { createHash, randomUUID } from 'node:crypto'
import type { VocabInput, VocabPatch, VocabWord } from '@core/types'
import { normalizeTerm } from '@core/vocab/extract'
import { getDb } from '../connection'

export interface VocabRow {
  id: string
  term: string
  definition: string | null
  sentence: string | null
  book_id: string | null
  book_title: string | null
  cfi: string | null
  note: string | null
  source: string
  created_at: number
  due_at: number | null
  state: number | null
  reps: number | null
}

export const mapWordRow = (row: VocabRow): VocabWord => ({
  id: row.id,
  term: row.term,
  definition: row.definition,
  sentence: row.sentence,
  bookId: row.book_id,
  bookTitle: row.book_title,
  cfi: row.cfi,
  note: row.note,
  source: row.source,
  createdAt: row.created_at,
  dueAt: row.due_at ?? row.created_at,
  state: row.state ?? 0,
  reps: row.reps ?? 0
})

const termHash = (term: string): string =>
  createHash('sha1').update(normalizeTerm(term)).digest('hex')

/** 收藏一句话。同一句重复收藏直接返回已有记录。 */
export function addWord(input: VocabInput): { id: string; duplicate: boolean } {
  const term = input.term.trim()
  if (!term) throw new Error('内容为空，无法收藏')

  const hash = termHash(term)
  const existing = getDb().prepare('SELECT id FROM vocab_words WHERE term_hash = ?').get(hash) as
    | { id: string }
    | undefined
  if (existing) return { id: existing.id, duplicate: true }

  const id = randomUUID()
  const now = Date.now()
  getDb()
    .prepare(
      `INSERT INTO vocab_words
         (id, term, term_hash, definition, sentence, context_before, context_after,
          book_id, book_title, cfi, source, note, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      id,
      term,
      hash,
      input.definition ?? null,
      input.sentence ?? term,
      input.contextBefore ?? null,
      input.contextAfter ?? null,
      input.bookId ?? null,
      input.bookTitle ?? null,
      input.cfi ?? null,
      input.source ?? 'ai',
      input.note ?? null,
      now,
      now
    )
  return { id, duplicate: false }
}

export function getWord(id: string): VocabWord | null {
  const row = getDb()
    .prepare(
      `SELECT w.*, r.due_at, r.state, r.reps
         FROM vocab_words w
         LEFT JOIN vocab_reviews r ON r.word_id = w.id
        WHERE w.id = ?`
    )
    .get(id) as unknown as VocabRow | undefined
  return row ? mapWordRow(row) : null
}

/** 按创建时间倒序；query 同时匹配内容与释义 */
export function listWords(query?: string): VocabWord[] {
  const trimmed = (query ?? '').trim()
  const base = `SELECT w.*, r.due_at, r.state, r.reps
                  FROM vocab_words w
                  LEFT JOIN vocab_reviews r ON r.word_id = w.id`
  const rows = trimmed
    ? (getDb()
        .prepare(`${base} WHERE w.term LIKE ? OR w.definition LIKE ? ORDER BY w.created_at DESC`)
        .all(`%${trimmed}%`, `%${trimmed}%`) as unknown as VocabRow[])
    : (getDb().prepare(`${base} ORDER BY w.created_at DESC`).all() as unknown as VocabRow[])
  return rows.map(mapWordRow)
}

export function updateWord(id: string, patch: VocabPatch): void {
  getDb()
    .prepare(
      `UPDATE vocab_words SET
         definition = COALESCE(?, definition),
         note       = COALESCE(?, note),
         updated_at = ?
       WHERE id = ?`
    )
    .run(patch.definition ?? null, patch.note ?? null, Date.now(), id)
}

export function deleteWord(id: string): void {
  getDb().prepare('DELETE FROM vocab_words WHERE id = ?').run(id)
}

export function countWords(): number {
  return (getDb().prepare('SELECT COUNT(*) AS n FROM vocab_words').get() as { n: number }).n
}
