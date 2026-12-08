/**
 * 首屏那本布面烫金的书。纯 CSS 3D，不依赖图片。
 * 悬停时封面会向右掀开，露出里面的扉页；鼠标视差由 Hero 负责。
 */
export function BookObject({ className = '' }: { className?: string }) {
  return (
    <div className={`book3d ${className}`} aria-hidden>
      <span className="book3d__shadow" />
      <div className="book3d__tilt">
        <div className="book3d__float">
          <div className="book3d__book">
            <div className="book3d__body">
              <div className="book3d__page">
                <p className="book3d__page-kicker">A Novel</p>
                <h3 className="book3d__page-title">Pride &amp; Prejudice</h3>
                <span className="book3d__orn" />
                <p className="book3d__page-author">Jane Austen</p>
              </div>
            </div>

            <div className="book3d__spine" />
            <div className="book3d__ribbon" />

            <div className="book3d__coverwrap">
              <div className="book3d__cover">
                <div className="book3d__cover-frame">
                  <p className="book3d__cover-kicker">Glide</p>
                  <h2 className="book3d__cover-title">通阅溯源</h2>
                  <span className="book3d__cover-orn" />
                  <p className="book3d__cover-sub">A reader for English books</p>
                  <p className="book3d__cover-foot">划词 · 精读 · 朗读 · 复习</p>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
