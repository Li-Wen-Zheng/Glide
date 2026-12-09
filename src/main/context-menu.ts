/**
 * 原生输入框 / 普通文本选区右键菜单。
 *
 * Electron 不会自动为 <input>/<textarea> 提供右键菜单；
 * 挂载后在设置页、笔记编辑、卡片编辑、AI 追问输入框中右键可正常使用撤销/剪切/复制/粘贴/全选。
 * 书页 iframe 与书库卡片已有自定义 contextmenu 且调用了 preventDefault()，
 * 不会触发这里的 webContents context-menu 事件，两者互不干扰。
 */

import { Menu, type BrowserWindow, type MenuItemConstructorOptions } from 'electron'

export function installContextMenu(win: BrowserWindow): void {
  win.webContents.on('context-menu', (_event, params) => {
    if (win.isDestroyed()) return
    const flags = params.editFlags
    const template: MenuItemConstructorOptions[] = []

    if (params.isEditable) {
      template.push(
        { label: '撤销', role: 'undo', enabled: flags.canUndo },
        { label: '重做', role: 'redo', enabled: flags.canRedo },
        { type: 'separator' },
        { label: '剪切', role: 'cut', enabled: flags.canCut },
        { label: '复制', role: 'copy', enabled: flags.canCopy },
        { label: '粘贴', role: 'paste', enabled: flags.canPaste },
        { label: '删除', role: 'delete', enabled: flags.canDelete },
        { type: 'separator' },
        { label: '全选', role: 'selectAll', enabled: flags.canSelectAll }
      )
    } else if (params.selectionText.trim().length > 0) {
      template.push({ label: '复制', role: 'copy', enabled: flags.canCopy })
    }

    if (template.length === 0) return
    Menu.buildFromTemplate(template).popup({ window: win })
  })
}
