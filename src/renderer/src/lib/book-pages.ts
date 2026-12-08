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

import { resolveDocumentLang } from '@core/epub/style'
import type { BookPageMap } from '@core/types'
import type { SpreadConfig } from './page-spread'
import { applySpreadConfig } from './page-spread'

/** 全书页数表：带 key，便于和持久化下来的那一份比对 */
export type PageMap = BookPageMap

interface PageCounter extends HTMLElement {
  open(book: unknown): void
  setStyles(css: string): void
  goTo(target: { index: number }): Promise<void>
  readonly pages: number
  /**
   * 分页器内部 iframe 的 document（章节内容和字体都在里面）。
   *
   * 是可选属性：不是所有 foliate 内核版本都把这个文档暴露到自定义元素上。
   * 拿不到时退到 `getContents()`，再拿不到就跳过字体等待——测量有 `nextFrames`
   * + `settledPages` 兜底，不能因为等不到 document 而让全书页数永远"测量中"。
   */
  readonly document?: Document
  /** 有些 foliate 版本不暴露 document，但会通过 getContents() 给出当前章节文档 */
  getContents?(): ReadonlyArray<{ readonly doc?: Document }>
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

/**
 * 主阅读器忙碌时让路（翻页 / 拖拽翻页 / 关书）。
 *
 * 离屏分页器每换一章 = 一次整章 iframe 加载 + 全章重新分栏，主线程和合成器
 * 都会被占满。如果正好撞上用户翻页，那一帧就要等几百毫秒（实测单次翻页
 * `UpdateStyleAndLayout` 上千次）。单次翻页只持续几百毫秒，暂停测量的代价
 * 远小于掉帧，所以这里直接等。
 *
 * 返回本次等待的毫秒数；返回 -1 表示已被 abort，调用方应立刻收工。
 * 带 6s 上限：用户长时间连续翻页时测量也不能被饿死，到点后照常慢速推进。
 */
async function waitWhileBusy(
  isBusy: (() => boolean) | undefined,
  signal: AbortSignal
): Promise<number> {
  if (!isBusy) return 0
  let waited = 0
  while (isBusy()) {
    if (signal.aborted) return -1
    if (waited >= 6000) return waited
    await wait(80)
    waited += 80
  }
  return waited
}

/** 让出至少一帧：章节之间给合成器/输入留一个时间片（窗口被节流时由定时器兜底） */
function yieldFrame(): Promise<void> {
  return new Promise((resolve) => {
    let settled = false
    const finish = (): void => {
      if (settled) return
      settled = true
      resolve()
    }
    requestAnimationFrame(finish)
    setTimeout(finish, 80)
  })
}

/**
 * 给离屏分页器加一层「早渲染」保护。
 *
 * 和阅读区同一个竞态（见 lib/foliate.ts 的 guardRendererAgainstEarlyRender）：
 * 章节 iframe 的 document.body 还没解析出来时，分页器自己的 ResizeObserver 会触发
 * render → columnize/scrolled → `setStylesImportant(doc.body, …)`，抛
 * `TypeError: Cannot destructure property 'style' of 'el' as it is null`。
 * 阅读区那个分页器已经套过 guard，**用来量全书页数的这个离屏分页器没有**——
 * 它连续换章、又在后台跑，最容易撞上，异常直接从 ResizeObserver 冒到全局。
 *
 * 做法与阅读区一致：实例上覆盖 render，失败时等一拍再试，别把异常丢给全局。
 * （不改 vendor 里的 foliate-js，保持它锁 commit、可整体升级。）
 */
function guardOffscreenEarlyRender(renderer: PageCounter & { render?: () => void }): void {
  const original = renderer.render?.bind(renderer)
  if (!original) return
  let retryScheduled = false
  renderer.render = (): void => {
    try {
      original()
    } catch {
      if (retryScheduled) return
      retryScheduled = true
      // 文档仍在加载：等它解析完再排一次，而不是把异常丢给全局
      setTimeout(() => {
        retryScheduled = false
        try {
          original()
        } catch {
          // 还是不行就放弃，下一次正常布局变化会再触发
        }
      }, 150)
    }
  }
}

/**
 * 取分页器当前章节的文档。
 *
 * 现在的 vendor 版 foliate-paginator 没有公开 `document`，但 `getContents()`
 * 会返回当前视图的 doc；两条路都试，拿不到就返回 undefined（等待直接跳过）。
 */
function measurementDocument(counter: PageCounter): Document | undefined {
  if (counter.document) return counter.document
  try {
    return counter.getContents?.()[0]?.doc
  } catch {
    return undefined
  }
}

/**
 * 等测量文档的字体加载完（最多 1500ms）。返回是否真的拿到了文档去等。
 *
 * 为什么必须等：内嵌的 Literata 走 `?inline` data URL，@font-face 是异步就绪的。
 * 字体没到就量页，会按 fallback 字体（Georgia / 宋体）的行高量出一版页数，等
 * 真字体到了再重排——页码会跳号，和"按字数估算"一个毛病。
 *
 * 为什么必须带超时：`fonts.ready` 正常几十毫秒就 resolve，但字体源异常、老内核
 * 或文档被回收时它可能一直悬着。宁可量得糙一点（后面 settledPages 还会等稳定），
 * 也不能让全书页数永远卡在"测量中"。
 */
async function waitFontsReady(counter: PageCounter): Promise<boolean> {
  const fonts = measurementDocument(counter)?.fonts
  if (!fonts?.ready) return false
  try {
    await Promise.race([fonts.ready, wait(1500)])
  } catch {
    // 字体加载失败也只影响字形，不影响页数能不能测；继续量
  }
  return true
}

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
 *
 * 主阅读器翻页时整轮让路：`pages` 虽然只读缓存尺寸，但上一章的排版可能
 * 还在收尾，这时候取到的数字本来就不稳定，等用户翻完再量更划算。
 */
async function settledPages(
  counter: PageCounter,
  isBusy: (() => boolean) | undefined,
  signal: AbortSignal,
  timeoutMs = 4000
): Promise<number> {
  let deadline = Date.now() + timeoutMs
  let last = -1
  let same = 0
  while (Date.now() < deadline) {
    const paused = await waitWhileBusy(isBusy, signal)
    if (paused < 0) return Math.round(counter.pages) || 0
    if (paused > 0) {
      // 让路的时间不算进稳定窗口的预算里，否则连翻几页就永远量不出页数
      deadline += paused
      last = -1
      same = 0
      continue
    }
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
  /** 和阅读区完全一致的栏数/版心宽度；栏数不同页数就不同 */
  spread?: SpreadConfig
  /**
   * 主阅读器此刻是否正在翻页/拖拽/关书。
   *
   * 离屏测量会整章排版，和用户翻页抢主线程与布局；返回 true 时测量主动暂停，
   * 用户停手后继续。不传则一直测（老调用点行为不变）。
   */
  isBusy?: () => boolean
  onProgress?: (done: number, total: number) => void
}

export async function measureBookPages(options: MeasureOptions): Promise<PageMap | null> {
  const { key, book, css, width, height, signal, spread, isBusy, onProgress } = options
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
  // 先套早渲染保护再设置属性 / 打开：attributeChangedCallback 也会直接触发 render
  guardOffscreenEarlyRender(counter)
  counter.setAttribute('flow', 'paginated')
  // 测量只要页数，不需要"当前可见范围"：告诉分页器跳过 #getVisibleRange 的
  // TreeWalker + 二分定位（那是翻页/划词用的，离屏测量白烧一次全树布局）
  counter.setAttribute('data-glide-counter', '')
  counter.style.cssText = 'display:block;width:100%;height:100%'
  // 栏数必须和阅读区一致：两栏一屏和单栏一屏量出来的页数完全不同
  if (spread) applySpreadConfig(counter, spread)
  host.append(counter)
  document.body.append(host)

  const perSection: number[] = []
  let fontsWaited = false
  const bookLanguage = (book as { metadata?: { language?: unknown } } | null)?.metadata?.language
  counter.addEventListener('load', (event: Event) => {
    const doc = (event as CustomEvent<{ doc?: Document }>).detail?.doc
    if (!doc) return
    const lang = resolveDocumentLang({
      existingLang: doc.documentElement.lang,
      xmlLang: doc.documentElement.getAttribute('xml:lang'),
      bookLanguage,
      sampleText: doc.body?.textContent
    })
    if (lang) doc.documentElement.lang = lang
  })
  try {
    // 不去复制 book.transformTarget：分页器 open() 会往它身上挂一个改 CSS 的监听器，
    // 挂第二次等于给每个章节多跑一遍（而且永远不会被移除）。阅读区那个分页器
    // 已经挂过了，CSS 转换是共享的，这里只要 sections 和 dir 就够。
    counter.open({ dir: (book as { dir?: string }).dir, sections })
    counter.setStyles(css)
    // 样式就位后、逐章测量前等字体：字体没就绪时量出来的页数会偏（见 waitFontsReady）。
    // 注意分页器是懒创建 iframe 的，第一次 goTo 之前往往还拿不到文档，这一步
    // 可能是空跑，下面首章加载后会补等一次。
    fontsWaited = await waitFontsReady(counter)

    for (let index = 0; index < sections.length; index += 1) {
      if (signal.aborted) return null
      // 用户正在翻页/拖拽/关书：先让路，别和主阅读器抢布局
      if ((await waitWhileBusy(isBusy, signal)) < 0) return null
      // 某章坏掉时不要让整本书的页数一直"测量中"
      const guarded = await Promise.race([
        counter.goTo({ index }).then(() => 'ok' as const),
        wait(5000).then(() => 'timeout' as const)
      ])
      if (guarded === 'timeout') return null
      // 首章加载后分页器才真正有 iframe 文档；前面如果空跑，这里补一次字体等待。
      // 只补首章：字体随后已解码/缓存，后面章节由 nextFrames + settledPages 兜底，
      // 没必要每章都多等一次。
      if (!fontsWaited) fontsWaited = await waitFontsReady(counter)
      // 等两帧给排版一个起点，再读到稳定值
      await nextFrames()
      const pages = await settledPages(counter, isBusy, signal)
      // pages 含首尾两个虚拟页，正文页数要减 2；极短的章（版权页）兜到 1
      perSection.push(Math.max(1, pages - 2))
      onProgress?.(index + 1, sections.length)
      // 让出主线程：测量期间用户还在翻页，不能把他卡住。
      // wait(0) 只排到宏任务队尾，合成器不保证追上；这里再等一帧。
      await yieldFrame()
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
