import { useState } from 'react'
import type { Book } from '@core/types'
import Library from './pages/Library'
import Reader from './pages/Reader'
import Vocab from './pages/Vocab'
import Review from './pages/Review'

type Route =
  | { name: 'library' }
  | { name: 'reader'; bookId: string; initialCfi?: string | null }
  | { name: 'vocab' }
  | { name: 'review' }

export default function App(): React.JSX.Element {
  const [route, setRoute] = useState<Route>({ name: 'library' })
  const backToLibrary = (): void => setRoute({ name: 'library' })

  if (route.name === 'vocab') {
    return (
      <Vocab
        onBack={backToLibrary}
        onOpenBook={(bookId, cfi) => setRoute({ name: 'reader', bookId, initialCfi: cfi })}
      />
    )
  }

  if (route.name === 'review') {
    return <Review onBack={backToLibrary} />
  }

  if (route.name === 'reader') {
    return (
      <Reader
        bookId={route.bookId}
        initialCfi={route.initialCfi ?? undefined}
        onBack={backToLibrary}
      />
    )
  }

  return (
    <Library
      onOpen={(book: Book) => setRoute({ name: 'reader', bookId: book.id })}
      onOpenVocab={() => setRoute({ name: 'vocab' })}
      onOpenReview={() => setRoute({ name: 'review' })}
    />
  )
}
