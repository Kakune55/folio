import { useQuery } from '@tanstack/react-query'
import { api } from '../../services/api'
import { formatBytes } from '../../services/format'
import type { Session } from '../../sessions/workspace'
import type { WordCount } from '../../editors/codemirror/word-count'

const labels = { indexed: '正文已索引', names_only: '仅名称索引', too_large: '正文超限', pending: '索引更新中…', not_indexed: '正文未索引', error: '索引异常' }

export function useFileStatus(session?: Session) {
  const { path = '', revision = '' } = session ?? {}
  const result = useQuery({
    queryKey: ['file-index', path, revision],
    queryFn: ({ signal }) => api.fileIndexStatus(path, revision, signal),
    enabled: !!session,
    retry: false,
    refetchInterval: (query) => query.state.data?.state === 'pending' ? 500 : false,
  })
  const data = result.data
  if (!session) return {}
  const size = data?.size ?? session.metadata?.size
  const label = result.error ? '索引状态不可用' : session.external ? '索引可能过时' : session.dirty ? '待保存后索引' : data ? labels[data.state] : '正在检查索引…'
  const warning = data?.state === 'too_large' || data?.state === 'error' || data?.state === 'names_only' ? labels[data.state] : undefined
  const detail = result.error?.message ?? (data?.state === 'too_large' ? `正文超过索引上限 ${formatBytes(data.bodyLimit)}，仅搜索名称和路径。` : data?.state === 'names_only' ? '此文件不支持正文索引，仅搜索名称和路径。' : undefined)
  return { warning, title: [`磁盘文件大小：${size === undefined ? '—' : formatBytes(size)}`, label, warning !== label ? warning : undefined, detail].filter(Boolean).join('\n') }
}

export function FileStatus({ warning, onSearch, wordCount }: { warning?: string; onSearch: () => void; wordCount?: WordCount }) {
  return <div className="file-status">{wordCount && <span className="file-word-count" title={`全文 ${wordCount.total} 字（按原文统计）`}>{wordCount.selected === null ? `${wordCount.total} 字` : `选中 ${wordCount.selected} 字`}</span>}{warning && <button type="button" className="file-index-state" onClick={onSearch}>{warning}</button>}</div>
}
