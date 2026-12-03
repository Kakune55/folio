import { DialogContent } from '../../components/ui/dialog-content'
import { SaveAsDialog } from '../../components/save-as/SaveAsDialog'
import { copyName } from '../../components/save-as/save-as'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { DiffView } from '../../components/diff/DiffView'
import { Button } from '../../components/ui/button'
import { api } from '../../services/api'
import type { FileContent } from '../../services/api'
import { workspace } from '../../sessions/current'
import { validDraft } from '../../sessions/drafts'
import type { DraftManager } from '../../sessions/drafts'

export function DraftRecovery({ manager, open, onOpenChange, onOpen, onNotice }: { manager: DraftManager; open: boolean; onOpenChange: (value: boolean) => void; onOpen: (path: string) => void; onNotice: (message: string) => void }) {
  const state = useSyncExternalStore(manager.subscribe, manager.snapshot)
  const [raw, setRaw] = useState<unknown>()
  const [remote, setRemote] = useState<FileContent>()
  const [diskStatus, setDiskStatus] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [reading, setReading] = useState(false)
  const [saveAsOpen, setSaveAsOpen] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const sequence = useRef(0)
  const dump = useMemo(() => { try { return JSON.stringify(raw, null, 2) ?? '' } catch { return '这条记录包含无法导出的数据结构，请保留浏览器数据并联系维护者。' } }, [raw])
  const cancelRequests = useCallback(() => { sequence.current++ }, [])
  const draft = validDraft(raw, manager.scope) ? raw : undefined
  useEffect(() => {
    if (open) void manager.refresh().catch((error) => setError(error instanceof Error ? error.message : '恢复记录读取失败'))
    return cancelRequests
  }, [open, manager, cancelRequests])
  const close = (value: boolean) => { if (busy || saveAsOpen || confirmDelete) return; if (!value) { sequence.current++; setRaw(undefined); setError(''); setReading(false) }; onOpenChange(value) }
  const select = async (id: string) => {
    const request = ++sequence.current
    setReading(true); setError(''); setRaw(undefined); setRemote(undefined); setDiskStatus('')
    try {
      const value = await manager.load(id)
      if (request !== sequence.current) return
      setRaw(value)
      if (validDraft(value, manager.scope)) {
        try {
          const file = await api.read(value.path, AbortSignal.timeout(10_000))
          if (request !== sequence.current) return
          setRemote(file)
          if (file.revision !== value.revision) setDiskStatus('磁盘已变化')
        } catch { if (request === sequence.current) setDiskStatus('读取失败') }
      }
    } catch { if (request === sequence.current) setError('读取失败') }
    finally { if (request === sequence.current) setReading(false) }
  }
  const removeAfterPreserved = async () => {
    try { await manager.flush(); await manager.remove(raw) }
    catch (error) { onNotice(`草稿已保留，但旧恢复记录未能移除：${error instanceof Error ? error.message : '存储失败'}。可稍后在恢复窗口检查。`) }
  }
  const apply = async () => {
    if (!draft) return
    setBusy(true); setError('')
    try {
      workspace.restoreDraft({ path: draft.path, source: draft.source, original: draft.original, revision: draft.revision, viewer: draft.viewer, mode: 'source' }, !remote || remote.revision !== draft.revision)
      await removeAfterPreserved()
      onOpen(draft.path); onOpenChange(false); setRaw(undefined)
    } catch (error) { setError(error instanceof Error ? error.message : '恢复失败，浏览器记录仍保留') }
    finally { setBusy(false) }
  }
  const saveCopy = async (path: string) => {
    if (!draft) return
    if (workspace.isLocked(path)) throw new Error('目标路径正在进行文件操作，请稍后重试')
    const file = await api.create(path, draft.source)
    if (!workspace.has(file.path) && !workspace.isLocked(file.path)) workspace.add({ path: file.path, source: draft.source, revision: file.revision, mode: 'source' })
    await removeAfterPreserved(); onOpen(file.path); setSaveAsOpen(false); onOpenChange(false); setRaw(undefined)
  }
  const remove = async () => {
    setBusy(true); setError('')
    try { await manager.remove(raw); setRaw(undefined) }
    catch (error) { setError(error instanceof Error ? error.message : '删除失败，记录仍保留') }
    finally { setBusy(false); setConfirmDelete(false) }
  }
  return <Dialog.Root open={open} onOpenChange={close}><Dialog.Portal><Dialog.Overlay className="dialog-overlay" /><DialogContent className="dialog-content recovery-dialog" aria-describedby={undefined}><Dialog.Title>浏览器恢复稿</Dialog.Title>
    {state.warning && <p className="form-error" role="alert">{state.warning}</p>}{error && <p className="form-error" role="alert">{error}</p>}
    {state.entries.length > 0 ? <div className="recovery-layout"><div className="recovery-list" aria-label="可恢复的草稿">{state.entries.map((entry) => <button key={entry.id} disabled={busy} aria-pressed={!!raw && (raw as { id?: string }).id === entry.id} onClick={() => void select(entry.id)}><strong>{entry.path}</strong><span>{entry.updatedAt ? new Date(entry.updatedAt).toLocaleString('zh-CN') : '时间未知'}</span></button>)}</div>
      <div className="recovery-preview" aria-busy={reading}>{!!raw && <>
        {draft && remote ? <DiffView before={remote.content} after={draft.source} label="磁盘版本与浏览器草稿的差异" /> : <div className="recovery-source"><label htmlFor="recovery-source">浏览器草稿正文</label><textarea id="recovery-source" readOnly value={draft?.source ?? dump} /></div>}
        {diskStatus && <p role="status">{diskStatus}</p>}
        <div className="recovery-actions"><Button variant="outline" disabled={!draft || busy || reading} onClick={() => void apply()}>打开</Button><Button variant="outline" title="同名文件不会被覆盖" disabled={!draft || busy || reading} onClick={() => setSaveAsOpen(true)}>另存为…</Button><Button className="destructive" disabled={busy || reading} onClick={() => setConfirmDelete(true)}>删除</Button></div>
      </>}</div></div> : <p>暂无草稿</p>}
    <Dialog.Root open={confirmDelete} onOpenChange={(value) => { if (!value && !busy) setConfirmDelete(false) }}><Dialog.Portal><Dialog.Overlay className="dialog-overlay" /><DialogContent className="dialog-content">
      <Dialog.Title>确认删除浏览器记录</Dialog.Title><Dialog.Description>删除后将无法从这条浏览器记录恢复。磁盘文件与其他页面的草稿不会删除。</Dialog.Description>
      <div className="dialog-actions"><Button disabled={busy} onClick={() => setConfirmDelete(false)}>取消删除</Button><Button className="destructive" disabled={busy} onClick={() => void remove()}>确认删除浏览器记录</Button></div>
    </DialogContent></Dialog.Portal></Dialog.Root>
  </DialogContent></Dialog.Portal><SaveAsDialog open={!!draft && saveAsOpen} initialPath={draft?.path ?? ''} defaultName={draft ? copyName(draft.path, '恢复副本') : ''} onCancel={() => setSaveAsOpen(false)} onSave={saveCopy} /></Dialog.Root>
}
