import type { PersonalGloss } from '@core/types'
import { getDb } from '../connection'

/**
 * 查词时要用到的「个人知识」，全部读自主库（cards / cards_srs / books）：
 *
 *   1. `findPersonalGloss`：同一个词（按 lemma 或 surface 归一、跨书）此前沉淀下来的
 *      那条句中释义。查词面板优先显示它，减少重复问 AI（docs/15 §8.4 出处提示）；
 *   2. `findWordKnowledge`：某个词根在个人复习库里是否认识 / 是否已掌握。
 *      同源词提示拿它当「要不要提示」的闸门——词根都不认识时提示只是噪音。
 *
 * 两处都只做 SELECT：不建表、不写库、不改 cards.ts 的去重与调度口径。
 * 词库（resources/dict/*.db）仍是只读静态文件，这里读的是用户自己的数据。
 *
 * ## 为什么这样查、为什么加缓存（R3/R4 修复）
 *
 * - **来源优先级写进 SQL**（CASE gloss_source user=0 / ai=1 / dict=2），再 `LIMIT 1`。
 *   旧写法先按 updated_at 取 50 行、再在内存里挑来源：历史导入卡的 book_id 为 NULL，
 *   可以绕过 idx_cards_dedupe 唯一索引，同一个词超过 50 行时更权威但更旧的 user 释义
 *   会被挤出结果集。ORDER BY 已经保证拿到的是真正的最高优先级，不需要 LIMIT 50。
 * - **lemma 精确查 + surface 兜底（R2 修复后不再是「lemma 未命中才兜底」）**：
 *   `lemma` 上只有部分索引 `idx_cards_lemma`，能走索引；`lower(c.surface)` 是表达式，
 *   EXPLAIN QUERY PLAN 实测 `SCAN c USING INDEX idx_cards_lemma + USE TEMP B-TREE FOR
 *   ORDER BY`（本任务不允许加 schema/索引）。但历史导入卡只有 surface、没有 lemma：
 *     · 个人释义：lemma 命中但最权威来源不是 user 时，仍要跑 surface 并把两路结果按
 *       (source rank, updatedAt) 取更优（shelter：lemma ai + surface user → user）；
 *       lemma 已是 user 时它就是最高优先级，不再多扫一次（这条取舍写进 docs/11 D89）。
 *     · 词根状态：只要某词根还没拿到 mastered，就再查一次 surface 并合并——任意一张卡
 *       毕业即 mastered（castles / sheltered：lemma 卡未毕业 + surface 卡已毕业 → true）。
 * - **LRU 缓存 256 项**：Alt 悬停气泡（HoverGloss）会对每个悬停词调用一次 dict.lookup，
 *   个人释义查询是主进程同步 SQL，不能每次悬停都重新查。缓存以 `SELECT total_changes()`
 *   为版本号：它统计的是**整条连接**的所有 INSERT/UPDATE/DELETE，不只 cards——翻页写
 *   reading_progress、写 reading_sessions 等无关写也会让版本变化、整张缓存清空。正确性
 *   没问题（只会清多、不会读旧），但「冷缓存」时要付一次 surface 兜底的代价。
 *   进程里只有一个连接（db/connection.ts 单例）。若要更准需要 cards 写入口的专用版本号
 *   （要改 cards.ts，另开任务），或只对负结果加 TTL（会让新建卡短暂读不到，未采用）。
 *   实测（20k 卡合成库、200 次采样，见本轮修复报告）：
 *     旧写法（OR lower(surface) + updated_at LIMIT 50）p50 10.4ms / p95 11.6ms；
 *     lemma 路径 p50 0.03ms / p95 0.04ms（走 idx_cards_lemma）；
 *     surface 兜底 p50 9.1ms / p95 9.8ms（冷路径，不是每次查词都付）；
 *     词根状态 lemma 路径 p50 0.05ms / p95 0.06ms；
 *     total_changes() 版本号 p50 0.001ms；
 *     重复查词（LRU 命中，含 IPC）端到端 p50 1.6–1.8ms / p95 2.3–3.3ms。
 */

/** 缓存上限：个人释义与词根状态各 256 项（一次查词最多写两条，够一次阅读会话的热词） */
const CACHE_LIMIT = 256

/** 词根状态：认识 = 个人复习库里有没有这个词的卡；已掌握 = 其中至少一张卡已毕业 */
export interface WordKnowledge {
  known: boolean
  mastered: boolean
}

/** 归一化为查询键：小写、去空白、去重、丢空串（卡片 lemma 建卡时已转小写，historical 数据靠 surface 兜底） */
function queryKeys(keys: string[]): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const key of keys) {
    const value = (key ?? '').trim().toLowerCase()
    if (!value || seen.has(value)) continue
    seen.add(value)
    out.push(value)
  }
  return out
}

