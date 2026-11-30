/**
 * 主进程日志（electron-log）。
 *
 * 为什么加：docs/10 的"已知短板"第一条就是"没有崩溃日志：渲染进程出错只在控制台，
 * 用户拿到的是白屏"。日志落在 Electron 的 logs 目录（Windows 是
 * %APPDATA%\AYreader\logs\main.log，设置页的"诊断日志"里能看到路径）。
 *
 * 只做三件事：写盘、轮转（5MB 一份）、把主进程的未捕获异常接住。
 * 渲染进程的错误由 debug-log.ts 通过 `app:log-error` 转发过来，不在这里监听窗口事件。
 */
import { app } from 'electron'
import log from 'electron-log/main'

/** 单份日志上限；electron-log 会自己轮转成 main.old.log */
const MAX_SIZE = 5 * 1024 * 1024

export function initLogger(): void {
  log.transports.file.level = 'info'
  log.transports.file.maxSize = MAX_SIZE
  log.transports.file.format = '[{y}-{m}-{d} {h}:{i}:{s}.{ms}] [{level}] {text}'
  // 主进程的 uncaughtException / unhandledRejection 一并落盘，弹窗关掉（桌面阅读器不该被弹窗打断）
  log.errorHandler.startCatching({ showDialog: false })
  log.info('app starting', {
    version: app.getVersion(),
    electron: process.versions.electron,
    platform: process.platform
  })
}

export default log
