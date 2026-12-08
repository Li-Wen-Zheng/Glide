import type { CSSProperties } from 'react'
import { ArrowUp, ArrowUpRight, BookOpen, Check, HardDrive, LockKeyhole, Sparkles } from 'lucide-react'
import { BookObject } from '../components/BookObject'
import { SECTIONS } from '../data/sections'
import { scrollTo } from '../lib/scroll'
import './download.css'

export function DownloadSection() {
  return (
    <section className="download" id="download">
      <div className="download__bg" aria-hidden>
        <span className="download__glow" />
        <svg className="download__path" viewBox="0 0 900 700" preserveAspectRatio="none">
          <path d="M80 620 C 260 540, 330 430, 470 360 S 720 240, 840 80" />
        </svg>
      </div>

      <div className="page download__inner">
        <div className="download__copy">
          <p className="eyebrow" data-reveal>
            封底 · 现在开始
          </p>
          <h2 className="display download__title" data-reveal style={{ '--d': 1 } as CSSProperties}>
            现在，
            <br />
            就从一本书开始。
          </h2>
          <p className="lede download__lede" data-reveal style={{ '--d': 2 } as CSSProperties}>
            找一本你想读的英文书，拖进窗口。查词、精读、朗读、复习，剩下的交给 Glide。
          </p>

          <div className="download__cta" data-reveal style={{ '--d': 3 } as CSSProperties}>
            <a
              className="download__soon"
              href="https://github.com/Li-Wen-Zheng/Glide"
              target="_blank"
              rel="noreferrer"
            >
              <span className="download__soon-tag">MIT 开源</span>
              前往 GitHub 获取源码与发行版
              <ArrowUpRight size={15} strokeWidth={2} />
            </a>
            <button type="button" className="btn btn--ghost" onClick={() => scrollTo(0)}>
              <ArrowUp size={15} strokeWidth={1.9} />
              回到开头，再翻一遍
            </button>
          </div>

          <p className="download__note" data-reveal style={{ '--d': 4 } as CSSProperties}>
            v0.5.2 · MIT 开源 · Windows 10 / 11 · 无需登录 · 本地优先
          </p>

          <ul className="download__meta" data-reveal style={{ '--d': 5 } as CSSProperties}>
            <li>
              <HardDrive size={13} strokeWidth={1.7} />
              书与数据在本机
            </li>
            <li>
              <LockKeyhole size={13} strokeWidth={1.7} />
              Key 加密存储
            </li>
            <li>
              <Sparkles size={13} strokeWidth={1.7} />
              免 Key 翻译 / 自带 AI 接口
            </li>
          </ul>
        </div>

        <div className="download__visual" data-reveal="scale" style={{ '--d': 2 } as CSSProperties}>
          <BookObject className="download__book" />
          <span className="download__stamp" aria-hidden>
            <span>LOCAL</span>
            <i />
            <span>FIRST</span>
          </span>
          <div className="download__mini">
            <BookOpen size={13} strokeWidth={1.7} />
            <span>18 本公版书已经放在书架上</span>
          </div>
        </div>
      </div>

      <footer className="footer">
        <div className="page footer__inner">
          <div className="footer__brand">
            <p className="footer__logo">
              通阅溯源 <span>Glide</span>
            </p>
            <p className="footer__tagline">读英文书，查词、精读、朗读、复习，都在一页里。</p>
            <p className="footer__made">
              <Check size={11} strokeWidth={2.2} />
              本站截图与文案来自真实运行的应用
            </p>
          </div>

          <nav className="footer__nav" aria-label="页脚章节">
            {SECTIONS.map((section) => (
              <a
                key={section.id}
                href={`#${section.id}`}
                onClick={(event) => {
                  event.preventDefault()
                  scrollTo(`#${section.id}`, -16)
                }}
              >
                {section.label}
              </a>
            ))}
          </nav>

          <div className="footer__legal">
            <p>
              MIT License ·{' '}
              <a href="https://github.com/Li-Wen-Zheng/Glide" target="_blank" rel="noreferrer">
                GitHub 开源仓库
              </a>
            </p>
            <p>词库 Open English WordNet 2025（CC BY 4.0）</p>
            <p>字体 SIL OFL · GSAP · Lenis · Lucide</p>
            <span className="footer__year num">© 2026 Glide</span>
          </div>
        </div>
      </footer>
    </section>
  )
}
