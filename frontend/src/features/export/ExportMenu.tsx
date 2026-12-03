import { useState } from 'react'
import * as Menu from '@radix-ui/react-dropdown-menu'
import { ArrowDownToLine, ChevronRight } from 'lucide-react'
import { Button } from '../../components/ui/button'
import { api, ApiError, downloadBlob, downloadDraft } from '../../services/api'
import { notify } from '../../stores/notifications'

type Props = { session: { path: string; source: string; dirty: boolean }; sub?: boolean }

export function ExportMenu({ session, sub }: Props) {
  const [busy, setBusy] = useState(false)
  const run = async (format: 'Markdown' | 'HTML' | 'PDF') => {
    if (busy) return
    const { path, source } = session
    setBusy(true)
    try {
      await api.checkExport()
      if (format === 'Markdown') { downloadDraft(path, source); return }
      const { markdownHTML } = await import('./markdown-html')
      const html = await markdownHTML(path, source)
      if (format === 'HTML') downloadBlob(path.replace(/(?:\.[^/.]+)?$/, '.html'), new Blob([html], { type: 'text/html;charset=utf-8' }))
      else await (await import('./print-html')).printHTML(html)
    } catch (error) { notify.error(error instanceof ApiError && error.code === 'traffic_exceeded' ? error.message : `${format} 导出失败，请重试。`) } finally { setBusy(false) }
  }
  const title = (action?: string) => [action, session.dirty ? '含未保存修改' : undefined].filter(Boolean).join('；') || undefined
  const items = <>
    <Menu.Item title={title()} onSelect={() => void run('Markdown')}>原文 .md</Menu.Item>
    <Menu.Item title={title()} onSelect={() => void run('HTML')}>HTML</Menu.Item>
    <Menu.Item title={title('用浏览器打印并存为 PDF')} onSelect={() => void run('PDF')}>PDF</Menu.Item>
  </>
  if (sub) return <Menu.Sub>
    <Menu.SubTrigger disabled={busy}><ArrowDownToLine size={16} />下载<ChevronRight size={14} className="workbench-menu-indicator" /></Menu.SubTrigger>
    <Menu.Portal><Menu.SubContent className="context-menu export-menu" sideOffset={4}>{items}</Menu.SubContent></Menu.Portal>
  </Menu.Sub>
  return <Menu.Root modal={false}>
    <Menu.Trigger asChild><Button size="icon" aria-label="下载" title="下载" disabled={busy}><ArrowDownToLine size={16} /></Button></Menu.Trigger>
    <Menu.Portal><Menu.Content className="context-menu export-menu" align="end" sideOffset={4}>{items}</Menu.Content></Menu.Portal>
  </Menu.Root>
}
