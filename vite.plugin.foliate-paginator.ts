import type { Plugin } from 'vite'

/**
 * 修 foliate-js 的 paginator.js（性能补丁 + 离屏计数器开关 + 滚动条美化与跨章边界衔接）。
 *
 * 背景：vendor/foliate-js 是 git submodule，项目约定「锁 commit、可整体升级」，
 * 本地改动会在下次 `git submodule update` 时消失，所以补丁一律走构建期插件，
 * 与 vite.plugin.foliate-pdf.ts 同一思路。
 *
 * 七组补丁。互相依赖的放在同一组：整组锚点全部命中才应用，缺一处就整组跳过
 * 并告警（这样上游自己修好之后，我们这边自动变成空操作，不会把已修好的代码改坏）。
 *
 * 1. `counter-skip`：离屏计数器跳过可见范围扫描。
 *    book-pages.ts 给离屏 <foliate-paginator> 打了 `data-glide-counter`，
 *    `#afterScroll()` 里就不再调 `#getVisibleRange()`（全树 TreeWalker + 二分），
 *    章节测量/翻页时能省掉几十毫秒。
 * 2. `probe-range`：`getVisibleRange()` 复用单个 Range。
 *    上游对每个文本节点都 `doc.createRange()`，改成整次扫描共用一个 probeRange。
 * 3. `size-rect-cache`：缓存容器尺寸。
 *    `size` 每次读都 `getBoundingClientRect()`（强制同步布局）；改成 render() /
 *    ResizeObserver / flow 切换时量一次并缓存。
 * 4. `view-size`：列式模式下直接用已算好的 viewSize。
 *    `View.expand()` 本来就按 `expandedSize + size * 2` 排版，把它记下来给
 *    `viewSize` 用，省掉对整个 view 元素的测量。
 * 5. `column-edge-clip`：消除翻页多栏视口右边缘渗出下一栏 1px 黑点。
 *    上游用 `Math.trunc(columnWidth)` 取整会导致每页累计左漂最高 ~0.99px，
 *    且子像素/字形探出在窄边下可能擦到 `#container` 右边界。改为保留两位小数
 *    并留 0.02px 安全余量防双栏退化，同时在分页水平排版下裁剪容器外缘 6px。
 * 6. `scrolled-scrollbar`：美化滚动模式 Shadow DOM 滚动条。
 *    #container 位于封闭 Shadow DOM 内，全局 ::-webkit-scrollbar 样式无法穿透；
 *    通过继承 `.reader` 的 CSS 变量适配三档主题、隐藏原生上下箭头、透明轨道与悬停加粗胶囊滑块。
 * 7. `scrolled-boundary`：独立章节滚动边界修正与实时进度同步。
 *    保持单章独立渲染的同时，修正滚动模式下的 `atStart`/`atEnd`、Subpixel 边界容差、
 *    未产生实际位移时的 `#justAnchored` 残留、用户已滚离锚点时防异步 expand 回弹、
 *    跨章切章后跳过多余 `wait(100)`、以及章节末尾平滑到达 100% 进度。
 */
type Patch = { find: string; replace: string }
type PatchGroup = { id: string; patches: Patch[] }

