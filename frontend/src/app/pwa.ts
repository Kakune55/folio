import { workspace } from '../sessions/current'
import { uploadQueue } from '../sessions/uploads'
import type { Session } from '../sessions/workspace'

export function canApplyUpdate(sessions: readonly Pick<Session, 'dirty' | 'state' | 'composing' | 'compositionInterrupted' | 'pendingUploads' | 'locked'>[], pending: boolean) {
  return !pending && !sessions.some(session => session.dirty || session.state === 'saving' || session.composing || session.compositionInterrupted || session.pendingUploads || session.locked)
}

export function watchWorkerUpdates(
  registration: ServiceWorkerRegistration, workers: ServiceWorkerContainer,
  checkSafe: () => boolean, subscribe: (check: () => void) => () => void, reload: () => void,
) {
  let controller = workers.controller
  let reloadPending = false
  let activated: ServiceWorker | null = null
  let disposed = false
  const check = () => {
    if (disposed || !checkSafe()) return
    if (reloadPending) {
      reloadPending = false
      reload()
    } else if (registration.waiting && registration.waiting !== activated) {
      activated = registration.waiting
      activated.postMessage('SKIP_WAITING')
    }
  }
  // 同一次编辑会话操作可能连续发出多次通知，只在状态稳定后检查。
  const schedule = () => queueMicrotask(check)
  const unsubscribe = subscribe(schedule)
  const controllerChanged = () => {
    const next = workers.controller
    if (controller && next && next !== controller) reloadPending = true
    controller = next
    schedule()
  }
  let installing: ServiceWorker | null = null
  const watchInstalling = () => {
    installing?.removeEventListener('statechange', schedule)
    installing = registration.installing
    installing?.addEventListener('statechange', schedule)
    schedule()
  }
  const update = () => { void registration.update().catch(() => {}) }
  const visibilityChanged = () => {
    if (document.visibilityState === 'visible') update()
    schedule()
  }
  const timer = window.setInterval(update, 30 * 60 * 1000)
  document.addEventListener('visibilitychange', visibilityChanged)
  workers.addEventListener('controllerchange', controllerChanged)
  registration.addEventListener('updatefound', watchInstalling)
  watchInstalling()
  return () => {
    disposed = true
    window.clearInterval(timer)
    document.removeEventListener('visibilitychange', visibilityChanged)
    workers.removeEventListener('controllerchange', controllerChanged)
    registration.removeEventListener('updatefound', watchInstalling)
    installing?.removeEventListener('statechange', schedule)
    unsubscribe()
  }
}

export async function registerPWA() {
  if (!('serviceWorker' in navigator)) return
  const workers = navigator.serviceWorker
  if (!import.meta.env.PROD) {
    const registration = await workers.getRegistration('/')
    if (registration?.scope === `${location.origin}/`) await registration.unregister()
    return
  }
  const registration = await workers.register('/sw.js', { updateViaCache: 'none' })
  watchWorkerUpdates(registration, workers,
    () => canApplyUpdate(workspace.list(), workspace.hasPendingSaves() || uploadQueue.snapshot().length > 0),
    (check) => {
      const unsubscribeWorkspace = workspace.subscribe(check)
      const unsubscribeUploads = uploadQueue.subscribe(check)
      return () => { unsubscribeWorkspace(); unsubscribeUploads() }
    },
    () => location.reload(),
  )
}
