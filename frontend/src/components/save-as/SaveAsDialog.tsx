import * as Dialog from '@radix-ui/react-dialog'
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { RefObject } from 'react'
import { DirectoryPicker } from '../../features/explorer/DirectoryPicker'
import { api, ApiError } from '../../services/api'
import { Button } from '../ui/button'
import { DialogContent, DialogExitSnapshot } from '../ui/dialog-content'
import { availableName, findAvailableDirectory, parentDirectory, splitExtension, validFileName } from './save-as'

type Props = { open: boolean; initialPath: string; defaultName: string; onCancel: () => void; onSave: (path: string) => Promise<void> }
const selectStem = (field: HTMLInputElement) => field.setSelectionRange(0, splitExtension(field.value)[0].length)

async function directoryNames(directory: string, signal: AbortSignal) {
  const names = new Set<string>()
  let offset = 0
  let total: number
  do {
    signal.throwIfAborted()
    const page = await api.tree(directory, offset, undefined, signal)
    for (const entry of page.entries) names.add(entry.name)
    offset = page.offset + page.entries.length
    total = page.total
    if (!page.entries.length) break
  } while (offset < total)
  return names
}

export function SaveAsDialog({ open, ...props }: Props) {
  const submission = useRef(false)
  const input = useRef<HTMLInputElement>(null)
  return <Dialog.Root open={open} onOpenChange={value => { if (!value && !submission.current) props.onCancel() }}><Dialog.Portal><Dialog.Overlay className="dialog-overlay save-as-overlay" />
    <DialogContent className="dialog-content save-as-dialog" aria-describedby={undefined} inert={!open} onOpenAutoFocus={event => {
      event.preventDefault()
      if (input.current) { input.current.focus(); selectStem(input.current) }
    }}>
      <DialogExitSnapshot open={open}>{open && <SaveAsForm key={props.initialPath} {...props} input={input} submission={submission} onSubmitting={value => { submission.current = value }} />}</DialogExitSnapshot>
    </DialogContent>
  </Dialog.Portal></Dialog.Root>
}

function SaveAsForm({ initialPath, defaultName, onCancel, onSave, input, submission, onSubmitting }: Omit<Props, 'open'> & { input: RefObject<HTMLInputElement | null>; submission: RefObject<boolean>; onSubmitting: (value: boolean) => void }) {
  const initialDirectory = parentDirectory(initialPath)
  const [directory, setDirectory] = useState(initialDirectory)
  const [initializing, setInitializing] = useState(true)
  const [pickerReady, setPickerReady] = useState(false)
  const [autoName, setAutoName] = useState(defaultName)
  const [customName, setCustomName] = useState<string>()
  const [naming, setNaming] = useState(true)
  const [error, setError] = useState('')
  const [pickerError, setPickerError] = useState('')
  const [saving, setSaving] = useState(false)
  const lookup = useRef<AbortController>(null)
  const id = useId()
  const name = customName ?? autoName, message = error || pickerError
  const invalid = !validFileName(name)
  const canSave = !initializing && pickerReady && (!naming || customName !== undefined) && !invalid && !saving
  const cancel = () => { if (!submission.current) onCancel() }

  useEffect(() => {
    const controller = new AbortController()
    void findAvailableDirectory(initialDirectory, path => directoryNames(path, controller.signal),
      error => error instanceof ApiError && (error.code === 'not_found' || error.code === 'not_a_directory'))
      .then(({ directory, data }) => {
        if (controller.signal.aborted) return
        setDirectory(directory); setAutoName(availableName(defaultName, data))
      })
      .catch(error => { if (!controller.signal.aborted) setError(error instanceof Error ? error.message : '读取目标目录失败') })
      .finally(() => { if (!controller.signal.aborted) { setInitializing(false); setNaming(false) } })
    return () => { controller.abort(); lookup.current?.abort() }
  }, [initialDirectory, defaultName])

  useLayoutEffect(() => {
    if (customName === undefined && input.current && document.activeElement === input.current) selectStem(input.current)
  }, [autoName, customName, input])

  function changeDirectory(next: string) {
    if (next === directory) return
    setPickerReady(false); setDirectory(next); setError('')
    lookup.current?.abort()
    if (customName !== undefined) return
    const controller = new AbortController()
    lookup.current = controller
    setNaming(true)
    void directoryNames(next, controller.signal).then(names => {
      if (!controller.signal.aborted) setAutoName(availableName(defaultName, names))
    }).catch(error => {
      if (!controller.signal.aborted) setError(error instanceof Error ? error.message : '读取目标目录失败')
    }).finally(() => { if (!controller.signal.aborted) setNaming(false) })
  }

  return <>
      <Dialog.Title>另存为</Dialog.Title>
      <form onSubmit={async event => {
        event.preventDefault()
        if (!canSave || submission.current) return
        onSubmitting(true); setSaving(true); setError('')
        try { await onSave(directory ? `${directory}/${name}` : name) }
        catch (error) { setError(error instanceof ApiError && error.code === 'target_exists' ? '已存在同名文件' : error instanceof Error ? error.message : '保存失败') }
        finally { onSubmitting(false); setSaving(false) }
      }}>
        <DirectoryPicker directory={directory} entries={[]} disabled={initializing || saving} onReadyChange={setPickerReady} onReadError={setPickerError} onChange={changeDirectory} />
        <div className="save-as-name"><label htmlFor={id}>文件名</label><input ref={input} id={id} value={name} disabled={saving} aria-invalid={invalid || undefined} onChange={event => { setCustomName(event.target.value); setError('') }} /></div>
        {message && <p className="form-error" role="alert" title={message}>{message}</p>}
        <div className="dialog-actions"><Button type="button" disabled={saving} onClick={cancel}>取消</Button><Button type="submit" variant="primary" disabled={!canSave}>{saving ? '正在保存…' : '保存'}</Button></div>
      </form>
  </>
}
