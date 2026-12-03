import { createContext, Fragment, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { ComponentProps, ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { CheckCircle2, CircleAlert, Info, LoaderCircle, X } from 'lucide-react'
import { notify, type Notification } from '../../stores/notifications'
import { Button } from './button'

const NotificationContext = createContext<{ register: (element: HTMLElement) => () => void; remoteSlot: HTMLDivElement | null } | null>(null)

// 模态内注册同一个通知层，保留 Radix 的焦点约束与辅助技术可见性。
export function NotificationMount() {
  const element = useRef<HTMLDivElement>(null)
  const register = useContext(NotificationContext)?.register
  useLayoutEffect(() => { if (element.current && register) return register(element.current) }, [register])
  return <div ref={element} className="notification-mount" />
}

export function NotificationPortal({ children }: { children: ReactNode }) {
  const slot = useContext(NotificationContext)?.remoteSlot
  return slot ? createPortal(children, slot) : null
}

export function NotificationProvider({ children }: { children: ReactNode }) {
  const [targets, setTargets] = useState<HTMLElement[]>([])
  const [remoteSlot, setRemoteSlot] = useState<HTMLDivElement | null>(null)
  const register = useCallback((element: HTMLElement) => {
    setTargets((previous) => [...previous, element])
    return () => setTargets((previous) => previous.filter((target) => target !== element))
  }, [])
  return <NotificationContext value={{ register, remoteSlot: targets.length ? null : remoteSlot }}>{children}{createPortal(<NotificationViewport onRemoteSlot={setRemoteSlot} />, targets.at(-1) ?? document.body)}</NotificationContext>
}

function NotificationViewport({ onRemoteSlot }: { onRemoteSlot: (element: HTMLDivElement | null) => void }) {
  const entries = useSyncExternalStore(notify.subscribe, notify.snapshot)
  const root = useRef<HTMLDivElement>(null)
  const [paused] = useState(() => new Set<string>())
  const [visible] = useState(() => new Set<string>())
  useLayoutEffect(() => {
    // 原生顶层避免被弹窗的 transform / overflow 裁切，不改变焦点。
    // 两层弹窗同时关闭时，注册状态更新前的挂载点可能已经脱离文档。
    if (root.current?.isConnected) root.current.showPopover()
  }, [])
  useEffect(() => {
    let previous = performance.now()
    const advance = () => {
      const now = performance.now()
      if (!document.hidden) {
        const suspended = new Set(paused)
        for (const entry of notify.snapshot().slice(0, 3)) if (!visible.has(entry.id)) suspended.add(entry.id)
        notify.advance(now - previous, suspended)
      }
      previous = now
    }
    const visibility = () => { previous = performance.now() }
    const timer = window.setInterval(advance, 100)
    document.addEventListener('visibilitychange', visibility)
    window.addEventListener('folio:unauthenticated', notify.clear)
    window.addEventListener('folio:workspace-changed', notify.clear)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', visibility)
      window.removeEventListener('folio:unauthenticated', notify.clear)
      window.removeEventListener('folio:workspace-changed', notify.clear)
    }
  }, [paused, visible])
  return <div ref={root} popover="manual" className="notification-stack" role="region" aria-label="通知" onKeyDown={(event) => { if (event.key === 'Escape') event.stopPropagation() }}>
    <div ref={onRemoteSlot} className="notification-remote-slot" />
    <NotificationList key={notify.generation()} entries={entries.slice(0, 3)} getKey={entry => entry.id} limit={3}>
      {(entry, open, onExited) => <NotificationCard entry={entry} paused={paused} visible={visible} open={open} onExited={onExited} />}
    </NotificationList>
    {entries.length > 3 && <Button className="notification-more" onClick={notify.next}>还有 {entries.length - 3} 条通知，点击查看</Button>}
  </div>
}

// 展示队列即时更新。退出中的卡片仅保留外观，不能接收输入或再次执行操作。
export function NotificationList<T>({ entries, getKey, limit = Infinity, children }: { entries: readonly T[]; getKey: (entry: T) => string; limit?: number; children: (entry: T, open: boolean, onExited: () => void) => ReactNode }) {
  const [previous, setPrevious] = useState(entries)
  const [cards, setCards] = useState(entries)
  const active = new Set(entries.map(getKey))
  const merge = (current: readonly T[]) => {
    let slots = Math.max(0, limit - current.length)
    const mounted = new Set(current.map(getKey))
    const next = entries.filter(entry => mounted.has(getKey(entry)) || slots-- > 0)
    current.forEach((card, index) => { if (!active.has(getKey(card))) next.splice(index, 0, card) })
    return next
  }
  if (previous !== entries) { setPrevious(entries); setCards(merge(cards)) }
  return cards.map(card => {
    const key = getKey(card)
    return <Fragment key={key}>{children(card, active.has(key), () => setCards(current => merge(current.filter(item => getKey(item) !== key))))}</Fragment>
  })
}

type ExitProps = { open: boolean; onExited: () => void }

export function NotificationFrame({ open, onExited, ...props }: ComponentProps<'article'> & ExitProps) {
  const node = useRef<HTMLElement>(null)
  const finished = useRef(onExited)
  useLayoutEffect(() => { finished.current = onExited }, [onExited])
  useLayoutEffect(() => {
    if (open || !node.current) return
    const exit = node.current.getAnimations().find(animation => animation instanceof CSSAnimation && animation.animationName === 'motion-fade-out')
    if (!exit) { finished.current(); return }
    let current = true
    const remove = () => { if (current) finished.current() }
    void exit.finished.then(remove, remove)
    return () => { current = false }
  }, [open])
  return <article {...props} ref={node} data-state={open ? 'open' : 'closed'} inert={!open} />
}

function NotificationCard({ entry, paused, visible, open, onExited }: { entry: Notification; paused: Set<string>; visible: Set<string> } & ExitProps) {
  const hovered = useRef(false), focused = useRef(false)
  const Icon = { success: CheckCircle2, info: Info, error: CircleAlert, loading: LoaderCircle }[entry.kind]
  const actionLock = useRef(false)
  const [busy, setBusy] = useState(false)
  const onPause = (value: boolean) => { if (value) paused.add(entry.id); else paused.delete(entry.id) }
  useLayoutEffect(() => {
    if (!open) return
    visible.add(entry.id)
    return () => { visible.delete(entry.id); paused.delete(entry.id); hovered.current = false; focused.current = false }
  }, [entry.id, open, paused, visible])
  const progress = entry.progress === undefined ? undefined : Math.min(100, Math.max(0, entry.progress))
  return <NotificationFrame open={open} onExited={onExited} className={`notification-card notification-${entry.kind}`} aria-label="操作通知"
    onMouseEnter={() => { hovered.current = true; onPause(true) }} onMouseLeave={() => { hovered.current = false; onPause(focused.current) }}
    onFocusCapture={() => { focused.current = true; onPause(true) }} onBlurCapture={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) { focused.current = false; onPause(hovered.current) } }}>
    <Icon className="notification-icon" size={18} aria-hidden="true" />
    <div className="notification-content"><div role={entry.kind === 'error' ? 'alert' : 'status'} aria-atomic="true"><strong>{entry.message}</strong>{entry.description && <p>{entry.description}</p>}</div>
      {entry.action && <Button disabled={busy} onClick={async () => {
        if (actionLock.current) return
        actionLock.current = true; setBusy(true)
        try { await entry.action!.onClick(); notify.dismiss(entry.id) }
        catch (error) { notify.error(error instanceof Error ? error.message : '操作失败，请重试', { id: entry.id, action: entry.action }) }
        finally { actionLock.current = false; setBusy(false) }
      }}>{busy ? '正在处理…' : entry.action.label}</Button>}
      {entry.kind === 'loading' && progress !== undefined && <small>{Math.round(progress)}%</small>}
    </div>
    <Button size="icon" aria-label="关闭通知" disabled={busy} onClick={() => notify.dismiss(entry.id)}><X size={15} /></Button>
    {entry.kind === 'loading' ? progress !== undefined && <div className="notification-progress" role="progressbar" aria-label="任务进度" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress)}><span style={{ width: `${progress}%` }} /></div> : entry.duration > 0 && <div className="notification-progress notification-countdown" aria-hidden="true"><span style={{ width: `${entry.remaining / entry.duration * 100}%` }} /></div>}
  </NotificationFrame>
}
