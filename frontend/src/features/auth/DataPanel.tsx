import { useEffect, useRef, useState } from 'react'
import { ArrowDownToLine } from 'lucide-react'
import * as Dialog from '@radix-ui/react-dialog'
import { Button } from '../../components/ui/button'
import { DialogContent } from '../../components/ui/dialog-content'
import { api, workspaceArchiveURL, type Principal } from '../../services/api'
import { workspace } from '../../sessions/current'
import { eraseLocalDrafts } from '../../sessions/drafts'
import { notify } from '../../stores/notifications'
import { clearSavedTabs } from '../tabs/useTabRestore'

export function DataPanel({ principal }: { principal: Principal }) {
  const [exporting, setExporting] = useState(false)
  const [open, setOpen] = useState(false)
  const [password, setPassword] = useState(''), [error, setError] = useState('')
  const [phase, setPhase] = useState<'input' | 'verify' | 'wait' | 'erase' | 'cleanup'>('input')
  const [seconds, setSeconds] = useState(60)
  const flow = useRef<AbortController | null>(null)
  const timer = useRef<ReturnType<typeof setInterval> | undefined>(undefined)

  function stop() { clearInterval(timer.current); flow.current?.abort(); flow.current = null }
  useEffect(() => stop, [])

  function setDialog(next: boolean) {
    if (!next && phase === 'erase') return
    stop(); setOpen(next); setPassword(''); setError(''); setPhase('input')
  }

  async function download() {
    setExporting(true)
    try {
      await api.checkWorkspaceArchive()
      const anchor = document.createElement('a'); anchor.href = workspaceArchiveURL(); anchor.download = ''; anchor.click()
    } catch (error) { notify.error(error instanceof Error ? error.message : '导出失败，请重试。') }
    finally { setExporting(false) }
  }

  async function cleanup() {
    setPhase('erase'); setError(''); setPassword('')
    workspace.markErased()
    const result = await Promise.allSettled([
      eraseLocalDrafts(principal.workspaceId),
      Promise.resolve().then(() => clearSavedTabs(principal.id, principal.workspaceId)),
    ])
    if (result.every(item => item.status === 'fulfilled')) {
      window.location.replace('/')
    } else {
      setPhase('cleanup'); setError('服务器数据已抹除，但浏览器恢复稿或标签未清除，请检查浏览器存储权限后重试。')
    }
  }

  async function verify() {
    if (flow.current) return
    const controller = new AbortController()
    flow.current = controller
    setError(''); setPhase('verify')
    try {
      const { proof } = await api.verifyErase(password, controller.signal)
      if (controller.signal.aborted) return
      const deadline = performance.now() + 60_000
      setSeconds(60); setPhase('wait')
      timer.current = setInterval(() => {
        const left = Math.ceil((deadline - performance.now()) / 1000)
        if (left > 0) { setSeconds(left); return }
        if (controller.signal.aborted) return
        clearInterval(timer.current); setPhase('erase')
        void api.eraseWorkspace(password, proof).then(cleanup, error => {
          stop(); setPhase('input'); setPassword(''); setError(error instanceof Error ? error.message : '抹除失败，请重试。')
        })
      }, 250)
    } catch (error) {
      if (controller.signal.aborted) return
      stop(); setPhase('input'); setError(error instanceof Error ? error.message : '密码验证失败，请重试。')
    }
  }

  return <Dialog.Root open={open} onOpenChange={setDialog}>
    <section className="setting-panel" aria-labelledby="data-heading">
      <div className="setting-panel-heading"><h2 id="data-heading">数据</h2></div>
      <div className="setting-panel-content data-panel-content">
        <Button variant="outline" disabled={exporting} onClick={() => void download()}><ArrowDownToLine size={16} />{exporting ? '正在导出…' : '导出工作区'}</Button>
        <hr />
        <h3>危险操作</h3>
        <Dialog.Trigger asChild><Button variant="danger">抹除账号数据</Button></Dialog.Trigger>
      </div>
    </section>
    <Dialog.Portal><Dialog.Overlay className="dialog-overlay" />
      <DialogContent className="dialog-content" onInteractOutside={event => event.preventDefault()}>
        <Dialog.Title>抹除账号数据？</Dialog.Title>
        <Dialog.Description>将清空工作区、历史、回收站等全部数据，无法恢复。</Dialog.Description>
        <form onSubmit={event => { event.preventDefault(); if (phase === 'input') void verify(); else if (phase === 'cleanup') void cleanup() }}>
          <label htmlFor="erase-current-password">当前密码</label>
          <input id="erase-current-password" type="password" autoComplete="current-password" maxLength={1024} required={phase === 'input'} disabled={phase !== 'input'} value={password} onChange={event => setPassword(event.target.value)} />
          {error && <p className="form-error" role="alert">{error}</p>}
          <div className="dialog-actions">
            <Dialog.Close asChild><Button variant="outline" type="button" disabled={phase === 'erase'}>取消</Button></Dialog.Close>
            <Button variant="danger" type="submit" disabled={phase !== 'input' && phase !== 'cleanup'}>{phase === 'wait' ? `抹除（${seconds}s）` : '抹除'}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog.Portal>
  </Dialog.Root>
}