/**
 * 缓存版本：只由 cards / cards_srs / books 变更及备份恢复主动递增，
 * 避免翻页写入 reading_progress / reading_sessions 时误把查词知识缓存整体冲空。
 */
let cacheDb: unknown = null
let cacheVersion = -1
let knowledgeRevision = 0
const glossCache = new Map<string, { gloss: PersonalGloss | null }>()
const knowledgeCache = new Map<string, Map<string, WordKnowledge>>()

/** 在修改卡片、调度或删书/恢复备份后调用，精确失效个人知识缓存 */
export function invalidateWordKnowledgeCache(): void {
  knowledgeRevision += 1
}

/** 供同进程只读缓存（如再遇见多词词组索引）复用同一套卡片变更版本号 */
export function getWordKnowledgeRevision(): number {
  return knowledgeRevision
}

function syncCache(): void {
  const db = getDb()
  if (db !== cacheDb || knowledgeRevision !== cacheVersion) {
    cacheDb = db
    cacheVersion = knowledgeRevision
    glossCache.clear()
    knowledgeCache.clear()
  }
}

/** LRU 读取：命中时把条目移到队尾（Map 的插入顺序即最近使用顺序） */
function cacheGet<T>(cache: Map<string, T>, key: string): T | undefined {
  if (!cache.has(key)) return undefined
  const value = cache.get(key)!
  cache.delete(key)
  cache.set(key, value)
  return value
}

function cacheSet<T>(cache: Map<string, T>, key: string, value: T): void {
  if (cache.has(key)) cache.delete(key)
  cache.set(key, value)
  if (cache.size > CACHE_LIMIT) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) cache.delete(oldest)
  }
}

function cacheKeyOf(keys: string[]): string {
  return keys.slice().sort().join('\u0000')
}

interface GlossRow {
  gloss: string
  gloss_source: string
  context: string
  updated_at: number
  book_title: string | null
  lemma: string | null
  surface: string | null
}

/** 个人释义的公共 SELECT：来源优先级写进 ORDER BY，LIMIT 1 直接拿最高优先级 */
function personalGlossQuery(condition: string): string {
  return `SELECT c.gloss, c.gloss_source, c.context, c.updated_at, b.title AS book_title,
                 c.lemma, c.surface
            FROM cards c
            LEFT JOIN books b ON b.id = c.book_id
           WHERE c.kind IN ('word', 'phrase')
             AND trim(c.gloss) <> ''
             AND ${condition}
           ORDER BY CASE c.gloss_source
                      WHEN 'user' THEN 0
                      WHEN 'ai' THEN 1
                      WHEN 'dict' THEN 2
                      ELSE 3
                    END,
                    c.updated_at DESC
           LIMIT 1`
}

/** 来源优先级：user 最权威（数字越小越优先，与 SQL 的 CASE 一致） */
const SOURCE_RANK: Record<string, number> = { user: 0, ai: 1, dict: 2 }

/** 两条候选释义谁更该显示：来源更权威优先，同级取最近更新 */
function isBetterGloss(next: GlossRow, current: GlossRow): boolean {
  const nextRank = SOURCE_RANK[next.gloss_source] ?? 3
  const currentRank = SOURCE_RANK[current.gloss_source] ?? 3
  if (nextRank !== currentRank) return nextRank < currentRank
  return next.updated_at > current.updated_at
}

function queryPersonalGloss(normalized: string[]): PersonalGloss | null {
  const db = getDb()
  const placeholders = normalized.map(() => '?').join(', ')
  // 1) lemma 精确查：走 idx_cards_lemma（建卡时 lemma 已小写，常见词都命中这里）
  const lemmaRow = db
    .prepare(personalGlossQuery(`c.lemma IN (${placeholders})`))
    .get(...normalized) as GlossRow | undefined
  // 2) surface 兜底：历史导入卡（lemma 为空或大小写漂移）没有 lemma，lower() 用不上索引。
  //    R2 修复：lemma 命中但最权威来源不是 user 时也要跑这一路——surface-only 的 user 释义
  //    可能比 lemma 的 ai 更该显示。R5 取舍：lemma 已经是 user 时它就是最高优先级，不再多扫
  //    一次 surface——历史卡里「lemma user 旧 + surface user 新」的同 rank 更新不会被取到；
  //    这类只有历史导入卡与 lemma user 卡共存时才会出现，用一次全表扫换这个边缘场景不值得
  //    （口径写进 docs/11 D89）。若将来要补，只对 user 行加一次 surface 查询即可。
  let best = lemmaRow
  if (!best || best.gloss_source !== 'user') {
    const surfaceRow = db
      .prepare(personalGlossQuery(`lower(c.surface) IN (${placeholders})`))
      .get(...normalized) as GlossRow | undefined
    if (surfaceRow && (!best || isBetterGloss(surfaceRow, best))) best = surfaceRow
  }
  if (!best) return null
  return {
    text: best.gloss.trim(),
    source: best.gloss_source,
    bookTitle: best.book_title ?? null,
    context: (best.context ?? '').trim() || null,
    lemma: (best.lemma ?? best.surface ?? '').trim() || null,
    updatedAt: best.updated_at
  }
}

