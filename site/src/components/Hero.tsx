import { ArrowDown, BookOpen, Sparkles, Volume2 } from 'lucide-react'
import { BookObject } from './BookObject'
import { gsap, ScrollTrigger, reducedMotion } from '../lib/gsap'
import { useGsap } from '../lib/useGsap'
import { speakWord } from '../lib/speech'
import { scrollTo } from '../lib/scroll'
import './hero.css'

const TTS_BARS = [0.4, 0.75, 0.55, 0.95, 0.6, 0.85, 0.35, 0.7, 0.9, 0.5, 0.8, 0.45, 0.65, 0.9, 0.55, 0.75]

const DRIFT_WORDS = [
  { text: 'serendipity', x: '58%', y: '12%', size: '0.9rem', delay: 0 },
  { text: 'imagination', x: '82%', y: '8%', size: '1.05rem', delay: 2.4 },
  { text: 'ephemeral', x: '62%', y: '76%', size: '0.8rem', delay: 4.1 },
  { text: 'matrimony', x: '88%', y: '62%', size: '0.95rem', delay: 1.2 },
  { text: 'composure', x: '52%', y: '88%', size: '0.75rem', delay: 3.3 },
  { text: 'Longbourn', x: '72%', y: '42%', size: '0.85rem', delay: 5.2 },
  { text: 'admiration', x: '92%', y: '34%', size: '0.72rem', delay: 2.9 },
  { text: 'very rapid', x: '64%', y: '56%', size: '0.7rem', delay: 1.7 },
]

