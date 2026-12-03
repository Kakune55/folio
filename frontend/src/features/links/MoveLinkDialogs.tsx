import { useRef, useState } from 'react'
import type { RefObject } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { DiffView, type DiffFile } from '../../components/diff/DiffView'
import type { DiffLine } from '../../components/diff/line-diff'
import { Button } from '../../components/ui/button'
import { DialogContent, DialogExitSnapshot } from '../../components/ui/dialog-content'
import type { MoveLinkPlan, MoveLinkResult } from '../../services/api'

export type MoveChoice = 'update' | 'only' | 'cancel'
export type MovePrompt = { from: string; to: string; plan?: MoveLinkPlan; error?: string; dirty: Set<string>; resolve: (choice: MoveChoice) => void }
export type MoveOutcome = { plan: MoveLinkPlan; results: MoveLinkResult[] }

export function MoveLinkPreview({ prompt, choose }: { prompt?: MovePrompt; choose: (choice: MoveChoice) => void }) {
  const primary = useRef<HTMLButtonElement>(null)
  return <Dialog.Root open={!!prompt} onOpenChange={open => { if (!open) choose('cancel') }}><Dialog.Portal><Dialog.Overlay className="dialog-overlay"/><DialogContent className="dialog-content move-links-dialog" inert={!prompt} onOpenAutoFocus={event => {
    if (primary.current) { event.preventDefault(); primary.current.focus({ preventScroll: true }) }
  }}><DialogExitSnapshot open={!!prompt}>{prompt && <MoveLinkPreviewBody prompt={prompt} choose={choose} primary={primary} />}</DialogExitSnapshot></DialogContent></Dialog.Portal></Dialog.Root>
}

function MoveLinkPreviewBody({ prompt, choose, primary }: { prompt: MovePrompt; choose: (choice: MoveChoice) => void; primary: RefObject<HTMLButtonElement | null> }) {
  const { plan, dirty } = prompt
  const files: DiffFile[] = []
  const warnings: string[] = []
  let fileCount = 0, changeCount = 0
  for (const file of plan?.files ?? []) {
    const rows: DiffLine[] = []
    const skip = dirty.has(file.source)
    if (skip) warnings.push(`${file.source}：有未保存修改，将跳过链接更新。`)
    for (const change of file.changes) {
      if (change.reason) {
        warnings.push(`${file.source} 第 ${change.line} 行：${change.reason}`)
      } else {
        rows.push({ kind: 'delete', text: change.old, before: change.line }, { kind: 'insert', text: change.new, after: change.line })
      }
    }
    if (!skip && rows.length) { fileCount++; changeCount += rows.length / 2 }
    files.push({ path: file.source === file.path ? file.path : `${file.source} → ${file.path}`, rows })
  }
  return <>
    <Dialog.Title>移动与链接更新</Dialog.Title>
    <p className="move-links-path">{prompt.from} → {prompt.to}</p>
    <Dialog.Description>{plan ? `${fileCount} 个文件中的 ${changeCount} 处链接会更新` : '无法准备链接预览。可以取消，或仅移动。'}</Dialog.Description>
    {prompt.error && <p className="form-error" role="alert">{prompt.error}</p>}
    {warnings.length > 0 && <ul className="move-links-warnings">{warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul>}
    {plan && <div className="move-links-preview"><DiffView files={files} context={0} label="链接改写预览" /></div>}
    <div className="dialog-actions"><Button onClick={() => choose('cancel')}>取消</Button><Button variant={plan ? 'outline' : 'primary'} onClick={() => choose('only')}>仅移动</Button>{plan && <Button ref={primary} variant="primary" onClick={() => choose('update')}>移动并更新链接</Button>}</div>
  </>
}

type ResultActions = { retry: () => Promise<void>; close: () => void; onRecovery: () => void }

export function MoveLinkResults({ outcome, ...actions }: ResultActions & { outcome?: MoveOutcome }) {
  const running = useRef(false)
  return <Dialog.Root open={!!outcome} onOpenChange={open => { if (!open && !running.current) actions.close() }}><Dialog.Portal><Dialog.Overlay className="dialog-overlay"/><DialogContent className="dialog-content move-links-dialog" inert={!outcome}>
    <DialogExitSnapshot open={!!outcome}>{outcome && <MoveLinkResultsBody key={outcome.plan.id} outcome={outcome} {...actions} onRunning={value => { running.current = value }} />}</DialogExitSnapshot>
  </DialogContent></Dialog.Portal></Dialog.Root>
}

function MoveLinkResultsBody({ outcome, retry, close, onRecovery, onRunning }: ResultActions & { outcome: MoveOutcome; onRunning: (value: boolean) => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const count = (status: MoveLinkResult['status']) => outcome.results.filter(item => item.status === status).length
  return <>
    <Dialog.Title>链接更新结果</Dialog.Title><Dialog.Description>已更新 {count('updated')} 个文件 · 跳过 {count('skipped')} · 失败 {count('failed')}</Dialog.Description>
    <ul className="move-links-changes" aria-label="文件更新结果">{outcome.results.map(item => <li key={item.path}><strong>{item.path}</strong><p>{item.status === 'updated' ? '已更新' : item.status === 'skipped' ? '跳过' : '失败'}{item.reason && `：${item.reason}`}</p>{item.backupId && <small>改写前的副本在回收站（{item.backupId.slice(0, 8)}）</small>}</li>)}</ul>
    {error && <p className="form-error" role="alert">{error}</p>}
    <div className="dialog-actions">{outcome.results.some(item => item.backupId) && <Button disabled={busy} onClick={onRecovery}>查看回收站</Button>}{count('failed') > 0 && <Button disabled={busy} onClick={async () => {
      onRunning(true); setBusy(true); setError('')
      try { await retry() } catch (error) { setError(error instanceof Error ? error.message : '重试失败，请核对文件。') } finally { onRunning(false); setBusy(false) }
    }}>{busy ? '正在重试…' : '重试失败项'}</Button>}<Button variant="outline" disabled={busy} onClick={close}>完成</Button></div>
  </>
}
