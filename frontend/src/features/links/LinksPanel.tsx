import { searchSummary } from '../search/summary'
import { useQuery } from '@tanstack/react-query'
import * as Dialog from '@radix-ui/react-dialog'
import { Button } from '../../components/ui/button'
import { DialogContent } from '../../components/ui/dialog-content'
import { api } from '../../services/api'
import type { LinkEntry, LinkPage } from '../../services/api'

type Locate = (entry: LinkEntry) => void
const refreshWhileIndexing = (query: { state: { data?: LinkPage<unknown> } }) => query.state.data?.status.indexing ? 500 : false

function LinkList({ title, data, error, retry, empty, locate, broken }: { title: string; data?: LinkPage<LinkEntry>; error: Error | null; retry: () => void; empty: string; locate: Locate; broken?: boolean }) {
  return <section aria-label={title}><h3>{title}</h3>
    {error ? <p role="alert">{error.message} <Button onClick={retry}>重试</Button></p> : !data || data.status.indexing ? <p role="status">正在检查链接…</p> : null}
    {data?.status.warning && <p role="status">{data.status.warning}</p>}
    {data && !data.status.indexing && !data.status.warning && !data.entries.length && <p>{empty}</p>}
    <ul>{data?.entries.map(entry => <li key={`${entry.source}:${entry.start}`}><button className="link-row" onClick={() => locate(entry)} title={entry.excerpt}><strong>{broken ? entry.raw : entry.source}</strong><small>{broken ? `${entry.source} · ` : ''}第 {entry.line} 行 · {searchSummary(entry.excerpt, '', true).text}</small></button></li>)}</ul>
    {data?.truncated && <p>仅显示前 50 项。</p>}
  </section>
}

export function LinksPanel({ path, locate, onReport }: { path: string; locate: Locate; onReport: () => void }) {
  const backlinks = useQuery({ queryKey: ['links', 'backlinks', path], queryFn: ({ signal }) => api.backlinks(path, signal), enabled: !!path, refetchInterval: refreshWhileIndexing })
  const broken = useQuery({ queryKey: ['links', 'broken', path], queryFn: ({ signal }) => api.brokenLinks(path, signal), enabled: !!path, refetchInterval: refreshWhileIndexing })
  return <>
    <div className="links-list">
      {path ? <><LinkList title="反向引用" data={backlinks.data} error={backlinks.error} retry={() => void backlinks.refetch()} empty="没有反向引用。" locate={locate} />
      <LinkList title="本文件中的失效链接" data={broken.data} error={broken.error} retry={() => void broken.refetch()} empty="没有失效链接。" locate={locate} broken /></> : <p>打开文件查看相关链接。</p>}
    </div><Button className="links-report-trigger" onClick={onReport}>工作区链接检查</Button>
  </>
}

type LinkReportActions = { close: () => void; locate: Locate; open: (path: string) => void }

export function LinkReport({ visible, ...actions }: LinkReportActions & { visible: boolean }) {
  return <Dialog.Root open={visible} onOpenChange={show => { if (!show) actions.close() }}><Dialog.Portal><Dialog.Overlay className="dialog-overlay"/><DialogContent className="dialog-content link-report" inert={!visible}>
    <LinkReportBody {...actions} />
  </DialogContent></Dialog.Portal></Dialog.Root>
}

function LinkReportBody({ close, locate, open }: LinkReportActions) {
  const broken = useQuery({ queryKey: ['links', 'broken', ''], queryFn: ({ signal }) => api.brokenLinks('', signal), refetchInterval: refreshWhileIndexing })
  const unreferenced = useQuery({ queryKey: ['links', 'unreferenced'], queryFn: ({ signal }) => api.unreferenced(signal), refetchInterval: refreshWhileIndexing })
  return <>
    <Dialog.Title>工作区链接检查</Dialog.Title><Dialog.Description>仅检查已保存、已索引的 Markdown；不修改文件。</Dialog.Description>
    <div className="links-list"><LinkList title="失效链接" data={broken.data} error={broken.error} retry={() => void broken.refetch()} empty="没有失效链接。" locate={entry => { close(); locate(entry) }} broken />
    <section aria-label="未引用附件"><h3>未引用附件</h3>
      {unreferenced.error ? <p role="alert">{unreferenced.error.message} <Button onClick={() => void unreferenced.refetch()}>重试</Button></p> : !unreferenced.data || unreferenced.data.status.indexing ? <p role="status">正在检查附件…</p> : !unreferenced.data.entries.length && <p>未发现未引用附件。</p>}
      <ul>{unreferenced.data?.entries.map(path => <li key={path}><button className="link-row" onClick={() => { close(); open(path) }}>{path}</button></li>)}</ul>
      {unreferenced.data?.truncated && <p>仅显示前 50 项。</p>}
    </section></div><div className="dialog-actions"><Dialog.Close asChild><Button variant="outline">关闭</Button></Dialog.Close></div>
  </>
}
