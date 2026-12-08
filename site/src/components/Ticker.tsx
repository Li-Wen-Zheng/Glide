import './ticker.css'

const ITEMS = [
  'EPUB · PDF · MOBI · AZW3 · FB2 · CBZ · TXT',
  '白纸 · 米黄 · 夜间',
  '仿真翻页 · 滚动顺滑跨章',
  '独立伴读窗磁吸贴边',
  '免 Key 必应 / 有道整句翻译',
  'Alt 悬停一行释义',
  '本书出现 N 次',
  'FSRS 复习',
  '句子卡 D+1 / D+7 / D+30',
  'Edge 神经网络音色',
  '书架分组管理',
  'Markdown 导出 · Anki TSV',
  '91,429 本地词条',
  '44,226 条离线发音',
  '18 本公版书',
  'MIT 开源 · 0 上传',
]

export function Ticker() {
  return (
    <div className="ticker" aria-hidden>
      <div className="ticker__track">
        {[...ITEMS, ...ITEMS].map((item, index) => (
          <span key={`${item}-${index}`}>
            {item}
            <i />
          </span>
        ))}
      </div>
    </div>
  )
}
