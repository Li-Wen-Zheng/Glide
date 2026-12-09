/**
 * 设置页 · 关于（版本、检查更新、导出脱敏诊断日志包、项目链接）标签页。
 */
import { useEffect, useState } from 'react'
import type { AppInfo, AppUpdateCheckResult } from '@core/types'
import type { Shell } from '../../platform'
import { Icon } from '../Icon'
import { formatBackupTime, formatBytes } from './SettingsShared'

interface SettingsAboutTabProps {
  shell: Shell
}

const GITHUB_URL = 'https://github.com/Li-Wen-Zheng/Glide'
const HOMEPAGE_URL = 'https://li-wen-zheng.github.io/glide-site/'
const ISSUES_URL = 'https://github.com/Li-Wen-Zheng/Glide/issues'

export default function SettingsAboutTab({ shell }: SettingsAboutTabProps): React.JSX.Element {
  const [info, setInfo] = useState<AppInfo | null>(null)
  const [checkingUpdate, setCheckingUpdate] = useState(false)
  const [updateResult, setUpdateResult] = useState<AppUpdateCheckResult | null>(null)
  const [exportingDiag, setExportingDiag] = useState(false)
  const [diagNotice, setDiagNotice] = useState<{ ok: boolean; text: string } | null>(null)

  useEffect(() => {
    void window.api.app
      .getInfo()
      .then(setInfo)
      .catch(() => {})
  }, [])

  const checkUpdateNow = async (): Promise<void> => {
    setCheckingUpdate(true)
    setUpdateResult(null)
    try {
      const res = await window.api.app.checkUpdate()
      setUpdateResult(res)
    } catch (error) {
      setUpdateResult({
        ok: false,
        currentVersion: info?.version ?? '',
        error: error instanceof Error ? error.message : String(error)
      })
    } finally {
      setCheckingUpdate(false)
    }
  }

  const exportDiagnosticsNow = async (): Promise<void> => {
    setExportingDiag(true)
    setDiagNotice(null)
    try {
      const res = await window.api.app.exportDiagnostics()
      if (res.canceled) return
      if (res.error) {
        setDiagNotice({ ok: false, text: `导出失败：${res.error}` })
        return
      }
      setDiagNotice({
        ok: true,
        text: `已导出脱敏诊断包：${res.path}（${formatBytes(res.bytes ?? 0)}）`
      })
    } catch (error) {
      setDiagNotice({
        ok: false,
        text: `导出失败：${error instanceof Error ? error.message : String(error)}`
      })
    } finally {
      setExportingDiag(false)
    }
  }

  const openUrl = (url: string): void => {
    void window.api.app.openExternal(url)
  }

  return (
    <>
      <section className="settings-section" id="settings-sec-about-version">
        <h3 className="settings-section__title">
          <Icon name="info" size={13} />
          版本与更新
        </h3>
        <div className="about-card">
          <div className="about-card__head">
            <div>
              <div className="about-card__title">通阅溯源 · Glide</div>
              <div className="about-card__subtitle">
                本地优先的开源英文精读阅读器（MIT 许可）
              </div>
            </div>
            <span className="about-card__version">v{info?.version || '…'}</span>
          </div>

          {shell === 'electron' && info && (
            <dl className="about-card__meta">
              <div>
                <dt>Electron</dt>
                <dd>{info.electron || '—'}</dd>
              </div>
              <div>
                <dt>Chromium</dt>
                <dd>{info.chromium || '—'}</dd>
              </div>
              <div>
                <dt>Node.js</dt>
                <dd>{info.node || '—'}</dd>
              </div>
              <div>
                <dt>平台</dt>
                <dd>{info.platform || '—'}</dd>
              </div>
            </dl>
          )}

          <div className="modal__actions">
            {shell === 'electron' && (
              <button
                type="button"
                className="btn btn--primary btn--small"
                disabled={checkingUpdate}
                onClick={() => void checkUpdateNow()}
              >
                {checkingUpdate ? '正在检查更新…' : '检查更新'}
              </button>
            )}
            <button
              type="button"
              className="btn btn--ghost btn--small"
              onClick={() => openUrl(HOMEPAGE_URL)}
            >
              产品官网
            </button>
            <button
              type="button"
              className="btn btn--ghost btn--small"
              onClick={() => openUrl(GITHUB_URL)}
            >
              GitHub 仓库
            </button>
            <button
              type="button"
              className="btn btn--ghost btn--small"
              onClick={() => openUrl(ISSUES_URL)}
            >
              问题反馈
            </button>
          </div>

          {updateResult && (
            <div
              className={`notice ${
                !updateResult.ok
                  ? 'notice--bad'
                  : updateResult.hasUpdate
                    ? 'notice--warn'
                    : 'notice--ok'
              }`}
              role="status"
              aria-live="polite"
            >
              {!updateResult.ok ? (
                <span>{updateResult.error ?? '检查更新失败'}</span>
              ) : updateResult.hasUpdate ? (
                <div className="about-update">
                  <div className="about-update__row">
                    <span>
                      发现新版本 <strong>v{updateResult.latestVersion}</strong>
                      {updateResult.publishedAt
                        ? `（发布于 ${formatBackupTime(updateResult.publishedAt)}）`
                        : ''}
                    </span>
                    {updateResult.releaseUrl && (
                      <button
                        type="button"
                        className="btn btn--primary btn--small"
                        onClick={() => openUrl(updateResult.releaseUrl!)}
                      >
                        前往下载
                      </button>
                    )}
                  </div>
                  {updateResult.releaseNotes && (
                    <pre className="about-update__notes">{updateResult.releaseNotes}</pre>
                  )}
                </div>
              ) : (
                <span>当前 v{updateResult.currentVersion} 已是最新版本。</span>
              )}
            </div>
          )}
        </div>
      </section>

      {shell === 'electron' && (
        <section className="settings-section" id="settings-sec-about-diag">
          <h3 className="settings-section__title">
            <Icon name="folder" size={13} />
            诊断与排障
          </h3>
          <p className="field__hint">
            反馈闪退、渲染异常或排版问题时，可一键导出诊断压缩包（仅包含运行环境摘要、屏幕缩放信息与{' '}
            <code>main.log</code>，绝不包含 API Key、图书原文件或个人笔记）。
          </p>
          <div className="modal__actions">
            <button
              type="button"
              className="btn btn--small"
              disabled={exportingDiag}
              onClick={() => void exportDiagnosticsNow()}
            >
              {exportingDiag ? '正在打包…' : '导出诊断日志包'}
            </button>
            <button
              type="button"
              className="btn btn--ghost btn--small"
              onClick={() => void window.api.app.openLogsDir()}
            >
              打开日志目录
            </button>
            <button
              type="button"
              className="btn btn--ghost btn--small"
              onClick={() => void window.api.app.openDataDir()}
            >
              打开数据目录
            </button>
          </div>
          {diagNotice && (
            <div
              className={`notice ${diagNotice.ok ? 'notice--ok' : 'notice--bad'}`}
              role="status"
              aria-live="polite"
            >
              {diagNotice.text}
            </div>
          )}
        </section>
      )}
    </>
  )
}
