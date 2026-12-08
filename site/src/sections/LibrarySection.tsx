import { useState } from 'react'
import {
  BarChart3,
  Check,
  Clock3,
  FileText,
  FolderTree,
  Layers,
  Library,
  MousePointerClick,
  Settings2,
  Upload,
} from 'lucide-react'
import { SectionHead } from '../components/SectionHead'
import { shot, type ShotName } from '../data/shots'
import './library.css'

type TabId = 'shelf' | 'detail' | 'menu' | 'settings'
type ShelfTheme = 'light' | 'sepia' | 'dark'

const TABS: Array<{
  id: TabId
  label: string
  icon: typeof Library
  title: string
  desc: string
  points: string[]
}> = [
  {
    id: 'shelf',
    label: '书架',
    icon: Library,
    title: '一面能看见进度的书架',
    desc: '封面、书名、作者、进度条都排在书脊上。最近读的自动排到最前，读到一半的书一眼就能找到。',
    points: [
      'EPUB / PDF / MOBI / AZW3 / FB2 / CBZ / TXT 七种格式直接拖入',
      '封面与元数据自动提取，重复导入按文件哈希去重',
      '分组、拖拽排序、状态筛选、最近阅读排序',
      '底部一行小字：本地存储，书籍不上传',
    ],
  },
  {
    id: 'detail',
    label: '书籍详情',
    icon: BarChart3,
    title: '一本书读了多久，哪一天读过',
    desc: '累计时长、阅读天数、打开次数、年历热力图和按天明细都在这一张卡里。跨零点的阅读算在开始那天。',
    points: [
      '累计阅读时长与阅读天数',
      '一年 365 格的阅读热力图',
      '按天排序的时长明细，精确到分钟',
      '笔记、高亮、时长可分别勾选导出 Markdown',
    ],
  },
  {
    id: 'menu',
    label: '右键菜单',
    icon: MousePointerClick,
    title: '右键一本书，该有的都在',
    desc: '打开阅读、查看详情、单独导出、批量导出、从书库删除。删除前有一次确认，不会误伤。',
    points: [
      '打开阅读 / 书籍详情与时长',
      '导出这一本书的 Markdown',
      '批量导出多本到同一个文件夹',
      '从书库删除，书籍文件与封面一起清理',
    ],
  },
  {
    id: 'settings',
    label: '设置',
    icon: Settings2,
    title: '所有开关，都收在一个窗口里',
    desc: '主题、开合动画、离线词库、朗读音色、备份恢复、快捷键。改完立刻生效，不用重启。',
    points: [
      '白纸 / 米黄 / 夜间三档全局主题',
      '纸页 / 墨染 / 穿页三种开书动画',
      '离线词库与词包版本、体积、发音模式',
      '数据库备份与恢复，整目录可搬走',
    ],
  },
]

const SHELF_SHOTS: Array<{ theme: ShelfTheme; name: ShotName; alt: string }> = [
  { theme: 'light', name: '01-library-light', alt: 'Glide 书库，白纸主题' },
  { theme: 'sepia', name: '05-library-sepia', alt: 'Glide 书库，米黄主题' },
  { theme: 'dark', name: '05-library-dark', alt: 'Glide 书库，夜间主题' },
]

const THEME_DOT: Record<ShelfTheme, string> = {
  light: '#fbf7ef',
  sepia: '#f3e7d1',
  dark: '#1b1e24',
}

