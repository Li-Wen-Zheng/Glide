import { useEffect } from 'react'
import { DEFAULT_BUDGET_MINUTES, SENTENCE_DAILY_CAP } from '@core/srs/queue'
import { DAILY_PASS_SCORE, FAST_MS, GRADE_LOCK_MS, SENTENCE_STEPS_DAYS, SLOW_MS } from '@core/srs/grade'
import { Icon } from '../Icon'
import { useModalClose } from '../../lib/use-modal-close'

interface ReviewGuideModalProps {
  onClose: () => void
}

/**
 * 复习原理与算法说明弹窗：
 * 说明「为什么有复习」「复习算法是什么」「作用是什么」，内容严格对应 core/srs/* 实现。
 */
export default function ReviewGuideModal({ onClose }: ReviewGuideModalProps): React.JSX.Element {
  const { closing, beginClose } = useModalClose(onClose)

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      beginClose()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [beginClose])

  const lockSec = (GRADE_LOCK_MS / 1000).toFixed(1)
  const fastSec = Math.round(FAST_MS / 1000)
  const slowSec = Math.round(SLOW_MS / 1000)
  const sentenceLadder = SENTENCE_STEPS_DAYS.map((d) => `D+${d}`).join(' → ')

  return (
    <div
      className={`modal-backdrop${closing ? ' is-closing' : ''}`}
      role="dialog"
      aria-modal="true"
      aria-labelledby="review-guide-title"
      onClick={(event) => {
        if (event.target === event.currentTarget) beginClose()
      }}
    >
      <div className="modal review-guide-modal">
        <header className="modal__header">
          <h2 id="review-guide-title">
            <Icon name="info" size={16} />
            <span>复习说明：原理、算法与作用</span>
          </h2>
          <button type="button" className="btn btn--ghost btn--small" onClick={beginClose}>
            <Icon name="close" size={14} />
            关闭
          </button>
        </header>

        <div className="modal__body review-guide">
          <p className="review-guide__lead">
            建卡是你阅读时的主动选择，复习则是阅读的回声——把在书里遇见的词与长难句，放回真实语境中用最小的时间成本巩固下来。
          </p>

          <section className="settings-section review-guide__section">
            <h3 className="settings-section__title">一、为什么要有复习</h3>
            <ul className="review-guide__list">
              <li>
                <strong>对抗遗忘曲线与「收藏夹效应」：</strong>
                阅读中查过的词如果只收藏不回顾，几天后就会彻底陌生；积攒成百上千张却从不翻看，最终只是心理安慰。
              </li>
              <li>
                <strong>不脱离阅读语境：</strong>
                传统背单词靠孤立词表死记硬背，读到原文依然反应不过来。这里每张卡都保留你正在读的那句话、整句翻译与章节出处，练的是「下次读到它就能立刻看懂」。
              </li>
              <li>
                <strong>控制负荷、永不加班：</strong>
                复习不能反客为主挤占阅读时间。系统把每天的复习量锁在固定时间预算内，做完即止。
              </li>
            </ul>
          </section>

          <section className="settings-section review-guide__section">
            <h3 className="settings-section__title">二、复习的算法是什么</h3>

            <div className="review-guide__block">
              <div className="review-guide__subhead">1. 单词/词组队列：FSRS 算法 + 每日分数线</div>
              <p className="review-guide__text">
                使用现代间隔重复算法 <strong>FSRS</strong>（Free Spaced Repetition Scheduler），为每张卡独立追踪
                <strong>记忆稳定度（Stability）</strong> 与 <strong>难度（Difficulty）</strong>。新加入的单词/词组卡会立刻出现在复习队列中；同时引入类似国内背词软件的<strong>每日分数线（满分 {DAILY_PASS_SCORE} 分）</strong>机制：每次「不认识」分数清零，<code>Hard +1</code>、<code>Good +2</code>、<code>Easy +3</code>，只有连续认识累计达到 {DAILY_PASS_SCORE} 分过线后今天才彻底不用复习，未过线前当天后续会继续重复巩固。
              </p>
            </div>

            <div className="review-guide__block">
              <div className="review-guide__subhead">2. 先判断、再核对 + 客观信号修正</div>
              <p className="review-guide__text">
                看到原句中的高亮词时先在心里回忆并直接选「<strong>认识</strong>」或「<strong>不认识</strong>」，再展开句中释义与整句翻译核对。核对后点「<strong>下一个词</strong>」推进，发现记偏了可随时点「<strong>选错了</strong>」立即改判；系统同时结合<strong>判断耗时</strong>决定本次评分与加分：
              </p>
              <div className="review-guide__table-wrap">
                <table className="review-guide__table">
                  <thead>
                    <tr>
                      <th>你的选择与核对</th>
                      <th>判断耗时</th>
                      <th>实际调度档位与今日分数</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td>选「不认识」→ 下一个词</td>
                      <td>任意</td>
                      <td><strong>Again</strong>（分数清零，当天继续）</td>
                    </tr>
                    <tr>
                      <td>选「认识」→ 核对后点「选错了」</td>
                      <td>任意</td>
                      <td><strong>Again</strong>（分数清零，当天继续）</td>
                    </tr>
                    <tr>
                      <td>选「不认识」→ 核对后点「选错了」（其实认识）</td>
                      <td>任意</td>
                      <td><strong>Hard</strong>（+1 分，未过线当天继续）</td>
                    </tr>
                    <tr>
                      <td>选「认识」→ 核对后点「下一个词」</td>
                      <td>&gt; {slowSec} 秒</td>
                      <td><strong>Hard</strong>（+1 分，未过线当天继续）</td>
                    </tr>
                    <tr>
                      <td>选「认识」→ 核对后点「下一个词」</td>
                      <td>{fastSec}–{slowSec} 秒</td>
                      <td><strong>Good</strong>（+2 分，未过线当天继续）</td>
                    </tr>
                    <tr>
                      <td>选「认识」→ 核对后点「下一个词」</td>
                      <td>&lt; {fastSec} 秒</td>
                      <td><strong>Easy</strong>（+3 分，累计过 {DAILY_PASS_SCORE} 分才结束当天复习）</td>
                    </tr>
                  </tbody>
                </table>
              </div>
              <p className="review-guide__hint">
                误按下一个后仍可按 <kbd>←</kbd> 撤销：系统按评分前保存的整行快照精准回滚（防手滑锁阈值 {lockSec} 秒仅作核心算法校验，核对按钮在揭示后即刻可用）。
              </p>
            </div>

            <div className="review-guide__block">
              <div className="review-guide__subhead">3. 句子队列：独立阶梯，不进 FSRS</div>
              <p className="review-guide__text">
                整句理解的认知负荷远高于单词，若混入 FSRS 单词/词组队列会导致复习量雪崩。因此句子卡单独走{' '}
                <strong>{sentenceLadder}</strong> 三步阶梯，每天最多 <strong>{SENTENCE_DAILY_CAP} 句</strong>、不占主队列预算：点「懂了」进下一阶梯，走完 3 步毕业；点「没懂」退回明天重来。
              </p>
            </div>

            <div className="review-guide__block">
              <div className="review-guide__subhead">4. 每日队列组装与毕业规则</div>
              <ul className="review-guide__list review-guide__list--compact">
                <li>
                  <strong>每日预算：</strong>默认 <strong>{DEFAULT_BUDGET_MINUTES} 分钟</strong>（按每张约 10 秒折算，约 90 张）；超出的到期卡片自动顺延到明天。
                </li>
                <li>
                  <strong>出场顺序：</strong>支持按加入时间（最新加入优先）、最早加入、随机、字母表或记忆到期排序；当天未过线的词会重新插入后续队列继续巩固。
                </li>
                <li>
                  <strong>自动与手动毕业：</strong>单词/词组连续 3 个复习日评为 <code>Good</code> 及以上且稳定度 <code>&gt; 60</code> 自动毕业；也可随时点「已掌握」立即退出每日队列（可在「全部卡片」中恢复）。
                </li>
              </ul>
            </div>
          </section>

          <section className="settings-section review-guide__section">
            <h3 className="settings-section__title">三、复习的作用是什么</h3>
            <ul className="review-guide__list">
              <li>
                <strong>在临界点精准唤醒记忆：</strong>
                只在你快要忘记时安排回访，避免对熟词做无意义重复，把时间集中在薄弱词上。
              </li>
              <li>
                <strong>多语境轮换，防止死记单个例句：</strong>
                同一本书里多次遇到同一个词并更新语境时，复习会随机抽取不同原句展示，训练跨语境迁移能力。
              </li>
              <li>
                <strong>阅读「再遇见加成」：</strong>
                平时继续读书时，只要翻到包含未毕业词卡的页面（哪怕不划词），该卡的记忆稳定度就会自动{' '}
                <strong>× 1.1</strong>（每卡每天最多一次），让大量真实阅读自然替代机械刷卡。
              </li>
              <li>
                <strong>漏卡提醒与全库可控：</strong>
                建卡超过 30 天仍未复习过的词会在顶部提醒；在「全部卡片」里可以按书或日期浏览、筛选缺释义卡片，随时修改、重置进度或清理导入的历史废卡。
              </li>
            </ul>
          </section>
        </div>

        <div className="modal__actions review-guide__footer">
          <button type="button" className="btn btn--primary" onClick={onClose}>
            知道了
          </button>
        </div>
      </div>
    </div>
  )
}
