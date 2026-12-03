import { useRef, useState } from 'react'
import type { ComponentProps, ReactNode } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { NotificationMount } from './notifications'

// 部分窗口由快捷键/文件菜单打开，没有 Radix Trigger；显式保留并恢复原焦点。
function previousFocusTarget() {
  const active = document.activeElement instanceof HTMLElement ? document.activeElement : null
  const ids = active?.closest('[role="menu"]')?.getAttribute('aria-labelledby')?.split(/\s+/) ?? []
  for (const id of ids) {
    const trigger = document.getElementById(id)
    if (trigger instanceof HTMLElement && trigger.getAttribute('aria-haspopup') === 'menu') return trigger
  }
  return active
}

// 关闭时保留最后一次打开的内容；快照随 Radix Content 一起卸载。
export function DialogExitSnapshot({ open, children }: { open: boolean; children: ReactNode }) {
  const [previous, setPrevious] = useState(children)
  if (open && previous !== children) setPrevious(children)
  return open ? children : previous
}

export function DialogContent({ onOpenAutoFocus, onCloseAutoFocus, onEscapeKeyDown, children, ...props }: ComponentProps<typeof Dialog.Content>) {
  // 在子输入框的 React autoFocus 生效前捕获；Scope 的打开回调可能已经太晚。
  const previous = useRef<HTMLElement | null>(previousFocusTarget())
  return <Dialog.Content {...props} onEscapeKeyDown={(event) => {
    if (event.target instanceof Element && event.target.closest('.notification-stack')) { event.preventDefault(); return }
    onEscapeKeyDown?.(event)
  }} onOpenAutoFocus={(event) => {
    onOpenAutoFocus?.(event)
  }} onCloseAutoFocus={(event) => {
    onCloseAutoFocus?.(event)
    if (event.defaultPrevented) return
    event.preventDefault()
    const target = previous.current
    const active = document.activeElement
    const activeDialog = active?.closest('[role="dialog"]')
    // 不抢新窗口或编辑器的焦点；上层关闭后，下层焦点约束可能已先将焦点放到默认控件。
    if (active !== document.body && (!activeDialog || activeDialog !== target?.closest('[role="dialog"]'))) return
    if (target && target !== document.body && target.isConnected && !target.matches(':disabled') && !target.closest('[inert]')) target.focus({ preventScroll: true })
    else document.getElementById('explorer-toggle')?.focus({ preventScroll: true })
  }}>{children}<NotificationMount /></Dialog.Content>
}
