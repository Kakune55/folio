import { useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { Button } from '../../components/ui/button'
import { DialogContent } from '../../components/ui/dialog-content'
import type { MoveLinkPlan, MoveLinkResult } from '../../services/api'

export type MoveChoice = 'update' | 'only' | 'cancel'
export type MovePrompt = { from: string; to: string; plan?: MoveLinkPlan; error?: string; dirty: Set<string>; resolve: (choice: MoveChoice) => void }
export type MoveOutcome = { plan: MoveLinkPlan; results: MoveLinkResult[] }

export function MoveLinkPreview({ prompt, choose }: { prompt: MovePrompt; choose: (choice: MoveChoice) => void }) {
  const [update, setUpdate] = useState(!!prompt.plan)
  return <Dialog.Root open onOpenChange={open => { if (!open) choose('cancel') }}><Dialog.Portal><Dialog.Overlay className="dialog-overlay"/><DialogContent className="dialog-content move-links-dialog">
    <Dialog.Title>移动与链接更新</Dialog.Title>
    <Dialog.Description>{prompt.plan ? `${prompt.plan.files.length} 个文件中共有 ${prompt.plan.count} 处链接受影响，是否一并更新？` : '无法准备链接预览。可以取消，或仅移动。'}</Dialog.Description>
    <p className="move-links-path">{prompt.from} → {prompt.to}</p>
    {prompt.error && <p className="form-error" role="alert">{prompt.error}</p>}
    {prompt.plan && <><ul className="move-links-changes" aria-label="链接改写预览">{prompt.plan.files.map(file => <li key={file.source}>
      <strong>{file.source}</strong>{file.source !== file.path && <small> → {file.path}</small>}
      {prompt.dirty.has(file.source) && <p>有未保存修改，将跳过链接更新。</p>}
      <ul>{file.changes.map((change, n) => <li key={n}><small>第 {change.line} 行</small> <code>{change.old}</code>{change.reason ? <small> · {change.reason}</small> : <> → <code>{change.new}</code></>}</li>)}</ul>
    </li>)}</ul><fieldset className="move-links-options"><legend className="visually-hidden">移动方式</legend><label><input type="radio" name="move-link-mode" checked={update} onChange={() => setUpdate(true)} />更新链接</label><label><input type="radio" name="move-link-mode" checked={!update} onChange={() => setUpdate(false)} />仅移动</label></fieldset></>}
    <div className="dialog-actions"><Button onClick={() => choose('cancel')}>取消</Button><Button variant="outline" onClick={() => choose(update ? 'update' : 'only')}>{update ? '移动并更新链接' : '仅移动'}</Button></div>
  </DialogContent></Dialog.Portal></Dialog.Root>
}

export function MoveLinkResults({ outcome, retry, close, onRecovery }: { outcome: MoveOutcome; retry: () => Promise<void>; close: () => void; onRecovery: () => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const count = (status: MoveLinkResult['status']) => outcome.results.filter(item => item.status === status).length
  return <Dialog.Root open onOpenChange={open => { if (!open && !busy) close() }}><Dialog.Portal><Dialog.Overlay className="dialog-overlay"/><DialogContent className="dialog-content move-links-dialog">
    <Dialog.Title>链接更新结果</Dialog.Title><Dialog.Description>已更新 {count('updated')} 个文件 · 跳过 {count('skipped')} · 失败 {count('failed')}</Dialog.Description>
    <ul className="move-links-changes" aria-label="文件更新结果">{outcome.results.map(item => <li key={item.path}><strong>{item.path}</strong><p>{item.status === 'updated' ? '已更新' : item.status === 'skipped' ? '跳过' : '失败'}{item.reason && `：${item.reason}`}</p>{item.backupId && <small>改写前的副本在回收站（{item.backupId.slice(0, 8)}）</small>}</li>)}</ul>
    {error && <p className="form-error" role="alert">{error}</p>}
    <div className="dialog-actions">{outcome.results.some(item => item.backupId) && <Button disabled={busy} onClick={onRecovery}>查看回收站</Button>}{count('failed') > 0 && <Button disabled={busy} onClick={async () => {
      setBusy(true); setError('')
      try { await retry() } catch (error) { setError(error instanceof Error ? error.message : '重试失败，请核对文件。') } finally { setBusy(false) }
    }}>{busy ? '正在重试…' : '重试失败项'}</Button>}<Button variant="outline" disabled={busy} onClick={close}>完成</Button></div>
  </DialogContent></Dialog.Portal></Dialog.Root>
}
