/**
 * 评分映射（docs/15 §6）——纯函数，主进程与渲染层共用，**不要写进组件**。
 *
 * 三键自评不准，所以用两个客观信号修正：
 *   - 揭示深度 reveal_stage：只看第 1 行就答对 / 看了翻译才想起来，是两种掌握程度；
 *   - 反应时间 elapsed_ms：秒答多半是手滑或猜，拖太久多半是刚想起来。
 *
 * 六条映射（表见 docs/15 §6）：
 *   不认识  ×        ×        → Again (1)
 *   模糊    ×        ×        → Hard (2)
 *   认识    2 看了翻译 ×      → Hard (2)
 *   认识    1        >8000ms  → Hard (2)
 *   认识    1        3000–8000→ Good (3)
 *   认识    1        <3000ms  → Easy (4)
 */

/** FSRS 四档：1 Again / 2 Hard / 3 Good / 4 Easy */
export type Grade = 1 | 2 | 3 | 4

/** 用户按的键：1 不认识 / 2 模糊 / 3 认识 */
export type RawGrade = 1 | 2 | 3

/** 揭示深度：1 = 只看第 1 行就作答；2 = 看了翻译才作答 */
export type RevealStage = 1 | 2

/** 反应时间上限：超过这个数按「想了很久」处理（docs/15 §6） */
export const SLOW_MS = 8000
/** 反应时间下限：低于这个数按「秒答」处理 */
export const FAST_MS = 3000
/** 防手滑：这段时间内评分键不生效，必须先看一眼 */
export const GRADE_LOCK_MS = 1500

/**
 * 三键 + 揭示深度 + 反应时间 → FSRS 四档。
 * 定值与 docs/15 §6 的伪代码一致；新增规则请先改文档。
 */
export function resolveGrade(raw: RawGrade, revealStage: RevealStage, elapsedMs: number): Grade {
  if (raw === 1) return 1 // 不认识 → Again
  if (raw === 2) return 2 // 模糊 → Hard
  if (revealStage === 2) return 2 // 看了翻译才认识 → Hard
  if (elapsedMs > SLOW_MS) return 2 // 想了很久才认出来 → Hard
  if (elapsedMs < FAST_MS) return 4 // 秒答 → Easy
  return 3
}

/**
 * 揭示深度的客观判定：这次作答有没有看过第 3 行（整句翻译）。
 * 组件只记录「当前揭示到第几段」，映射在这里收口。
 */
export function revealStageOf(revealSegment: 0 | 1 | 2): RevealStage {
  // 0 = 只看过正面（还没揭示），1 = 只看过句中意思，2 = 看过翻译
  return revealSegment >= 2 ? 2 : 1
}

/** 评分键此刻是不是还锁着（防手滑） */
export function isGradeLocked(elapsedMs: number): boolean {
  return elapsedMs < GRADE_LOCK_MS
}

/**
 * 每日分数线（类似国内背词软件的「今日通关分」）：
 *   - 每次「不认识 / Again」清零（必须连续多次认识才算今天真正记住）；
 *   - Hard +1、Good +2、Easy +3，累计达到 DAILY_PASS_SCORE（5 分）当天才彻底过线，
 *     不再出现在今天的复习队列里；未过线前（包含 Again / Hard / Good 以及首轮 Easy）
 *     当天后续继续反复巩固。
 */
export const DAILY_PASS_SCORE = 5

export function localDateKey(now: number): string {
  const d = new Date(now)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

export function effectiveDailyScore(
  score: number | undefined,
  dailyDate: string | null | undefined,
  now: number
): number {
  if (!dailyDate || dailyDate !== localDateKey(now)) return 0
  if (!Number.isFinite(score)) return 0
  return Math.max(0, Math.floor(score as number))
}

export function dailyScoreDelta(grade: Grade): number {
  if (grade === 1) return 0
  if (grade === 2) return 1
  if (grade === 3) return 2
  return 3
}

export function nextDailyScore(currentScore: number, grade: Grade): number {
  if (grade === 1) return 0
  const base = Number.isFinite(currentScore) ? Math.max(0, Math.floor(currentScore)) : 0
  return Math.min(DAILY_PASS_SCORE, base + dailyScoreDelta(grade))
}

/** 句子卡（精读队列）的两键：1 没懂 / 2 懂了 */
export type SentenceGrade = 1 | 2

/**
 * 精读队列阶梯（docs/15 §7）：D+1 → D+7 → D+30，走完三步毕业。
 * 「没懂」退回第 0 步明天再来——句子卡绝不进 FSRS 主队列。
 */
export const SENTENCE_STEPS_DAYS = [1, 7, 30] as const

export interface SentenceStepResult {
  /** 阶梯里的下标（0..3）；3 = 走完全部梯级 */
  step: number
  /** 下一次到期还有几天 */
  days: number
  /** 是否毕业（退出每日队列） */
  mastered: boolean
}

export function resolveSentenceStep(
  step: number,
  grade: SentenceGrade
): SentenceStepResult {
  const current = Math.max(0, Math.min(step, SENTENCE_STEPS_DAYS.length))
  if (grade === 1) return { step: 0, days: SENTENCE_STEPS_DAYS[0], mastered: false }
  const next = current + 1
  if (next >= SENTENCE_STEPS_DAYS.length) {
    return { step: SENTENCE_STEPS_DAYS.length, days: 0, mastered: true }
  }
  return { step: next, days: SENTENCE_STEPS_DAYS[next], mastered: false }
}