export function LibrarySection() {
  const [tab, setTab] = useState<TabId>('shelf')
  const [theme, setTheme] = useState<ShelfTheme>('light')
  const active = TABS.find((item) => item.id === tab) ?? TABS[0]
  const activeShot: ShotName =
    tab === 'shelf' ? SHELF_SHOTS.find((item) => item.theme === theme)!.name : active.id === 'detail' ? '03-book-detail-heatmap' : active.id === 'menu' ? '04-book-context-menu' : '02-settings-ui'

  return (
    <section className="section library" id="library">
      <div className="page">
        <SectionHead
          no="01"
          label="书库 · Library"
          title={
            <>
              先把书放进来，
              <br />
              剩下的事慢慢来。
            </>
          }
          lede="拖进窗口就行。封面、书名、作者自动认出来，读到哪一页也替你记着。你的书架不需要登录。"
          aside={
            <div className="library__quick">
              <span>
                <b className="num">18</b> 本公版书预置
              </span>
              <i />
              <span>
                <b className="num">7</b> 种格式
              </span>
              <i />
              <span>本地存储</span>
            </div>
          }
        />

        <div className="library__grid">
          <div className="library__copy">
            <div className="lib-tabs" role="tablist" aria-label="书库细节">
              {TABS.map((item) => {
                const Icon = item.icon
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="tab"
                    aria-selected={tab === item.id}
                    className={tab === item.id ? 'is-active' : ''}
                    onClick={() => setTab(item.id)}
                  >
                    <Icon size={13} strokeWidth={1.7} />
                    {item.label}
                  </button>
                )
              })}
            </div>

            <div className="lib-panel" key={active.id}>
              <h3 className="lib-panel__title">{active.title}</h3>
              <p className="lib-panel__desc">{active.desc}</p>

              <ul className="lib-panel__points">
                {active.points.map((point) => (
                  <li key={point}>
                    <span className="lib-check">
                      <Check size={10} strokeWidth={2.4} />
                    </span>
                    {point}
                  </li>
                ))}
              </ul>

              {tab === 'shelf' && (
                <div className="lib-theme">
                  <span className="lib-theme__label">纸色</span>
                  <div className="lib-theme__options">
                    {SHELF_SHOTS.map((item) => (
                      <button
                        key={item.theme}
                        type="button"
                        className={theme === item.theme ? 'is-active' : ''}
                        onClick={() => setTheme(item.theme)}
                        aria-pressed={theme === item.theme}
                      >
                        <i style={{ background: THEME_DOT[item.theme] }} />
                        {item.theme === 'light' ? '白纸' : item.theme === 'sepia' ? '米黄' : '夜间'}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="lib-chips">
                <span className="chip">
                  <Upload size={11} strokeWidth={1.8} />
                  拖拽导入
                </span>
                <span className="chip">
                  <FolderTree size={11} strokeWidth={1.8} />
                  分组与排序
                </span>
                <span className="chip">
                  <Layers size={11} strokeWidth={1.8} />
                  封面缩略图缓存
                </span>
              </div>
            </div>
          </div>

          <figure className="library__stage">
            <div className="library__frame shot__frame">
              <div className="library__screen">
                {tab === 'shelf' ? (
                  SHELF_SHOTS.map((item) => {
                    const meta = shot(item.name)
                    return (
                      <img
                        key={item.theme}
                        src={meta.src}
                        alt={item.alt}
                        width={meta.w}
                        height={meta.h}
                        loading="lazy"
                        decoding="async"
                        className={theme === item.theme ? 'is-active' : ''}
                      />
                    )
                  })
                ) : (
                  <img
                    key={activeShot}
                    src={shot(activeShot).src}
                    alt={active.title}
                    width={shot(activeShot).w}
                    height={shot(activeShot).h}
                    loading="lazy"
                    decoding="async"
                    className="is-active is-enter"
                  />
                )}

                {tab === 'shelf' && (
                  <>
                    <button
                      type="button"
                      className="lib-spot lib-spot--format"
                      onClick={() => setTab('detail')}
                    >
                      <Clock3 size={11} strokeWidth={1.8} />
                      阅读时长与热力图
                    </button>
                    <button
                      type="button"
                      className="lib-spot lib-spot--menu"
                      onClick={() => setTab('menu')}
                    >
                      <MousePointerClick size={11} strokeWidth={1.8} />
                      右键一本书
                    </button>
                    <button
                      type="button"
                      className="lib-spot lib-spot--file"
                      onClick={() => setTab('settings')}
                    >
                      <FileText size={11} strokeWidth={1.8} />
                      每本书独立排版
                    </button>
                  </>
                )}
              </div>
            </div>
            <figcaption className="library__caption">
              <span>真实界面截图 · 书库 12 本示例</span>
              <span className="num">01 / 04</span>
            </figcaption>
          </figure>
        </div>
      </div>
    </section>
  )
}
