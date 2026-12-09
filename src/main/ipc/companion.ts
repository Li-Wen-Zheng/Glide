import { ipcMain } from 'electron'
import type {
  CompanionAction,
  CompanionCommand,
  CompanionDockSide,
  CompanionOpenOptions,
  CompanionPayload,
  CompanionResizeDir
} from '@core/types'
import {
  closeCompanion,
  endCompanionDragOut,
  endCompanionWindowDrag,
  endCompanionWindowResize,
  forwardCompanionAction,
  forwardCompanionCommand,
  getCompanionSnapshot,
  openCompanion,
  setCompanionDockSide,
  setCompanionPinnedToScreen,
  startCompanionDragOut,
  startCompanionWindowDrag,
  startCompanionWindowResize,
  stepCompanionDragOut,
  stepCompanionWindowDrag,
  stepCompanionWindowResize,
  syncCompanionPayload
} from '../services/companion'

export function registerCompanionIpc(): void {
  ipcMain.handle(
    'companion:open',
    (_e, payload: CompanionPayload, options?: CompanionOpenOptions) =>
      openCompanion(payload, options)
  )
  ipcMain.handle('companion:sync', (_e, payload: CompanionPayload) => {
    syncCompanionPayload(payload)
  })
  ipcMain.handle('companion:close', () => {
    closeCompanion()
  })
  ipcMain.handle('companion:get-snapshot', () => getCompanionSnapshot())
  ipcMain.handle('companion:set-dock-side', (_e, side: CompanionDockSide) =>
    setCompanionDockSide(side)
  )
  ipcMain.handle('companion:set-pinned-to-screen', (_e, pinned: boolean) =>
    setCompanionPinnedToScreen(Boolean(pinned))
  )

  ipcMain.handle(
    'companion:drag-out-start',
    (
      _e,
      payload: CompanionPayload,
      anchor: { offsetX: number; offsetY: number; width: number; height: number }
    ) => {
      startCompanionDragOut(payload, anchor)
    }
  )
  ipcMain.on('companion:drag-out-step', () => {
    stepCompanionDragOut()
  })
  ipcMain.handle('companion:drag-out-end', (_e, commit: boolean) =>
    endCompanionDragOut(Boolean(commit))
  )

  ipcMain.handle('companion:window-drag-start', () => {
    startCompanionWindowDrag()
  })
  ipcMain.on('companion:window-drag-step', () => {
    stepCompanionWindowDrag()
  })
  ipcMain.handle('companion:window-drag-end', () => endCompanionWindowDrag())

  ipcMain.handle('companion:window-resize-start', (_e, dir: CompanionResizeDir) => {
    startCompanionWindowResize(dir)
  })
  ipcMain.on('companion:window-resize-step', () => {
    stepCompanionWindowResize()
  })
  ipcMain.handle('companion:window-resize-end', () => endCompanionWindowResize())

  ipcMain.on('companion:action', (_e, action: CompanionAction) => {
    forwardCompanionAction(action)
  })
  ipcMain.on('companion:command', (_e, command: CompanionCommand) => {
    forwardCompanionCommand(command)
  })
}
