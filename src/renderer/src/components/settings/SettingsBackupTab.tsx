/**
 * 设置页 · 备份 / 恢复标签页。
 */
import { useState } from 'react'
import type { BackupPreview } from '@core/types'
import { Icon } from '../Icon'
import { formatBackupTime, formatBytes } from './SettingsShared'

export default function SettingsBackupTab(): React.JSX.Element {
  const [backupBusy, setBackupBusy] = useState<'create' | 'inspect' | 'restore' | null>(null)
  const [backupPreview, setBackupPreview] = useState<BackupPreview | null>(null)
  const [backupConfirm, setBackupConfirm] = useState(false)
  const [backupNotice, setBackupNotice] = useState<{ ok: boolean; text: string } | null>(null)

  const resetBackupPreview = (): void => {
    if (backupBusy) return
    setBackupPreview(null)
    setBackupConfirm(false)
  }

  const createBackupNow = async (): Promise<void> => {
    setBackupBusy('create')
    setBackupNotice(null)
    try {
      const result = await window.api.backup.create()
      if (result.canceled) return
      if (result.error) {
        setBackupNotice({ ok: false, text: `备份失败：${result.error}` })
        return
      }
      setBackupNotice({
        ok: true,
        text: `备份完成：${result.path}（${result.fileCount ?? 0} 个文件，${formatBytes(result.bytes ?? 0)}）`
      })
    } catch (error) {
      setBackupNotice({
        ok: false,
        text: `备份失败：${error instanceof Error ? error.message : String(error)}`
      })
    } finally {
      setBackupBusy(null)
    }
  }

  const inspectBackupNow = async (): Promise<void> => {
    setBackupBusy('inspect')
    setBackupNotice(null)
    setBackupPreview(null)
    setBackupConfirm(false)
    try {
      const result = await window.api.backup.inspect()
      if (result.canceled) return
      if (result.error || !result.preview) {
        setBackupNotice({ ok: false, text: `无法读取备份：${result.error ?? '未知原因'}` })
        return
      }
      setBackupPreview(result.preview)
    } catch (error) {
      setBackupNotice({
        ok: false,
        text: `无法读取备份：${error instanceof Error ? error.message : String(error)}`
      })
    } finally {
      setBackupBusy(null)
    }
  }

  const restoreBackupNow = async (): Promise<void> => {
    if (!backupPreview) return
    setBackupBusy('restore')
    setBackupNotice(null)
    try {
      const outcome = await window.api.backup.restore(backupPreview.path)
      if (!outcome.ok || !outcome.result) {
        setBackupNotice({ ok: false, text: `恢复失败：${outcome.error ?? '未知原因'}` })
        setBackupConfirm(false)
        return
      }
      const result = outcome.result
      setBackupPreview(null)
      setBackupConfirm(false)
      setBackupNotice({
        ok: true,
        text: result.migratedFrom
          ? `恢复完成（数据从 v${result.migratedFrom} 迁移到当前版本），正在重新载入…`
          : '恢复完成，正在重新载入…'
      })
      window.setTimeout(() => window.location.reload(), 900)
    } catch (error) {
      setBackupNotice({
        ok: false,
        text: `恢复失败：${error instanceof Error ? error.message : String(error)}`
      })
      setBackupConfirm(false)
    } finally {
      setBackupBusy(null)
    }
  }

  const preview = backupPreview
  return (
    <section className="settings-section" id="settings-sec-backup">
      <h3 className="settings-section__title">
        <Icon name="upload" size={13} />
        备份 / 恢复
      </h3>
      <p className="field__hint">
        备份是一个 .zip：数据库一致性快照（VACUUM INTO）、书文件、封面，以及列出
        schemaVersion / appVersion / deviceId / createdAt 和逐文件 sha256 的 manifest.json。
        不包含 API Key、朗读缓存和日志；可以存到 OneDrive 这类网盘目录。
      </p>
      <div className="modal__actions">
        <button className="btn" onClick={() => void createBackupNow()} disabled={backupBusy !== null}>
          {backupBusy === 'create' ? '正在备份…' : '新建备份'}
        </button>
        <button
          className="btn btn--primary"
          onClick={() => void inspectBackupNow()}
          disabled={backupBusy !== null}
        >
          {backupBusy === 'inspect' ? '读取中…' : '从备份恢复…'}
        </button>
      </div>
      <p className="field__hint">
        恢复会覆盖当前书库、阅读进度与设置。确认前会先预览备份内容，并在恢复前把当前数据库
        另存一份安全快照（数据目录下 <code>backups/</code>）。
      </p>

      {backupNotice && (
        <div
          className={`notice ${backupNotice.ok ? 'notice--ok' : 'notice--bad'}`}
          role="status"
          aria-live="polite"
        >
          {backupNotice.text}
        </div>
      )}

      {preview && (
        <div className="backup-preview">
          <div className="backup-preview__head">
            <span className="backup-preview__title">备份预览</span>
            <button
              className="btn btn--ghost btn--small"
              onClick={resetBackupPreview}
              disabled={backupBusy !== null}
            >
              关闭预览
            </button>
          </div>
          <dl className="backup-preview__meta">
            <div>
              <dt>备份时间</dt>
              <dd>{formatBackupTime(preview.manifest.createdAt)}</dd>
            </div>
            <div>
              <dt>Glide 版本</dt>
              <dd>{preview.manifest.appVersion || '未知'}</dd>
            </div>
            <div>
              <dt>数据版本</dt>
              <dd>v{preview.manifest.schemaVersion}</dd>
            </div>
            <div>
              <dt>书 / 封面</dt>
              <dd>
                {preview.bookCount} 本 / {preview.coverCount} 张
              </dd>
            </div>
            <div>
              <dt>书文件大小</dt>
              <dd>{formatBytes(preview.libraryBytes)}</dd>
            </div>
            <div>
              <dt>备份文件大小</dt>
              <dd>{formatBytes(preview.bytes)}</dd>
            </div>
            <div className="backup-preview__wide">
              <dt>文件</dt>
              <dd className="backup-preview__path" title={preview.path}>
                {preview.path}
              </dd>
            </div>
          </dl>
          {preview.warnings.map((warning) => (
            <p className="field__hint" key={warning}>
              {warning}
            </p>
          ))}

          {!backupConfirm ? (
            <div className="modal__actions">
              <button
                className="btn btn--primary"
                onClick={() => setBackupConfirm(true)}
                disabled={backupBusy !== null}
              >
                恢复这个备份
              </button>
            </div>
          ) : (
            <div className="settings-unsaved" role="alert">
              <span className="settings-unsaved__text">
                确认覆盖当前书库、阅读进度与设置？此操作无法撤销（当前数据库会先另存快照）。
              </span>
              <div className="settings-unsaved__actions">
                <button
                  className="btn btn--ghost btn--small"
                  onClick={() => setBackupConfirm(false)}
                  disabled={backupBusy !== null}
                >
                  取消
                </button>
                <button
                  className="btn btn--small"
                  onClick={() => void restoreBackupNow()}
                  disabled={backupBusy !== null}
                >
                  {backupBusy === 'restore' ? '正在恢复…' : '确认恢复'}
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  )
}
