import { useState } from 'react'
import { Button } from '../../components/ui/button'
import { DirectoryPicker } from '../explorer/DirectoryPicker'

const split = (path: string) => {
  const slash = path.lastIndexOf('/')
  return { directory: slash < 0 ? '' : path.slice(0, slash), name: path.slice(slash + 1) }
}

// 副本默认放在原文件旁；需要时才展开目录选择器，避免让用户手填路径。
export function CopyTarget({ value, onChange, disabled, workspaceId, onReadyChange }: {
  value: string; onChange: (path: string) => void; disabled: boolean; workspaceId?: string; onReadyChange?: (ready: boolean) => void
}) {
  const [editing, setEditing] = useState(false)
  const { directory, name } = split(value)
  const join = (dir: string, file: string) => dir ? `${dir}/${file}` : file
  if (!editing) return <p className="copy-target">
    <span className="copy-target-label">副本</span>
    <span className="copy-target-path" title={value}>{value}</span>
    <Button type="button" variant="ghost" disabled={disabled} onClick={() => { setEditing(true); onReadyChange?.(false) }}>更改</Button>
  </p>
  return <div className="copy-target-editor">
    <DirectoryPicker directory={directory} entries={[]} workspaceId={workspaceId} disabled={disabled}
      onReadyChange={ready => onReadyChange?.(ready)} onChange={next => onChange(join(next, name))} />
    <label htmlFor="copy-target-name">副本文件名</label>
    <input id="copy-target-name" value={name} disabled={disabled} maxLength={255} required
      onChange={event => onChange(join(directory, event.target.value.replaceAll('/', '')))} />
  </div>
}
