/**
 * 弹窗焦点陷阱（Focus Trap）与关闭回焦。
 *
 * 在 App / CompanionWindow 顶层挂载一次即可覆盖全部 `[role="dialog"][aria-modal="true"]` 弹窗：
 * - 弹窗出现时记住打开前获得焦点的触发元素，若焦点不在弹窗内则自动移入首个可聚焦控件；
 * - 弹窗打开期间拦截 `Tab` / `Shift + Tab`，把焦点循环限制在最顶层弹窗内部，不穿透到底层页面；
 * - 弹窗卸载后自动把焦点归还给原触发元素（若仍在 DOM 中且可见）。
 */

import { useEffect } from 'react'

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'area[href]',
  'button:not([disabled]):not([tabindex="-1"])',
  'input:not([disabled]):not([type="hidden"]):not([tabindex="-1"])',
  'select:not([disabled]):not([tabindex="-1"])',
  'textarea:not([disabled]):not([tabindex="-1"])',
  '[tabindex]:not([tabindex="-1"])',
  '[contenteditable="true"]'
].join(', ')

function isVisibleFocusable(el: HTMLElement): boolean {
  if (el.hasAttribute('disabled') || el.getAttribute('aria-hidden') === 'true') return false
  if (el.offsetParent === null && getComputedStyle(el).position !== 'fixed') return false
  return true
}

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    isVisibleFocusable
  )
}

function getTopmostModal(): HTMLElement | null {
  const dialogs = Array.from(
    document.querySelectorAll<HTMLElement>('[role="dialog"][aria-modal="true"]')
  )
  for (let i = dialogs.length - 1; i >= 0; i -= 1) {
    const dialog = dialogs[i]
    if (!dialog.closest('.is-closing')) return dialog
  }
  return dialogs[dialogs.length - 1] ?? null
}

export function useModalFocusTrap(): void {
  useEffect(() => {
    const tracked = new Map<HTMLElement, HTMLElement | null>()
    const stack: HTMLElement[] = []

    const syncDialogs = (): void => {
      const currentDialogs = new Set(
        Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"][aria-modal="true"]'))
      )

      // 1. 清理已卸载的弹窗，并回焦给最近打开前的触发元素
      let restoreTarget: HTMLElement | null = null
      for (let i = stack.length - 1; i >= 0; i -= 1) {
        const dialog = stack[i]
        if (!currentDialogs.has(dialog)) {
          stack.splice(i, 1)
          const saved = tracked.get(dialog) ?? null
          tracked.delete(dialog)
          if (!restoreTarget && saved) restoreTarget = saved
        }
      }

      // 2. 登记新挂载的弹窗
      let addedDialog: HTMLElement | null = null
      for (const dialog of currentDialogs) {
        if (!tracked.has(dialog)) {
          const active =
            document.activeElement instanceof HTMLElement ? document.activeElement : null
          tracked.set(dialog, active)
          stack.push(dialog)
          addedDialog = dialog
        }
      }

      if (addedDialog) {
        const dialogToFocus = addedDialog
        window.requestAnimationFrame(() => {
          if (!dialogToFocus.isConnected) return
          const active = document.activeElement
          if (active && dialogToFocus.contains(active)) return
          const focusables = getFocusableElements(dialogToFocus)
          if (focusables.length > 0) {
            focusables[0].focus({ preventScroll: true })
          } else {
            if (!dialogToFocus.hasAttribute('tabindex')) {
              dialogToFocus.setAttribute('tabindex', '-1')
            }
            dialogToFocus.focus({ preventScroll: true })
          }
        })
      } else if (restoreTarget && stack.length === 0) {
        const target = restoreTarget
        window.requestAnimationFrame(() => {
          if (target.isConnected && isVisibleFocusable(target)) {
            try {
              target.focus({ preventScroll: true })
            } catch {
              // 忽略不可聚焦节点
            }
          }
        })
      }
    }

    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Tab') return
      const dialog = getTopmostModal()
      if (!dialog) return

      const focusables = getFocusableElements(dialog)
      if (focusables.length === 0) {
        event.preventDefault()
        return
      }

      const first = focusables[0]
      const last = focusables[focusables.length - 1]
      const active = document.activeElement as HTMLElement | null

      if (event.shiftKey) {
        if (!active || active === first || !dialog.contains(active)) {
          event.preventDefault()
          last.focus()
        }
      } else {
        if (!active || active === last || !dialog.contains(active)) {
          event.preventDefault()
          first.focus()
        }
      }
    }

    const observer = new MutationObserver(syncDialogs)
    observer.observe(document.body, { childList: true, subtree: true })
    window.addEventListener('keydown', onKeyDown, true)
    syncDialogs()

    return () => {
      observer.disconnect()
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [])
}
