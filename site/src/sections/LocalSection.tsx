import { useMemo, useRef, useState, type CSSProperties } from 'react'
import {
  BookOpen,
  Check,
  CloudOff,
  Copy,
  Database,
  FolderTree,
  HardDrive,
  KeyRound,
  ShieldCheck,
  UserX,
} from 'lucide-react'
import { SectionHead } from '../components/SectionHead'
import { useCountUp } from '../lib/useCountUp'
import './local.css'

const STATS = [
  { value: 91429, decimals: 0, suffix: '', label: '本地词条', note: '断网可查' },
  { value: 99.93, decimals: 2, suffix: '%', label: '中文释义覆盖', note: '91,429 / 91,490' },
  { value: 44226, decimals: 0, suffix: '', label: '离线发音', note: 'Opus · 秒开' },
  { value: 18, decimals: 0, suffix: '', label: '预置公版书', note: '首次启动就有书读' },
  { value: 7, decimals: 0, suffix: '', label: '支持格式', note: 'EPUB / PDF / MOBI…' },
  { value: 0, decimals: 0, suffix: '', label: '账号与上传', note: '书和笔记不出本机' },
]

const WEEKDAYS = ['一', '', '三', '', '五', '', '日']

function seededCells() {
  let seed = 20261207
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296
    return seed / 4294967296
  }
  const end = new Date(2026, 11, 6)
  const cells: Array<{ date: string; minutes: number; level: number }> = []
  for (let index = 363; index >= 0; index -= 1) {
    const day = new Date(end)
    day.setDate(end.getDate() - index)
    const roll = rand()
    const wave = Math.max(0, Math.sin((index / 363) * Math.PI * 1.6))
    const minutes =
      roll < 0.32 ? 0 : roll < 0.55 ? Math.round(6 + wave * 18) : Math.round(18 + roll * wave * 58)
    const level = minutes === 0 ? 0 : minutes < 18 ? 1 : minutes < 36 ? 2 : minutes < 58 ? 3 : 4
    cells.push({
      date: `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`,
      minutes,
      level,
    })
  }
  return cells
}

function Stat({
  value,
  decimals,
  suffix,
  label,
  note,
}: {
  value: number
  decimals: number
  suffix: string
  label: string
  note: string
}) {
  const { ref, text } = useCountUp({ value, decimals, suffix })
  return (
    <div className="local__stat">
      <b className="num" ref={ref}>
        {text}
      </b>
      <span>{label}</span>
      <small>{note}</small>
    </div>
  )
}

