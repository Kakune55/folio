import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ArrowDownToLine, History, X } from 'lucide-react'
import { DiffView } from '../../components/diff/DiffView'
import { Button } from '../../components/ui/button'
import { countWords } from '../../editors/codemirror/word-count'
import { api, downloadDraft } from '../../services/api'
import type { HistoryEntry } from '../../services/api'
import type { Session } from '../../sessions/workspace'

const sources: Record<HistoryEntry['source'], string> = { manual: '手动保存', auto: '自动保存', api: 'API', links: '链接更新', restore: '恢复' }
const relative = new Intl.RelativeTimeFormat('zh-CN', { numeric: 'always' })
const absolute = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' })

function timeLabel(value: string) {
  const seconds = Math.max(0, (Date.now() - Date.parse(value)) / 1000)
  if (seconds < 60) return '刚刚'
  if (seconds < 3600) return relative.format(-Math.floor(seconds / 60), 'minute')
  if (seconds < 86400) return relative.format(-Math.floor(seconds / 3600), 'hour')
  return relative.format(-Math.floor(seconds / 86400), 'day')
}

function canCompare(before: string, after: string) {
  if (before.length + after.length > 5 * 1024 * 1024) return false
  let lines = 0
  for (const text of [before, after]) {
    for (const _ of text.matchAll(/\r\n|\r|\n/g)) if (++lines > 50_000) return false
  }
  return true
}

export function HistoryPanel({ session, onClose, onRestore }: { session: Session; onClose: () => void; onRestore: (id: string) => Promise<void> }) {
  const [offset, setOffset] = useState(0)
  const [selected, setSelected] = useState('')
  const [restoring, setRestoring] = useState(false)
  const [failure, setFailure] = useState('')
  const { id, path, revision, original } = session
  const list = useQuery({ queryKey: ['history', id, path, revision, offset], queryFn: ({ signal }) => api.history(path, offset, signal), staleTime: 0, gcTime: 0, retry: false })
  const chosen = list.data?.entries.find(entry => entry.id === selected)
  const content = useQuery({ queryKey: ['history-content', id, path, chosen?.id], queryFn: ({ signal }) => api.historyContent(path, chosen!.id, signal), enabled: !!chosen, gcTime: 0, retry: false })
  const words = useMemo(() => countWords(original), [original])
  const compare = useMemo(() => content.data && canCompare(content.data.content, original), [content.data, original])
  const blocked = session.dirty ? '有未保存修改，请先保存或放弃修改。' : session.external ? '磁盘版本已变化，请先加载最新版本。' : session.composing || session.compositionInterrupted || session.locked || session.pendingUploads || session.state !== 'saved' ? '请等待保存、上传或文件操作完成。' : ''
  const changePage = (next: number) => { setSelected(''); setFailure(''); setOffset(next) }
  return <aside className="document-navigation history-panel" aria-label="版本历史">
    <header><span className="navigation-title"><History size={15} /> 版本历史</span><Button size="icon" title="关闭历史" aria-label="关闭历史" onClick={onClose}><X size={16} /></Button></header>
    {list.isPending && <p className="history-message" role="status">正在读取历史…</p>}
    {list.isError && <p className="history-message" role="alert">{list.error.message} <Button onClick={() => void list.refetch()}>重试</Button></p>}
    {list.data && !list.data.total && <p className="history-message">暂无历史。保存已有文件后，旧版本会出现在这里。</p>}
    {!!list.data?.total && <><ul className="history-list" aria-label="已保存的历史版本">
      {list.data.entries.map(entry => {
        const change = words - entry.words
        return <li key={entry.id}><button type="button" aria-pressed={entry.id === selected} title={absolute.format(new Date(entry.savedAt))} onClick={() => { setSelected(entry.id); setFailure('') }}><time dateTime={entry.savedAt}>{timeLabel(entry.savedAt)}</time><span aria-hidden="true">·</span><span>{sources[entry.source]}</span><span aria-hidden="true">·</span><span className={change > 0 ? 'history-positive' : change < 0 ? 'history-negative' : ''} aria-label={`与当前保存版相差 ${change} 字`}>{change > 0 ? `+${change}` : change < 0 ? `−${-change}` : '0'} 字</span></button></li>
      })}
    </ul>{(offset > 0 || list.data.total > list.data.limit) && <div className="history-pagination"><Button disabled={!offset || restoring} onClick={() => changePage(Math.max(0, offset - list.data!.limit))}>上一页</Button><span>{Math.floor(offset / list.data.limit) + 1} / {Math.ceil(list.data.total / list.data.limit)}</span><Button disabled={offset + list.data.limit >= list.data.total || restoring} onClick={() => changePage(offset + list.data!.limit)}>下一页</Button></div>}</>}
    {chosen && <section className="history-comparison" aria-label="历史版本对比">
      <div className="history-comparison-title"><h3>与当前保存版对比</h3>{content.data && <Button size="icon" aria-label="下载历史原文" title="下载历史原文" onClick={() => downloadDraft(path, content.data.content)}><ArrowDownToLine size={15} /></Button>}</div>
      {content.isPending && <p role="status">正在读取快照…</p>}
      {content.isError && <p role="alert">{content.error.message} <Button onClick={() => { void list.refetch(); void content.refetch() }}>重试</Button></p>}
      {content.data && <>{compare ? <DiffView original={content.data.content} modified={original} beforeLabel="历史版本" afterLabel="当前保存版" label="版本行差异" fullTextHint="可下载历史原文核对。" /> : <p>版本内容过大，已省略行对比；可下载历史原文核对。</p>}
        <div className="history-restore"><Button variant="outline" disabled={!!blocked || restoring} onClick={async () => {
          setRestoring(true); setFailure('')
          try { await onRestore(chosen.id); changePage(0); void list.refetch() }
          catch (error) { setFailure(error instanceof Error ? error.message : '恢复结果未确认，请核对当前正文后重试。') }
          finally { setRestoring(false) }
        }}>{restoring ? '正在恢复…' : '恢复此版本'}</Button><p>{blocked || '恢复会保留当前保存版，并清空编辑器撤销历史。'}</p></div>
      </>}
      {failure && <p className="form-error" role="alert">{failure}</p>}
    </section>}
  </aside>
}
