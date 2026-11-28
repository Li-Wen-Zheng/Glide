import { useEffect, useState } from 'react'

export default function App(): React.JSX.Element {
  const [version, setVersion] = useState('…')

  useEffect(() => {
    window.api.app
      .getVersion()
      .then(setVersion)
      .catch(() => setVersion('未知'))
  }, [])

  return (
    <main className="shell">
      <h1 className="brand">AYreader</h1>
      <p className="tagline">本地图书 · 划词 AI 解释 · 生词复习</p>
      <p className="status">M0 骨架运行中 · v{version}</p>
    </main>
  )
}
