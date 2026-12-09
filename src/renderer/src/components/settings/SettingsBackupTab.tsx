/**
 * 设置页 · 备份 / 恢复、自动定期备份与提醒、以及存储与缓存管理标签页。
 */
import { useCallback, useEffect, useState } from 'react'
import type {
  AppCacheTarget,
  AppStorageStats,
  AutoBackupConfig,
  BackupPreview
} from '@core/types'
import { DEFAULT_AUTO_BACKUP } from '@core/types'
import { clearCorpusCache, getCorpusCacheStats } from '../../lib/book-corpus'
import { Icon } from '../Icon'
import { formatBackupTime, formatBytes } from './SettingsShared'

const AUTO_INTERVAL_OPTIONS = [1, 3, 7, 14, 30] as const
const AUTO_KEEP_OPTIONS = [3, 5, 10] as const
const REMIND_OPTIONS = [
  { days: 0, label: '关闭提醒' },
  { days: 7, label: '超过 7 天' },
  { days: 14, label: '超过 14 天' },
  { days: 30, label: '超过 30 天' }
] as const

export default function SettingsBackupTab(): React.JSX.Element {
  const [backupBusy, setBackupBusy] = useState<'create' | 'inspect' | 'restore' | null>(null)
  const [backupPreview, setBackupPreview] = useState<BackupPreview | null>(null)
  const [backupConfirm, setBackupConfirm] = useState(false)
  const [backupNotice, setBackupNotice] = useState<{ ok: boolean; text: string } | null>(null)

  const [autoCfg, setAutoCfg] = useState<AutoBackupConfig>(DEFAULT_AUTO_BACKUP)
  const [autoBusy, setAutoBusy] = useState(false)
  const [autoNotice, setAutoNotice] = useState<{ ok: boolean; text: string } | null>(null)

  const [storage, setStorage] = useState<AppStorageStats | null>(null)
  const [corpusStats, setCorpusStats] = useState<{ count: number; bytes: number }>({
    count: 0,
    bytes: 0
  })
  const [clearingTarget, setClearingTarget] = useState<AppCacheTarget | 'corpus' | null>(null)
  const [storageNotice, setStorageNotice] = useState<string | null>(null)

  const refreshAll = useCallback(async () => {
    const [cfg, stats, corpus] = await Promise.all([
      window.api.backup.getAutoConfig().catch(() => DEFAULT_AUTO_BACKUP),
      window.api.app.getStorageStats().catch(() => null),
      getCorpusCacheStats().catch(() => ({ count: 0, bytes: 0 }))
    ])
    setAutoCfg(cfg)
    setStorage(stats)
    setCorpusStats(corpus)
  }, [])

  useEffect(() => {
    void refreshAll()
  }, [refreshAll])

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
      void refreshAll()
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

  const updateAutoCfg = async (patch: Partial<AutoBackupConfig>): Promise<void> => {
    setAutoNotice(null)
    const prev = autoCfg
    setAutoCfg({ ...prev, ...patch })
    try {
      const saved = await window.api.backup.saveAutoConfig(patch)
      setAutoCfg(saved)
    } catch (error) {
      setAutoCfg(prev)
      setAutoNotice({
        ok: false,
        text: `保存失败：${error instanceof Error ? error.message : String(error)}`
      })
    }
  }

  const pickAutoDirNow = async (): Promise<void> => {
    setAutoNotice(null)
    try {
      const picked = await window.api.backup.pickAutoDir()
      if (picked.canceled || !picked.dir) return
      setAutoCfg((cur) => ({ ...cur, dir: picked.dir! }))
    } catch (error) {
      setAutoNotice({
        ok: false,
        text: `选择目录失败：${error instanceof Error ? error.message : String(error)}`
      })
    }
  }

  const runAutoBackupNow = async (): Promise<void> => {
    setAutoBusy(true)
    setAutoNotice(null)
    try {
      const res = await window.api.backup.runAutoNow()
      if (!res.ok) {
        setAutoNotice({ ok: false, text: `自动备份失败：${res.error ?? '未知错误'}` })
        return
      }
      const prunedText = res.prunedCount ? `，已自动清理 ${res.prunedCount} 份旧快照` : ''
      setAutoNotice({
        ok: true,
        text: `已生成快照：${res.path}（${formatBytes(res.bytes ?? 0)}${prunedText}）`
      })
      void refreshAll()
    } catch (error) {
      setAutoNotice({
        ok: false,
        text: `自动备份失败：${error instanceof Error ? error.message : String(error)}`
      })
    } finally {
      setAutoBusy(false)
    }
  }

  const clearCacheNow = async (target: AppCacheTarget | 'corpus'): Promise<void> => {
    setClearingTarget(target)
    setStorageNotice(null)
    try {
      if (target === 'corpus') {
        await clearCorpusCache()
        setCorpusStats(await getCorpusCacheStats())
        setStorageNotice('已清理书内搜索语料缓存（下次搜索或查词时会自动按需重建）。')
      } else {
        const next = await window.api.app.clearCache(target)
        setStorage(next)
        const label =
          target === 'covers'
            ? '封面缩略图缓存'
            : target === 'tts'
              ? '朗读音频缓存'
              : '历史日志文件'
        setStorageNotice(`已清理${label}。`)
      }
    } catch (error) {
      setStorageNotice(`清理失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setClearingTarget(null)
    }
  }

  const preview = backupPreview
  const lastBackupText = autoCfg.lastBackupAt
    ? formatBackupTime(new Date(autoCfg.lastBackupAt).toISOString())
    : '尚未备份'

  return (
    <>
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
          <button
            className="btn"
            onClick={() => void createBackupNow()}
            disabled={backupBusy !== null}
          >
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

      <section className="settings-section" id="settings-sec-auto-backup">
        <h3 className="settings-section__title">
          <Icon name="clock" size={13} />
          自动定期备份与提醒
        </h3>
        <p className="field__hint">
          最近一次备份：<strong>{lastBackupText}</strong>。开启后在启动空闲时自动生成快照到指定目录，并自动轮转清理过期副本。
        </p>

        <div className="field">
          <span className="field__label">定时自动快照</span>
          <div className="settings-modifiers" role="group" aria-label="定时自动快照">
            {[true, false].map((enabled) => (
              <button
                key={String(enabled)}
                type="button"
                className={`btn btn--small${autoCfg.enabled === enabled ? ' is-active' : ''}`}
                aria-pressed={autoCfg.enabled === enabled}
                onClick={() => void updateAutoCfg({ enabled })}
              >
                {enabled ? '开' : '关'}
              </button>
            ))}
          </div>
        </div>

        <div className="field">
          <span className="field__label">自动备份目录</span>
          <div className="settings-dir-row">
            <code className="settings-dir-row__path" title={autoCfg.dir || '尚未选择目录'}>
              {autoCfg.dir || '尚未选择目录'}
            </code>
            <button
              type="button"
              className="btn btn--small"
              onClick={() => void pickAutoDirNow()}
            >
              选择目录…
            </button>
            {autoCfg.dir && (
              <button
                type="button"
                className="btn btn--ghost btn--small"
                onClick={() => void window.api.backup.openAutoDir()}
              >
                打开
              </button>
            )}
          </div>
        </div>

        <div className="field">
          <span className="field__label">备份频率</span>
          <div className="settings-modifiers" role="group" aria-label="自动备份频率">
            {AUTO_INTERVAL_OPTIONS.map((days) => (
              <button
                key={days}
                type="button"
                className={`btn btn--small${autoCfg.intervalDays === days ? ' is-active' : ''}`}
                aria-pressed={autoCfg.intervalDays === days}
                onClick={() => void updateAutoCfg({ intervalDays: days })}
              >
                每 {days} 天
              </button>
            ))}
          </div>
        </div>

        <div className="field">
          <span className="field__label">保留份数</span>
          <div className="settings-modifiers" role="group" aria-label="自动备份保留份数">
            {AUTO_KEEP_OPTIONS.map((count) => (
              <button
                key={count}
                type="button"
                className={`btn btn--small${autoCfg.keepCount === count ? ' is-active' : ''}`}
                aria-pressed={autoCfg.keepCount === count}
                onClick={() => void updateAutoCfg({ keepCount: count })}
              >
                保留 {count} 份
              </button>
            ))}
          </div>
        </div>

        <div className="field">
          <span className="field__label">未备份提醒</span>
          <div className="settings-modifiers" role="group" aria-label="未备份提醒">
            {REMIND_OPTIONS.map((item) => (
              <button
                key={item.days}
                type="button"
                className={`btn btn--small${autoCfg.remindDays === item.days ? ' is-active' : ''}`}
                aria-pressed={autoCfg.remindDays === item.days}
                onClick={() => void updateAutoCfg({ remindDays: item.days })}
              >
                {item.label}
              </button>
            ))}
          </div>
          <span className="field__hint">
            超出设定天数仍未备份时，书库顶部会显示一条柔和提醒，不影响阅读。
          </span>
        </div>

        <div className="modal__actions">
          <button
            type="button"
            className="btn btn--small"
            disabled={autoBusy || !autoCfg.dir}
            onClick={() => void runAutoBackupNow()}
          >
            {autoBusy ? '正在生成快照…' : '立即执行一次自动备份'}
          </button>
        </div>

        {autoNotice && (
          <div
            className={`notice ${autoNotice.ok ? 'notice--ok' : 'notice--bad'}`}
            role="status"
            aria-live="polite"
          >
            {autoNotice.text}
          </div>
        )}
      </section>

      <section className="settings-section" id="settings-sec-storage">
        <h3 className="settings-section__title">
          <Icon name="layers" size={13} />
          存储与缓存管理
        </h3>
        <p className="field__hint">
          所有书、笔记与进度均存放在本地数据目录；可重建缓存清理后不会丢失任何图书或复习记录。
        </p>

        <div className="storage-list">
          <div className="storage-row">
            <div className="storage-row__info">
              <span className="storage-row__name">数据库（进度、笔记、复习卡片）</span>
              <span className="storage-row__size">
                {storage ? formatBytes(storage.dbBytes) : '计算中…'}
              </span>
            </div>
          </div>
          <div className="storage-row">
            <div className="storage-row__info">
              <span className="storage-row__name">书库原文件与封面</span>
              <span className="storage-row__size">
                {storage ? formatBytes(storage.booksBytes + storage.coversBytes) : '计算中…'}
              </span>
            </div>
          </div>
          <div className="storage-row">
            <div className="storage-row__info">
              <span className="storage-row__name">书架封面缩略图缓存（可重建）</span>
              <span className="storage-row__size">
                {storage ? formatBytes(storage.coverCacheBytes) : '计算中…'}
              </span>
            </div>
            <button
              type="button"
              className="btn btn--ghost btn--small"
              disabled={clearingTarget !== null || !storage?.coverCacheBytes}
              onClick={() => void clearCacheNow('covers')}
            >
              {clearingTarget === 'covers' ? '清理中…' : '清理'}
            </button>
          </div>
          <div className="storage-row">
            <div className="storage-row__info">
              <span className="storage-row__name">朗读音频缓存（可重建）</span>
              <span className="storage-row__size">
                {storage ? formatBytes(storage.ttsCacheBytes) : '计算中…'}
              </span>
            </div>
            <button
              type="button"
              className="btn btn--ghost btn--small"
              disabled={clearingTarget !== null || !storage?.ttsCacheBytes}
              onClick={() => void clearCacheNow('tts')}
            >
              {clearingTarget === 'tts' ? '清理中…' : '清理'}
            </button>
          </div>
          <div className="storage-row">
            <div className="storage-row__info">
              <span className="storage-row__name">
                书内搜索语料缓存（{corpusStats.count} 本，可重建）
              </span>
              <span className="storage-row__size">{formatBytes(corpusStats.bytes)}</span>
            </div>
            <button
              type="button"
              className="btn btn--ghost btn--small"
              disabled={clearingTarget !== null || corpusStats.count === 0}
              onClick={() => void clearCacheNow('corpus')}
            >
              {clearingTarget === 'corpus' ? '清理中…' : '清理'}
            </button>
          </div>
          <div className="storage-row">
            <div className="storage-row__info">
              <span className="storage-row__name">运行日志（main.log）</span>
              <span className="storage-row__size">
                {storage ? formatBytes(storage.logsBytes) : '计算中…'}
              </span>
            </div>
            <button
              type="button"
              className="btn btn--ghost btn--small"
              disabled={clearingTarget !== null || !storage?.logsBytes}
              onClick={() => void clearCacheNow('logs')}
            >
              {clearingTarget === 'logs' ? '清理中…' : '清理'}
            </button>
          </div>
        </div>

        {storageNotice && (
          <div className="notice notice--ok" role="status" aria-live="polite">
            {storageNotice}
          </div>
        )}
      </section>
    </>
  )
}