export function Hero() {
  const ref = useGsap<HTMLElement>((el) => {
    if (reducedMotion()) return

    const lines = el.querySelectorAll('.hero__line > span')
    const fadeNodes = el.querySelectorAll(
      '.hero__eyebrow, .hero__lede, .hero__cta, .hero__note, .hero__scroll',
    )
    const stats = el.querySelectorAll('.hero__stats li')
    const floats = el.querySelectorAll('.float-card')

    gsap.set(lines, { yPercent: 112 })
    gsap.set(fadeNodes, { autoAlpha: 0, y: 18 })
    gsap.set(stats, { autoAlpha: 0, y: 18 })
    gsap.set('.book3d', { autoAlpha: 0, y: 54, scale: 0.93 })
    gsap.set(floats, { autoAlpha: 0, y: 26, scale: 0.95 })

    const tl = gsap.timeline({ delay: 0.72 })
    tl.to(lines, { yPercent: 0, duration: 1.2, stagger: 0.09, ease: 'power4.out' })
      .to('.hero__eyebrow', { autoAlpha: 1, y: 0, duration: 0.8 }, 0.12)
      .to('.hero__lede', { autoAlpha: 1, y: 0, duration: 0.9 }, 0.32)
      .to('.hero__cta', { autoAlpha: 1, y: 0, duration: 0.9 }, 0.44)
      .to(stats, { autoAlpha: 1, y: 0, duration: 0.7, stagger: 0.07 }, 0.58)
      .to('.book3d', { autoAlpha: 1, y: 0, scale: 1, duration: 1.5, ease: 'power3.out' }, 0.24)
      .to(floats, { autoAlpha: 1, y: 0, scale: 1, duration: 0.9, stagger: 0.11 }, 0.72)
      .to('.hero__note', { autoAlpha: 1, y: 0, duration: 0.7 }, 0.9)
      .to('.hero__scroll', { autoAlpha: 1, y: 0, duration: 0.7 }, 1.05)

    gsap.from('.hero__path-line', { drawSVG: 0, duration: 2.6, ease: 'power2.inOut', delay: 0.4 })
    gsap.from('.hero__path-dot', {
      scale: 0,
      opacity: 0,
      duration: 0.6,
      stagger: 0.16,
      ease: 'back.out(2)',
      delay: 1.3,
    })

    gsap.to('.float-card--dict', { y: -10, duration: 4.4, repeat: -1, yoyo: true, ease: 'sine.inOut', delay: 1.8 })
    gsap.to('.float-card--ai', { y: -8, duration: 5.1, repeat: -1, yoyo: true, ease: 'sine.inOut', delay: 2.2 })
    gsap.to('.float-card--review', { y: 9, duration: 4.8, repeat: -1, yoyo: true, ease: 'sine.inOut', delay: 1.4 })
    gsap.to('.float-card--tts', { y: -7, duration: 4, repeat: -1, yoyo: true, ease: 'sine.inOut', delay: 2.8 })

    // 鼠标视差：只动 tilt 层，封面开合由 CSS 悬停负责
    const visual = el.querySelector<HTMLElement>('.hero__visual')
    const tilt = el.querySelector<HTMLElement>('.book3d__tilt')
    if (visual && tilt) {
      const xTo = gsap.quickTo(tilt, 'rotationY', { duration: 0.9, ease: 'power3.out' })
      const yTo = gsap.quickTo(tilt, 'rotationX', { duration: 0.9, ease: 'power3.out' })
      const onMove = (event: MouseEvent) => {
        const rect = visual.getBoundingClientRect()
        const dx = (event.clientX - rect.left) / rect.width - 0.5
        const dy = (event.clientY - rect.top) / rect.height - 0.5
        xTo(-16 + dx * 14)
        yTo(5 - dy * 11)
      }
      const onLeave = () => {
        xTo(-16)
        yTo(5)
      }
      visual.addEventListener('mousemove', onMove)
      visual.addEventListener('mouseleave', onLeave)

      gsap.to('.hero__copy', {
        y: -54,
        opacity: 0.28,
        ease: 'none',
        scrollTrigger: { trigger: el, start: 'top top', end: 'bottom top', scrub: true },
      })
      gsap.to('.hero__visual', {
        y: -44,
        scale: 0.95,
        ease: 'none',
        scrollTrigger: { trigger: el, start: 'top top', end: 'bottom top', scrub: true },
      })

      return () => {
        visual.removeEventListener('mousemove', onMove)
        visual.removeEventListener('mouseleave', onLeave)
        ScrollTrigger.getAll().forEach((trigger) => {
          if (trigger.trigger === el) trigger.kill()
        })
      }
    }
  })

  return (
    <section className="hero" id="top" ref={ref} aria-label="封面">
      <div className="hero__bg" aria-hidden>
        <div className="hero__glow" />
        <div className="hero__grid" />
        <svg className="hero__path" viewBox="0 0 900 720" preserveAspectRatio="none">
          <path
            className="hero__path-line"
            d="M860 40 C 720 170, 610 190, 550 300 S 430 520, 300 560 S 90 620, 40 700"
          />
          <circle className="hero__path-dot" cx="550" cy="300" r="4" />
          <circle className="hero__path-dot" cx="300" cy="560" r="3" />
          <circle className="hero__path-dot" cx="860" cy="40" r="3" />
        </svg>
        <div className="hero__words">
          {DRIFT_WORDS.map((word) => (
            <span
              key={word.text}
              style={{
                left: word.x,
                top: word.y,
                fontSize: word.size,
                animationDelay: `${word.delay}s`,
              }}
            >
              {word.text}
            </span>
          ))}
        </div>
      </div>

      <div className="page hero__inner">
        <div className="hero__copy">
          <p className="eyebrow hero__eyebrow">Windows 桌面阅读器 · MIT 开源 · 本地优先 · 无需登录</p>

          <h1 className="display hero__title">
            <span className="hero__line">
              <span>读英文书，</span>
            </span>
            <span className="hero__line">
              <span>查词、精读、</span>
            </span>
            <span className="hero__line">
              <span>朗读、复习，</span>
            </span>
            <span className="hero__line">
              <span>
                都在<em>一页</em>里。
              </span>
            </span>
          </h1>

          <p className="lede hero__lede">
            Glide 把本地词典、免 Key 翻译、AI 精读、逐词朗读和间隔复习，放进同一张书页——也支持把伴读窗拖出屏幕边缘磁吸贴边。书在本地，数据在本地。
          </p>

          <div className="hero__cta">
            <a
              className="btn"
              href="#download"
              onClick={(event) => {
                event.preventDefault()
                scrollTo('#download', -16)
              }}
            >
              下载 Windows 版
              <ArrowDown size={15} strokeWidth={1.9} />
            </a>
            <a
              className="btn btn--ghost"
              href="#reader"
              onClick={(event) => {
                event.preventDefault()
                scrollTo('#reader', -16)
              }}
            >
              <BookOpen size={15} strokeWidth={1.8} />
              先翻一页
            </a>
          </div>

          <ul className="hero__stats">
            <li>
              <b className="num">7</b>
              <span>种图书格式</span>
            </li>
            <li>
              <b className="num">91,429</b>
              <span>本地词条</span>
            </li>
            <li>
              <b className="num">44,226</b>
              <span>离线发音</span>
            </li>
            <li>
              <b className="num">0</b>
              <span>上传</span>
            </li>
          </ul>
        </div>

        <div className="hero__visual">
          <BookObject />

          <div className="float-card float-card--dict">
            <div className="float-card__head">
              <span className="status-dot" />
              查词 · 本地
              <span className="float-card__tag">OEWN</span>
            </div>
            <div className="fc-dict__word">
              matrimony
              <button
                type="button"
                className="fc-audio"
                aria-label="试听 matrimony"
                onClick={() => speakWord('matrimony')}
              >
                <Volume2 size={14} strokeWidth={1.8} />
              </button>
            </div>
            <div className="fc-dict__phon">
              /ˈmætrɪˌmoʊni/
              <span className="fc-pos">名</span>
              婚姻；结合
            </div>
            <div className="fc-dict__meta">
              本书出现 <b>6</b> 次
              <i />
              词频 #17288
            </div>
          </div>

          <div className="float-card float-card--ai">
            <div className="float-card__head">
              <Sparkles size={13} strokeWidth={1.8} />
              AI 精读
              <span className="float-card__tag">流式</span>
            </div>
            <p className="fc-ai__quote">“…from love to matrimony, in a moment.”</p>
            <div className="fc-ai__stream">
              <i style={{ width: '86%' }} />
            </div>
            <div className="fc-ai__steps">
              <span>翻译</span>
              <span>结构</span>
              <span>逐词</span>
            </div>
          </div>

          <div className="float-card float-card--review">
            <div className="fc-review__meta">
              <span>单词</span>
              <span className="fc-review__quiet">新卡</span>
              <span className="fc-review__score">今日 0 / 5</span>
            </div>
            <p className="fc-review__context">
              The young ladies were usually <b>tempted</b> thither…
            </p>
            <div className="fc-review__actions">
              <span>不认识</span>
              <span className="is-know">认识</span>
            </div>
          </div>

          <div className="float-card float-card--tts">
            <span className="fc-tts__playing">
              <i />
              <i />
              <i />
            </span>
            <div className="fc-wave" aria-hidden>
              {TTS_BARS.map((height, index) => (
                <i key={index} style={{ height: `${height * 100}%`, animationDelay: `${index * 0.06}s` }} />
              ))}
            </div>
            <span className="fc-tts__label">
              朗读中 · <b>6</b> / 19 词
            </span>
          </div>

          <p className="hero__note">
            <span className="status-dot" />
            书、笔记、复习进度，都留在你的电脑里
          </p>
        </div>
      </div>

      <button
        type="button"
        className="hero__scroll"
        onClick={() => scrollTo('#library', -16)}
        aria-label="向下滚动到书库"
      >
        <span>向下滚动 · 翻开</span>
        <i />
      </button>
    </section>
  )
}
