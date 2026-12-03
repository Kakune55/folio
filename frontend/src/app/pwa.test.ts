import { afterEach, expect, it, vi } from 'vitest'
import { WorkspaceSessions } from '../sessions/workspace'
import { canApplyUpdate, watchWorkerUpdates } from './pwa'

afterEach(() => vi.unstubAllGlobals())

it('任何标签未保存、正在保存或尚未确认输入法候选时不应用更新', () => {
  const saved = { dirty: false, state: 'saved', pendingUploads: 0, locked: false } as const
  expect(canApplyUpdate([], false)).toBe(true)
  expect(canApplyUpdate([saved, saved], false)).toBe(true)
  expect(canApplyUpdate([saved, { ...saved, dirty: true }], false)).toBe(false)
  expect(canApplyUpdate([{ ...saved, state: 'saving' }], false)).toBe(false)
  expect(canApplyUpdate([{ ...saved, composing: true }], false)).toBe(false)
  expect(canApplyUpdate([saved], true)).toBe(false)
})

it('等待写入完成后请求激活，控制器切换前的新输入仍会推迟刷新', async () => {
  const document = Object.assign(new EventTarget(), { visibilityState: 'visible' })
  vi.stubGlobal('document', document)
  vi.stubGlobal('window', { setInterval, clearInterval })
  const waiting = { postMessage: vi.fn() }
  const update = vi.fn(async () => {})
  const workers = Object.assign(new EventTarget(), { controller: {} })
  const registration = Object.assign(new EventTarget(), { waiting, update })
  let complete!: (result: { revision: string }) => void
  const sessions = new WorkspaceSessions([{ path: '甲.md', source: '原文', mode: 'source' }],
    () => new Promise(resolve => { complete = resolve }))
  const reload = vi.fn()
  sessions.update('甲.md', '第一稿')
  const stop = watchWorkerUpdates(registration as unknown as ServiceWorkerRegistration, workers as unknown as ServiceWorkerContainer,
    () => canApplyUpdate(sessions.list(), sessions.hasPendingSaves()), sessions.subscribe, reload)
  try {
    document.visibilityState = 'hidden'
    document.dispatchEvent(new Event('visibilitychange'))
    await Promise.resolve()
    expect(waiting.postMessage).not.toHaveBeenCalled()

    document.visibilityState = 'visible'
    document.dispatchEvent(new Event('visibilitychange'))
    expect(update).toHaveBeenCalledOnce()
    const first = sessions.save('甲.md')
    await Promise.resolve()
    expect(waiting.postMessage).not.toHaveBeenCalled()
    complete({ revision: 'v1' })
    await first
    expect(waiting.postMessage).toHaveBeenCalledExactlyOnceWith('SKIP_WAITING')
    expect(reload).not.toHaveBeenCalled()

    sessions.update('甲.md', '第二稿')
    workers.controller = waiting
    workers.dispatchEvent(new Event('controllerchange'))
    await Promise.resolve()
    expect(reload).not.toHaveBeenCalled()
    const second = sessions.save('甲.md')
    complete({ revision: 'v2' })
    await second
    expect(reload).toHaveBeenCalledOnce()
  } finally { stop(); sessions.suspend() }
})
