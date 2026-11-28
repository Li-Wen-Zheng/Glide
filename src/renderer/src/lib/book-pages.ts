/**
 * 全书页码。
 *
 * foliate 的分页器只知道自己这一章有多少页（`renderer.pages`），全书总页数
 * 它是不算的——章节是一章一章懒加载的。所以"第 12 / 340 页"里的 340 必须
 * 自己量：在屏幕外放一个**同尺寸**的分页器，把每一章都排一遍，记下页数。
 *
 * 为什么不用"按字数比例估算"：改字号后估算值和真实排版差异会到几页甚至十几页，
 * 翻章时页码会跳号，比不显示更糟。为什么不在后台线程做：排版必须真实 DOM。
 *
 * 代价是打开书后有几秒后台开销；因此：
 *   - 延迟起测，不跟首屏抢主线程；
 *   - 每章之间让出一次事件循环；
 *   - 结果按「书 + 排版 + 视口尺寸」缓存；排版一变就重测；
 *   - 测不出来（老旧内核 / 某章卡住）就不显示总页数，只显示当前页，不阻塞阅读。
 */

import type { BookPageMap } from '@core/types'

/** 全书页数表：带 key，便于和持久化下来的那一份比对 */
export type PageMap = BookPageMap

interface PageCounter extends HTMLElement {
  open(book: unknown): void
  setStyles(css: string): void
  goTo(target: { index: number }): Promise<void>
  readonly pages: number
  destroy(): void
}

/** 同一本书同一套排版只量一次；跨书切换后再回来也能直接命中 */
const cache = new Map<string, PageMap>()

export function pageCacheKey(
  bookId: string,
  styleSignature: string,
  width: number,
  height: number
): string {
  return `${bookId}|${styleSignature}|${Math.round(width)}x${Math.round(height)}`
}

export function cachedPageMap(key: string): PageMap | null {
  return cache.get(key) ?? null
}

export function rememberPageMap(key: string, map: PageMap): void {
  // 只需留住最近几本，避免长期翻书把内存吃掉
  if (cache.size > 8) cache.clear()
  cache.set(key, map)
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** 分页器是自定义元素，只有打开过一本书之后才注册；没注册就放弃（只显示当前页） */
async function paginatorReady(): Promise<boolean> {
  if (globalThis.customElements?.get('foliate-paginator')) return true
  try {
    await Promise.race([
      customElements.whenDefined('foliate-paginator'),
      wait(6000).then(() => {
        throw new Error('timeout')
      })
    ])
    return Boolean(customElements.get('foliate-paginator'))
  } catch {
    return false
  }
}

/**
 * 等两帧：字体/图片可能在这一帧内改变高度。
 *
 * **必须带超时**：窗口被别的窗口挡住或最小化时，Chromium 会把 requestAnimationFrame
 * 节流到 1Hz 甚至暂停。如果只等 rAF，整轮测量就会挂死在那里。
 */
function nextFrames(): Promise<void> {
  return new Promise((resolve) => {
    let settled = false
    const finish = (): void => {
      if (settled) return
      settled = true
      resolve()
    }
    requestAnimationFrame(() => requestAnimationFrame(finish))
    setTimeout(finish, 120)
  })
}

/**
 * 读到**稳定**的页数为止。
 *
 * 踩过的坑：`goTo()` 返回只代表锚点滚过去了，文档的列布局可能还在变
 * （字体/图片/异步样式）。这时读 `pages` 会拿到中间态——实测同一本书
 * 从 28 页读成过 657 页。所以要求连续两次读到同一个数才采信。
 */
async function settledPages(counter: PageCounter, timeoutMs = 4000): Promise<number> {
  const deadline = Date.now() + timeoutMs
  let last = -1
  let same = 0
  while (Date.now() < deadline) {
    await wait(100)
    const value = Math.round(counter.pages) || 0
    if (value > 0 && value === last) {
      same += 1
      if (same >= 2) return value
    } else {
      same = 0
      last = value
    }
  }
  return Math.round(counter.pages) || 0
}

export interface MeasureOptions {
  /** 缓存键：书 + 排版签名 + 视口尺寸 */
  key: string
  /** foliate 的 book 对象（view.book），只用来取 sections */
  book: unknown
  /** 和阅读区完全一致的 CSS */
  css: string
  width: number
  height: number
  signal: AbortSignal
  onProgress?: (done: number, total: number) => void
}

export async function measureBookPages(options: MeasureOptions): Promise<PageMap | null> {
  const { key, book, css, width, height, signal, onProgress } = options
  const sections = (book as { sections?: unknown[] } | null)?.sections
  if (!sections?.length || !width || !height) return null
  if (!(await paginatorReady())) return null
  if (signal.aborted) return null

  // 离屏但保持真实布局：visibility:hidden 的元素仍然参与排版，测出来的列数和屏幕上一致
  const host = document.createElement('div')
  host.style.cssText = [
    'position:fixed',
    'left:-20000px',
    'top:0',
    `width:${Math.round(width)}px`,
    `height:${Math.round(height)}px`,
    'visibility:hidden',
    'pointer-events:none',
    'z-index:-1'
  ].join(';')

  const counter = document.createElement('foliate-paginator') as PageCounter
  counter.setAttribute('flow', 'paginated')
  counter.style.cssText = 'display:block;width:100%;height:100%'
  host.append(counter)
  document.body.append(host)

  const perSection: number[] = []
  try {
    // 不去复制 book.transformTarget：分页器 open() 会往它身上挂一个改 CSS 的监听器，
    // 挂第二次等于给每个章节多跑一遍（而且永远不会被移除）。阅读区那个分页器
    // 已经挂过了，CSS 转换是共享的，这里只要 sections 和 dir 就够。
    counter.open({ dir: (book as { dir?: string }).dir, sections })
    counter.setStyles(css)

    for (let index = 0; index < sections.length; index += 1) {
      if (signal.aborted) return null
      // 某章坏掉时不要让整本书的页数一直"测量中"
      const guarded = await Promise.race([
        counter.goTo({ index }).then(() => 'ok' as const),
        wait(5000).then(() => 'timeout' as const)
      ])
      if (guarded === 'timeout') return null
      // 等两帧给排版一个起点，再读到稳定值
      await nextFrames()
      const pages = await settledPages(counter)
      // pages 含首尾两个虚拟页，正文页数要减 2；极短的章（版权页）兜到 1
      perSection.push(Math.max(1, pages - 2))
      onProgress?.(index + 1, sections.length)
      // 让出主线程：测量期间用户还在翻页，不能把他卡住
      await wait(0)
    }

    if (signal.aborted) return null
    const total = perSection.reduce((sum, value) => sum + value, 0)
    return total > 0 ? { key, perSection, total } : null
  } catch (error) {
    console.warn('全书页数测量失败，只显示当前页', error)
    return null
  } finally {
    try {
      counter.destroy()
    } catch {
      // 还没打开过视图时 destroy 会抛，忽略
    }
    host.remove()
  }
}
