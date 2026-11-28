import { useState } from 'react'
import type { Book } from '@core/types'
import Library from './pages/Library'
import Reader from './pages/Reader'

type Route = { name: 'library' } | { name: 'reader'; bookId: string }

export default function App(): React.JSX.Element {
  const [route, setRoute] = useState<Route>({ name: 'library' })

  if (route.name === 'library') {
    return <Library onOpen={(book: Book) => setRoute({ name: 'reader', bookId: book.id })} />
  }
  return <Reader bookId={route.bookId} onBack={() => setRoute({ name: 'library' })} />
}