export function LocalSection() {
  const cells = useMemo(seededCells, [])
  const [copied, setCopied] = useState(false)
  const copyTimer = useRef<number | null>(null)

  const copyPath = async () => {
    try {
      await navigator.clipboard.writeText('%APPDATA%\\Glide')
      setCopied(true)
      if (copyTimer.current) window.clearTimeout(copyTimer.current)
      copyTimer.current = window.setTimeout(() => setCopied(false), 1800)
    } catch {
      setCopied(false)
    }
  }

  return (
    <section className="section local" id="local" data-theme="dark">
      <div className="local__bg" aria-hidden>
        <span className="local__moon" />
        <svg className="local__mountains" viewBox="0 0 1440 300" preserveAspectRatio="none">
          <path
            d="M0 244 L150 150 L280 214 L430 112 L600 236 L760 158 L930 228 L1090 138 L1250 214 L1440 160 L1440 300 L0 300 Z"
            fill="rgba(255,255,255,0.035)"
          />
          <path
            d="M0 276 L180 198 L340 258 L520 176 L700 268 L880 204 L1060 262 L1230 190 L1440 250 L1440 300 L0 300 Z"
            fill="rgba(255,255,255,0.055)"
          />
          <path
            className="local__gold-path"
            d="M720 60 C 640 140, 760 180, 690 240 S 620 280, 660 300"
          />
        </svg>
      </div>

      <div className="page local__inner">
        <SectionHead
          no="07"
          label="本地优先 · Local first"
          title={
            <>
              不登录，不上传，
              <br />
              不订阅。
            </>
          }
          lede="书、笔记、卡片、朗读缓存都存在你自己的硬盘上。要用 AI，就填你自己的接口地址和 Key。没有服务器的日子，也能读得很好。"
          aside={
            <div className="local__pledge">
              <ShieldCheck size={14} strokeWidth={1.7} />
              数据只在本机 · 目录可整体搬走
            </div>
          }
        />

        <div className="local__stats">
          {STATS.map((stat) => (
            <Stat key={stat.label} {...stat} />
          ))}
        </div>

        <div className="local__middle">
          <div className="local__heat" data-reveal="scale">
            <header className="local__card-head">
              <div>
                <p className="eyebrow">阅读记录</p>
                <h3>2026 年的每一页</h3>
              </div>
              <span className="local__heat-summary">
                累计 <b className="num">117</b> 小时 <b className="num">44</b> 分钟 · 155 天
              </span>
            </header>

            <div className="local__heatmap">
              <div className="local__weekdays" aria-hidden>
                {WEEKDAYS.map((day, index) => (
                  <span key={index}>{day}</span>
                ))}
              </div>
              <div className="local__cells" role="img" aria-label="2026 年阅读热力图，颜色越深阅读时间越长">
                {cells.map((cell, index) => (
                  <span
                    key={cell.date}
                    className={`local__cell local__cell--${cell.level}`}
                    style={{ '--i': index } as CSSProperties}
                    title={`${cell.date} · ${cell.minutes === 0 ? '没有阅读' : `${cell.minutes} 分钟`}`}
                  />
                ))}
              </div>
            </div>

            <footer className="local__heat-foot">
              <span>跨零点阅读算在开始那天</span>
              <span className="local__legend">
                少
                <i className="local__cell--0" />
                <i className="local__cell--1" />
                <i className="local__cell--2" />
                <i className="local__cell--3" />
                <i className="local__cell--4" />
                多
              </span>
            </footer>
          </div>

          <div className="local__folder" data-reveal="right">
            <header className="local__card-head">
              <div>
                <p className="eyebrow">数据目录</p>
                <h3>所有东西，一个文件夹</h3>
              </div>
              <button type="button" className="local__copy" onClick={copyPath}>
                {copied ? <Check size={12} strokeWidth={2.2} /> : <Copy size={12} strokeWidth={1.8} />}
                {copied ? '已复制' : '复制路径'}
              </button>
            </header>

            <div className="local__path num">%APPDATA%\Glide</div>

            <ul className="local__tree">
              <li>
                <FolderTree size={13} strokeWidth={1.7} />
                <b>Glide/</b>
                <span>可整体搬走</span>
                <ul>
                  <li>
                    <BookOpen size={12} strokeWidth={1.7} />
                    <b>books/</b>
                    <span>书文件</span>
                  </li>
                  <li>
                    <HardDrive size={12} strokeWidth={1.7} />
                    <b>covers/</b>
                    <span>封面与缩略图</span>
                  </li>
                  <li>
                    <Database size={12} strokeWidth={1.7} />
                    <b>glide.db</b>
                    <span>进度 · 卡片 · 笔记</span>
                  </li>
                  <li>
                    <ShieldCheck size={12} strokeWidth={1.7} />
                    <b>backups/</b>
                    <span>一键备份</span>
                  </li>
                </ul>
              </li>
            </ul>

            <p className="local__folder-note">
              备份是完整的 SQLite 快照（<span className="num">VACUUM INTO</span>），恢复前先校验 zip。
              API Key 单独用系统安全存储加密，不进数据库、不进备份。
            </p>
          </div>
        </div>

        <div className="local__cards">
          <article data-reveal>
            <span className="local__icon">
              <UserX size={16} strokeWidth={1.6} />
            </span>
            <h3>没有账号</h3>
            <p>打开就能读，不注册、不登录、不收邮箱。换一台电脑，拷目录就行。</p>
          </article>
          <article data-reveal style={{ '--d': 1 } as CSSProperties}>
            <span className="local__icon">
              <CloudOff size={16} strokeWidth={1.6} />
            </span>
            <h3>没有云端</h3>
            <p>书、笔记、复习卡、朗读缓存都在硬盘。断网也能查词、发音、复习。</p>
          </article>
          <article data-reveal style={{ '--d': 2 } as CSSProperties}>
            <span className="local__icon">
              <KeyRound size={16} strokeWidth={1.6} />
            </span>
            <h3>没有订阅</h3>
            <p>词典、发音、朗读随包自带；AI 走你自己的 Key，用多少花多少。</p>
          </article>
        </div>

        <div className="local__footnote" data-reveal>
          <ShieldCheck size={14} strokeWidth={1.7} />
          <p>
            离线词库 Open English WordNet 2025（CC BY 4.0）· 发音包由本地 TTS 预生成 ·
            阅读热力图记录跨零点归属开始那天 · 没有遥测，没有后台请求。
          </p>
        </div>
      </div>
    </section>
  )
}
