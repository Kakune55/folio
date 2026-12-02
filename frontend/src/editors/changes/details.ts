import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { DiffView } from '../../components/diff/DiffView'
import { lineDiff } from '../../components/diff/line-diff'

export type ChangeDetail = { from: number; to: number; oldFrom: number; oldTo: number; before: string; after: string }
export function changeDetails(before: string, after: string): ChangeDetail[] {
  if (before.length + after.length > 1_000_000 || (before.match(/\r\n|\r|\n/g)?.length ?? 0) > 20000 || (after.match(/\r\n|\r|\n/g)?.length ?? 0) > 20000) return []
  const details: ChangeDetail[] = []
  let current: ChangeDetail | undefined, position = 1
  for (const row of lineDiff(before, after).rows) {
    if (row.kind === 'equal') { if (current) details.push(current); current = undefined; position = row.after! + 1; continue }
    current ??= { from: position, to: position, oldFrom: row.before ?? 0, oldTo: row.before ?? 0, before: '', after: '' }
    if (row.kind === 'delete') { current.before += row.text; if (!current.oldFrom) current.oldFrom = row.before!; current.oldTo = row.before! }
    else { current.after += row.text; current.to = row.after!; position = row.after! + 1 }
  }
  if (current) details.push(current)
  return details
}

export function changePeek(detail: ChangeDetail, close: () => void) {
  const dom = document.createElement('div'); dom.className = 'external-change-peek'; dom.contentEditable = 'false'
  dom.setAttribute('role', 'region'); dom.setAttribute('aria-label', '外部修改详情')
  const button = document.createElement('button'); button.type = 'button'; button.className = 'button external-change-peek-close'; button.textContent = '收起'; button.onclick = close
  const content = document.createElement('div')
  dom.append(button, content)
  const root = createRoot(content)
  root.render(createElement(DiffView, { files: [{ before: detail.before, after: detail.after, beforeStart: detail.oldFrom, afterStart: detail.from }], label: '原文差异', context: 1 }))
  dom.addEventListener('keydown', event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close() } })
  // Widget 也可能随 React 编辑器一起销毁，避开父树的提交阶段。
  return { dom, unmount: () => queueMicrotask(() => root.unmount()) }
}
