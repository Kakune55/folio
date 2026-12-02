import { useRef } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import { History, Link2, ListTree, X } from 'lucide-react'
import { Button } from '../components/ui/button'

export const documentPanelTabs = [
  { id: 'outline', label: '大纲', Icon: ListTree },
  { id: 'links', label: '链接', Icon: Link2 },
  { id: 'history', label: '历史', Icon: History },
] as const
export type DocumentPanelTab = typeof documentPanelTabs[number]['id']

const storageKey = 'folio.document-panel-width'
export const clampDocumentPanelWidth = (width: number) => Math.max(240, Math.min(560, width))

export function readDocumentPanelWidth() {
  try {
    const stored = localStorage.getItem(storageKey)
    if (stored?.trim() && Number.isFinite(Number(stored))) return clampDocumentPanelWidth(Number(stored))
  } catch { /* 存储不可用时仍可在当前页面调整宽度。 */ }
  return 300
}

export function saveDocumentPanelWidth(width: number) {
  try { localStorage.setItem(storageKey, String(width)) } catch { /* 不影响当前面板。 */ }
}

export function DocumentSidePanel({ tab, width, onTabChange, onWidthChange, onClose, bodyRef, children }: {
  tab: DocumentPanelTab; width: number; onTabChange: (tab: DocumentPanelTab) => void; onWidthChange: (width: number) => void;
  onClose: () => void; bodyRef: (element: HTMLDivElement | null) => void; children: ReactNode;
}) {
  const panel = useRef<HTMLElement>(null)
  const drag = useRef<{ id: number; startX: number; width: number } | null>(null)
  const updateWidth = (next: number) => onWidthChange(clampDocumentPanelWidth(next))

  return <aside ref={panel} id="document-side-panel" className="document-side-panel" aria-label="文档侧面板" style={{ '--document-panel-width': `${width}px` } as CSSProperties}>
    <div className="document-panel-resize" role="separator" tabIndex={0} aria-label="调整面板宽度" aria-orientation="vertical" aria-controls="document-side-panel" aria-valuemin={240} aria-valuemax={560} aria-valuenow={width}
      onPointerDown={event => {
        if (!event.isPrimary || event.button !== 0) return
        event.preventDefault()
        event.currentTarget.setPointerCapture(event.pointerId)
        drag.current = { id: event.pointerId, startX: event.clientX, width: panel.current?.getBoundingClientRect().width ?? width }
      }}
      onPointerMove={event => {
        const gesture = drag.current
        if (gesture?.id === event.pointerId) updateWidth(gesture.width + gesture.startX - event.clientX)
      }}
      onLostPointerCapture={() => { drag.current = null }}
      onKeyDown={event => {
        const next = { ArrowLeft: width + 16, ArrowRight: width - 16, Home: 240, End: 560 }[event.key]
        if (next !== undefined) { event.preventDefault(); updateWidth(next) }
      }} />
    <div className="document-panel-header">
      <div className="document-panel-tabs" role="tablist" aria-label="面板标签" onKeyDown={event => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
        event.preventDefault()
        const index = documentPanelTabs.findIndex(item => item.id === tab), count = documentPanelTabs.length
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? count - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + count) % count
        event.currentTarget.querySelectorAll('button')[next]?.focus()
        onTabChange(documentPanelTabs[next].id)
      }}>
        {documentPanelTabs.map(({ id, label }) => <Button key={id} id={`document-panel-tab-${id}`} role="tab" aria-controls={`document-panel-content-${id}`} aria-selected={tab === id} tabIndex={tab === id ? 0 : -1} onClick={() => onTabChange(id)}>{label}</Button>)}
      </div>
      <Button size="icon" aria-label="关闭面板" title="关闭面板" onClick={onClose}><X size={16} /></Button>
    </div>
    {documentPanelTabs.map(({ id }) => <div key={id} id={`document-panel-content-${id}`} className="document-panel-content" role="tabpanel" aria-labelledby={`document-panel-tab-${id}`} tabIndex={0} hidden={tab !== id} ref={id === 'outline' ? bodyRef : undefined}>{tab === id ? children : null}</div>)}
  </aside>
}