const PATCH_GROUPS: PatchGroup[] = [
  {
    id: 'counter-skip',
    patches: [
      {
        find: `    #afterScroll(reason) {
        const range = this.#getVisibleRange()`,
        replace: `    #afterScroll(reason) {
        const range = this.hasAttribute('data-glide-counter') ? null : this.#getVisibleRange()`
      }
    ]
  },
  {
    id: 'probe-range',
    patches: [
      {
        find: `const getVisibleRange = (doc, start, end, mapRect) => {
    // first get all visible nodes`,
        replace: `const getVisibleRange = (doc, start, end, mapRect) => {
    const probeRange = doc.createRange()
    // first get all visible nodes`
      },
      {
        find: `            // create range to get rect
            const range = doc.createRange()
            range.selectNodeContents(node)
            const { left, right } = mapRect(range.getBoundingClientRect())`,
        replace: `            // reuse single Range to get rect
            probeRange.selectNodeContents(node)
            const { left, right } = mapRect(probeRange.getBoundingClientRect())`
      }
    ]
  },
  {
    id: 'size-rect-cache',
    patches: [
      {
        find: `    #root = this.attachShadow({ mode: 'closed' })
    #observer = new ResizeObserver(() => this.render())
    #top`,
        replace: `    #root = this.attachShadow({ mode: 'closed' })
    #observer = new ResizeObserver(() => {
        this.#cachedSizeRect = null
        this.render()
    })
    #cachedSizeRect = null
    #top`
      },
      {
        find: `            case 'flow':
                this.render()
                break`,
        replace: `            case 'flow':
                this.#cachedSizeRect = null
                this.render()
                break`
      },
      {
        find: `        const { width, height } = this.#container.getBoundingClientRect()
        const size = vertical ? height : width`,
        replace: `        const { width, height } = (this.#cachedSizeRect = this.#container.getBoundingClientRect())
        const size = vertical ? height : width`
      },
      {
        find: `    get size() {
        return this.#container.getBoundingClientRect()[this.sideProp]
    }`,
        replace: `    get size() {
        const rect = (this.#cachedSizeRect ??= this.#container.getBoundingClientRect())
        return rect[this.sideProp]
    }`
      }
    ]
  },
  {
    id: 'view-size',
    patches: [
      {
        find: `    #column = true
    #size
    #layout = {}`,
        replace: `    #column = true
    #size
    #viewSize = null
    #layout = {}`
      },
      {
        find: `    get document() {
        return this.#iframe.contentDocument
    }`,
        replace: `    get document() {
        return this.#iframe.contentDocument
    }
    get viewSize() {
        return this.#viewSize
    }`
      },
      {
        find: `            const expandedSize = pageCount * this.#size
            this.#element.style.padding = '0'`,
        replace: `            const expandedSize = pageCount * this.#size
            this.#viewSize = expandedSize + this.#size * 2
            this.#element.style.padding = '0'`
      },
      {
        find: `        } else {
            const side = this.#vertical ? 'width' : 'height'
            const otherSide = this.#vertical ? 'height' : 'width'
            const contentSize = documentElement.getBoundingClientRect()[side]`,
        replace: `        } else {
            this.#viewSize = null
            const side = this.#vertical ? 'width' : 'height'
            const otherSide = this.#vertical ? 'height' : 'width'
            const contentSize = documentElement.getBoundingClientRect()[side]`
      },
      {
        find: `    get viewSize() {
        return this.#view.element.getBoundingClientRect()[this.sideProp]
    }`,
        replace: `    get viewSize() {
        return this.#view.viewSize ?? this.#view.element.getBoundingClientRect()[this.sideProp]
    }`
      }
    ]
  },
  {
    id: 'column-edge-clip',
    patches: [
      {
        find: `            'column-width': \`\${Math.trunc(columnWidth)}px\`,`,
        replace: `            'column-width': \`\${Math.max(1, columnWidth - 0.02).toFixed(2)}px\`,`
      },
      {
        find: `        #container {
            grid-column: 2 / 5;
            grid-row: 2;
            overflow: hidden;
        }
        :host([flow="scrolled"]) #container {`,
        replace: `        #container {
            grid-column: 2 / 5;
            grid-row: 2;
            overflow: hidden;
        }
        :host(:not([flow="scrolled"])) #top:not(.vertical) #container {
            clip-path: inset(0 min(6px, calc(var(--_half-gap) * 0.35)));
        }
        :host([flow="scrolled"]) #container {`
      }
    ]
  },
  {
    id: 'scrolled-scrollbar',
    patches: [
      {
        find: `        :host([flow="scrolled"]) #container {
            grid-column: 1 / -1;
            grid-row: 1 / -1;
            overflow: auto;
        }`,
        replace: `        :host([flow="scrolled"]) #container {
            grid-column: 1 / -1;
            grid-row: 1 / -1;
            overflow: auto;
        }
        :host([flow="scrolled"]) #top:not(.vertical) #container {
            overflow-x: hidden;
            overflow-y: auto;
        }
        :host([flow="scrolled"]) #top.vertical #container {
            overflow-x: auto;
            overflow-y: hidden;
        }
        :host([flow="scrolled"]) #container::-webkit-scrollbar {
            width: 11px;
            height: 11px;
        }
        :host([flow="scrolled"]) #container::-webkit-scrollbar-button {
            display: none;
            width: 0;
            height: 0;
        }
        :host([flow="scrolled"]) #container::-webkit-scrollbar-track {
            background: transparent;
        }
        :host([flow="scrolled"]) #container::-webkit-scrollbar-track:vertical {
            margin-block: 6px;
        }
        :host([flow="scrolled"]) #container::-webkit-scrollbar-track:horizontal {
            margin-inline: 6px;
        }
        :host([flow="scrolled"]) #container::-webkit-scrollbar-corner {
            background: transparent;
        }
        :host([flow="scrolled"]) #container::-webkit-scrollbar-thumb {
            min-height: 40px;
            min-width: 40px;
            border-radius: 999px;
            border: 3px solid transparent;
            background: var(--reader-scroll-thumb, rgba(138, 108, 68, 0.36));
            background-clip: padding-box;
        }
        :host([flow="scrolled"]) #container::-webkit-scrollbar-thumb:hover {
            border-width: 2px;
            background: var(--reader-scroll-thumb-hover, rgba(145, 102, 42, 0.6));
            background-clip: padding-box;
        }
        :host([flow="scrolled"]) #container::-webkit-scrollbar-thumb:active {
            border-width: 2px;
            background: var(--reader-scroll-thumb-active, rgba(154, 79, 38, 0.78));
            background-clip: padding-box;
        }`
      }
    ]
  },
  {
    id: 'scrolled-boundary',
    patches: [
      {
        find: `    #anchor = 0 // anchor view to a fraction (0-1), Range, or Element
    #justAnchored = false`,
        replace: `    #anchor = 0 // anchor view to a fraction (0-1), Range, or Element
    #justAnchored = false
    #anchoredScrollOffset = null`
      },
      {
        find: `        this.#observer.observe(this.#container)
        this.#container.addEventListener('scroll', () => this.dispatchEvent(new Event('scroll')))
        this.#container.addEventListener('scroll', debounce(() => {
            if (this.scrolled) {
                if (this.#justAnchored) this.#justAnchored = false
                else this.#afterScroll('scroll')
            }
        }, 250))`,
        replace: `        this.#observer.observe(this.#container)
        let scrollRelocateTimer = null
        let scrollRelocateLast = 0
        const runAfterScroll = resetWindow => {
            if (scrollRelocateTimer) {
                clearTimeout(scrollRelocateTimer)
                scrollRelocateTimer = null
            }
            scrollRelocateLast = resetWindow ? 0 : performance.now()
            if (!this.scrolled || !this.#view) return
            if (this.#justAnchored) {
                const moved =
                    this.#anchoredScrollOffset != null &&
                    Math.abs(this.#container[this.scrollProp] - this.#anchoredScrollOffset) >= 2
                this.#justAnchored = false
                this.#anchoredScrollOffset = null
                if (moved) this.#afterScroll('scroll')
            } else {
                this.#afterScroll('scroll')
            }
        }
        const scheduleAfterScroll = () => {
            const now = performance.now()
            if (!scrollRelocateLast) scrollRelocateLast = now
            if (now - scrollRelocateLast >= 180) {
                runAfterScroll(false)
                return
            }
            if (scrollRelocateTimer) clearTimeout(scrollRelocateTimer)
            scrollRelocateTimer = setTimeout(() => runAfterScroll(true), 160)
        }
        this.#container.addEventListener('scroll', () => {
            this.dispatchEvent(new Event('scroll'))
            if (this.scrolled) scheduleAfterScroll()
        })`
      },
      {
        find: `    attributeChangedCallback(name, _, value) {
        switch (name) {
            case 'flow':
                this.#cachedSizeRect = null
                this.render()
                break`,
        replace: `    attributeChangedCallback(name, oldValue, value) {
        switch (name) {
            case 'flow':
                if (oldValue === value) break
                this.#cachedSizeRect = null
                this.render()
                break`
      },
      {
        find: `    async #scrollTo(offset, reason, smooth) {
        const element = this.#container
        const { scrollProp, size } = this
        if (element[scrollProp] === offset) {
            this.#scrollBounds = [offset, this.atStart ? 0 : size, this.atEnd ? 0 : size]
            this.#afterScroll(reason)
            return
        }
        // FIXME: vertical-rl only, not -lr
        if (this.scrolled && this.#vertical) offset = -offset
        if ((reason === 'snap' || smooth) && this.hasAttribute('animated')) return animate(
            element[scrollProp], offset, 300, easeOutQuad,
            x => element[scrollProp] = x,
        ).then(() => {
            this.#scrollBounds = [offset, this.atStart ? 0 : size, this.atEnd ? 0 : size]
            this.#afterScroll(reason)
        })
        else {
            element[scrollProp] = offset
            this.#scrollBounds = [offset, this.atStart ? 0 : size, this.atEnd ? 0 : size]
            this.#afterScroll(reason)
        }
    }`,
        replace: `    async #scrollTo(offset, reason, smooth) {
        const element = this.#container
        const { scrollProp, size } = this
        const anchorReason = reason === 'selection' || reason === 'navigation' || reason === 'anchor'
        // FIXME: vertical-rl only, not -lr
        const target = (this.scrolled && this.#vertical) ? -offset : offset
        if (Math.abs(element[scrollProp] - target) < 0.5) {
            this.#scrollBounds = [offset, this.atStart ? 0 : size, this.atEnd ? 0 : size]
            this.#afterScroll(reason)
            if (anchorReason) {
                this.#justAnchored = false
                this.#anchoredScrollOffset = null
            }
            return
        }
        if ((reason === 'snap' || smooth) && this.hasAttribute('animated')) return animate(
            element[scrollProp], target, 300, easeOutQuad,
            x => element[scrollProp] = x,
        ).then(() => {
            this.#scrollBounds = [offset, this.atStart ? 0 : size, this.atEnd ? 0 : size]
            this.#afterScroll(reason)
            if (this.scrolled && anchorReason) {
                this.#anchoredScrollOffset = element[scrollProp]
            }
        })
        else {
            const prevVal = element[scrollProp]
            element[scrollProp] = target
            const actualVal = element[scrollProp]
            const didChange = Math.abs(actualVal - prevVal) >= 0.5
            this.#scrollBounds = [offset, this.atStart ? 0 : size, this.atEnd ? 0 : size]
            this.#afterScroll(reason)
            if (anchorReason) {
                if (!didChange) {
                    this.#justAnchored = false
                    this.#anchoredScrollOffset = null
                } else if (this.scrolled) {
                    this.#anchoredScrollOffset = actualVal
                }
            }
        }
    }`
      },
      {
        find: `    async #scrollToAnchor(anchor, reason = 'anchor') {
        this.#anchor = anchor`,
        replace: `    async #scrollToAnchor(anchor, reason = 'anchor') {
        if (
            reason === 'anchor' &&
            this.scrolled &&
            typeof this.#anchor === 'number' &&
            this.#anchoredScrollOffset != null &&
            Math.abs(this.#container[this.scrollProp] - this.#anchoredScrollOffset) >= 2
        ) {
            this.#justAnchored = false
            this.#anchoredScrollOffset = null
            this.#afterScroll('scroll')
            return
        }
        this.#anchor = anchor`
      },
      {
        find: `        const index = this.#index
        const detail = { reason, range, index }
        if (this.scrolled) detail.fraction = this.start / this.viewSize`,
        replace: `        const index = this.#index
        const detail = { reason, range, index }
        if (this.scrolled) {
            const maxScroll = this.viewSize - this.size
            detail.fraction = maxScroll > 2
                ? Math.max(0, Math.min(1, this.start / maxScroll))
                : (this.atEnd ? 1 : 0)
        }`
      },
      {
        find: `    #scrollPrev(distance) {
        if (!this.#view) return true
        if (this.scrolled) {
            if (this.start > 0) return this.#scrollTo(
                Math.max(0, this.start - (distance ?? this.size)), null, true)
            return true
        }
        if (this.atStart) return
        const page = this.page - 1
        return this.#scrollToPage(page, 'page', true).then(() => page <= 0)
    }
    #scrollNext(distance) {
        if (!this.#view) return true
        if (this.scrolled) {
            if (this.viewSize - this.end > 2) return this.#scrollTo(
                Math.min(this.viewSize, distance ? this.start + distance : this.end), null, true)
            return true
        }
        if (this.atEnd) return
        const page = this.page + 1
        const pages = this.pages
        return this.#scrollToPage(page, 'page', true).then(() => page >= pages - 1)
    }
    get atStart() {
        return this.#adjacentIndex(-1) == null && this.page <= 1
    }
    get atEnd() {
        return this.#adjacentIndex(1) == null && this.page >= this.pages - 2
    }`,
        replace: `    #scrollPrev(distance) {
        if (!this.#view) return true
        if (this.scrolled) {
            if (this.start > 1.5) return this.#scrollTo(
                Math.max(0, this.start - (distance ?? this.size)), null, true)
            if (this.atStart) return
            return true
        }
        if (this.atStart) return
        const page = this.page - 1
        return this.#scrollToPage(page, 'page', true).then(() => page <= 0)
    }
    #scrollNext(distance) {
        if (!this.#view) return true
        if (this.scrolled) {
            if (this.viewSize - this.end > 2) return this.#scrollTo(
                Math.min(this.viewSize, distance ? this.start + distance : this.end), null, true)
            if (this.atEnd) return
            return true
        }
        if (this.atEnd) return
        const page = this.page + 1
        const pages = this.pages
        return this.#scrollToPage(page, 'page', true).then(() => page >= pages - 1)
    }
    get atStart() {
        if (this.scrolled) return this.#adjacentIndex(-1) == null && this.start <= 1.5
        return this.#adjacentIndex(-1) == null && this.page <= 1
    }
    get atEnd() {
        if (this.scrolled) return this.#adjacentIndex(1) == null && this.viewSize - this.end <= 2
        return this.#adjacentIndex(1) == null && this.page >= this.pages - 2
    }`
      },
      {
        find: `    async #turnPage(dir, distance) {
        if (this.#locked) return
        this.#locked = true
        const prev = dir === -1
        const shouldGo = await (prev ? this.#scrollPrev(distance) : this.#scrollNext(distance))
        if (shouldGo) await this.#goTo({
            index: this.#adjacentIndex(dir),
            anchor: prev ? () => 1 : () => 0,
        })
        if (shouldGo || !this.hasAttribute('animated')) await wait(100)
        this.#locked = false
    }`,
        replace: `    async #turnPage(dir, distance) {
        if (this.#locked) return
        this.#locked = true
        try {
            const prev = dir === -1
            const shouldGo = await (prev ? this.#scrollPrev(distance) : this.#scrollNext(distance))
            if (shouldGo) await this.#goTo({
                index: this.#adjacentIndex(dir),
                anchor: prev ? () => 1 : () => 0,
            })
            if (!this.scrolled && (shouldGo || !this.hasAttribute('animated'))) await wait(100)
        } finally {
            this.#locked = false
        }
    }`
      }
    ]
  }
]

export function foliatePaginatorPatch(): Plugin {
  return {
    name: 'glide:foliate-paginator-patch',
    enforce: 'pre',
    transform(code, id) {
      // dev 下 id 可能带 ?t= / ?v= 查询串，先剥掉再判断
      const file = id.split('?')[0]
      if (!file.includes('foliate-js') || !file.endsWith('paginator.js')) return null
      // 子模块在 Windows 上可能被 checkout 成 CRLF，锚点按 LF 写，先归一化
      let out = code.replace(/\r\n/g, '\n')
      let changed = false
      for (const group of PATCH_GROUPS) {
        const missing = group.patches.filter(p => !out.includes(p.find))
        if (missing.length) {
          this.warn(
            `[glide:foliate-paginator-patch] 跳过补丁组 ${group.id}：` +
            `上游 paginator.js 已变化（${missing.length} 处锚点未命中），请复核是否还需要它`
          )
          continue
        }
        for (const p of group.patches) {
          out = out.replace(p.find, () => p.replace)
          changed = true
        }
      }
      if (!changed) return null
      return { code: out, map: null }
    }
  }
}
