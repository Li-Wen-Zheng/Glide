import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

import '@fontsource-variable/newsreader/opsz.css'
import '@fontsource-variable/newsreader/opsz-italic.css'
import '@fontsource-variable/source-serif-4/opsz.css'
import '@fontsource-variable/inter/index.css'
import '@fontsource-variable/jetbrains-mono/index.css'
import '@fontsource/noto-serif-sc/400.css'
import '@fontsource/noto-serif-sc/500.css'
import '@fontsource/noto-serif-sc/700.css'
import '@fontsource/noto-sans-sc/400.css'
import '@fontsource/noto-sans-sc/500.css'
import 'lxgw-wenkai-webfont/lxgwwenkai-regular.css'
import 'lenis/dist/lenis.css'
import './styles/base.css'

import { App } from './App'

const PROBE = '通阅溯源读英文书查词朗读复习'

async function boot() {
  // SplitText 按当时的行框切行；等字体真正就绪再挂载，免得首屏排版跳一次。
  try {
    await Promise.race([
      Promise.all([
        document.fonts.load('400 1em "Newsreader Variable"'),
        document.fonts.load('italic 400 1em "Newsreader Variable"'),
        document.fonts.load('400 1em "Source Serif 4 Variable"'),
        document.fonts.load('500 1em "Inter Variable"'),
        document.fonts.load('400 1em "JetBrains Mono Variable"'),
        document.fonts.load('400 1em "Noto Serif SC"', PROBE),
        document.fonts.load('400 1em "Noto Sans SC"', PROBE),
        document.fonts.load('400 1em "LXGW WenKai"', PROBE),
      ]),
      new Promise((resolve) => setTimeout(resolve, 1800)),
    ])
  } catch {
    // 字体加载失败不阻塞渲染，交给回退字体
  }

  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  )
}

void boot()