/**
 * 找这个词最合适的一条个人释义；没有返回 null。
 *
 * 口径：
 *   - 只认 word / phrase 卡（句子卡的 gloss 本来就是空串）；
 *   - **跨书**：同一本书里同词只有一张卡，但不同书各有一张很常见，不按书过滤；
 *   - 多条时按 gloss_source 优先级（user > ai > dict > 其它）挑，同级取最近更新的（SQL 里完成）；
 *   - gloss 为空串的卡不算（用户建卡时可能还没填）。
 */
export function findPersonalGloss(keys: string[]): PersonalGloss | null {
  const normalized = queryKeys(keys)
  if (!normalized.length) return null
  syncCache()
  const cacheKey = cacheKeyOf(normalized)
  const cached = cacheGet(glossCache, cacheKey)
  if (cached) return cached.gloss
  const gloss = queryPersonalGloss(normalized)
  cacheSet(glossCache, cacheKey, { gloss })
  return gloss
}

/**
 * 批量查一组词根在个人复习库里的状态（同源词提示用）。
 *
 * 一条 SQL 一次查完，避免每个候选各查一次；某词根有多张卡（跨书）时：
 *   - 任意一张存在 → known
 *   - 任意一张已毕业 → mastered（「我认识这个词」这件事，在别的书里毕业也算数）
 *
 * 与 findPersonalGloss 同一套性能口径：先 lemma 精确查（走索引），再对「还没毕业」的词根
 * 做一次 lower(surface) 兜底。R2 修复：不能只对「完全没命中」的词根兜底——lemma 卡没毕业、
 * surface-only 历史卡已毕业时也要合并（castles / sheltered 的 mastered 丢失就是这条）。
 * 结果同样进 256 项 LRU（版本号见 syncCache）。返回值是缓存里的 Map 本身，调用方只读，不要改。
 */
export function findWordKnowledge(keys: string[]): Map<string, WordKnowledge> {
  const normalized = queryKeys(keys)
  if (!normalized.length) return new Map<string, WordKnowledge>()
  syncCache()
  const cacheKey = cacheKeyOf(normalized)
  const cached = cacheGet(knowledgeCache, cacheKey)
  if (cached) return cached

  const result = new Map<string, WordKnowledge>()
  const db = getDb()
  const placeholders = normalized.map(() => '?').join(', ')
  const knowledgeQuery = (condition: string): string =>
    `SELECT c.lemma AS lemma, lower(c.surface) AS surface_key,
            max(coalesce(s.mastered, 0)) AS mastered
       FROM cards c
       LEFT JOIN cards_srs s ON s.card_id = c.id
      WHERE c.kind IN ('word', 'phrase')
        AND ${condition}
      GROUP BY c.lemma, lower(c.surface)`
  const collect = (rows: Array<{ lemma: string | null; surface_key: string; mastered: number }>): void => {
    for (const row of rows) {
      const mastered = Number(row.mastered) === 1
      for (const key of [row.lemma, row.surface_key]) {
        if (!key || !normalized.includes(key)) continue
        const previous = result.get(key)
        // 两路结果合并：任一张卡存在即 known，任一张毕业即 mastered（不要互相覆盖）
        result.set(key, { known: true, mastered: Boolean(previous?.mastered) || mastered })
      }
    }
  }

  collect(
    db.prepare(knowledgeQuery(`c.lemma IN (${placeholders})`)).all(...normalized) as unknown as Array<{
      lemma: string | null
      surface_key: string
      mastered: number
    }>
  )
  // 只要还没拿到 mastered，就还可能有 surface-only 的已毕业卡：缺键与未毕业键都再查一次
  const retry = normalized.filter((key) => result.get(key)?.mastered !== true)
  if (retry.length) {
    const retryPlaceholders = retry.map(() => '?').join(', ')
    collect(
      db
        .prepare(knowledgeQuery(`lower(c.surface) IN (${retryPlaceholders})`))
        .all(...retry) as unknown as Array<{
        lemma: string | null
        surface_key: string
        mastered: number
      }>
    )
  }

  cacheSet(knowledgeCache, cacheKey, result)
  return result
}
