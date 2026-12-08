import { useEffect } from 'react'
import { Hero } from './components/Hero'
import { Intro } from './components/Intro'
import { Masthead } from './components/Masthead'
import { ProgressRail } from './components/ProgressRail'
import { Ticker } from './components/Ticker'
import { ScrollTrigger } from './lib/gsap'
import { initScroll } from './lib/scroll'
import { ThemeProvider } from './lib/theme'
import { useRevealOnScroll } from './lib/useReveal'
import { AiSection } from './sections/AiSection'
import { DetailsSection } from './sections/DetailsSection'
import { DownloadSection } from './sections/DownloadSection'
import { LibrarySection } from './sections/LibrarySection'
import { LocalSection } from './sections/LocalSection'
import { LookupSection } from './sections/LookupSection'
import { ReaderSection } from './sections/ReaderSection'
import { ReviewSection } from './sections/ReviewSection'
import { TtsSection } from './sections/TtsSection'

function Site() {
  useRevealOnScroll()

  useEffect(() => {
    initScroll()
    ScrollTrigger.refresh()
    const onLoad = () => ScrollTrigger.refresh()
    window.addEventListener('load', onLoad)
    const onResize = () => ScrollTrigger.refresh()
    window.addEventListener('resize', onResize)
    return () => {
      window.removeEventListener('load', onLoad)
      window.removeEventListener('resize', onResize)
    }
  }, [])

  return (
    <>
      <div className="grain" aria-hidden />
      <div className="vignette" aria-hidden />
      <Intro />
      <Masthead />
      <ProgressRail />
      <main>
        <Hero />
        <Ticker />
        <LibrarySection />
        <ReaderSection />
        <LookupSection />
        <AiSection />
        <TtsSection />
        <ReviewSection />
        <LocalSection />
        <DetailsSection />
        <DownloadSection />
      </main>
    </>
  )
}

export function App() {
  return (
    <ThemeProvider>
      <Site />
    </ThemeProvider>
  )
}
