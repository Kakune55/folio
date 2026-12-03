import { uploadLimit, uploadSizeMessage } from './upload-limits'
import type { UploadLimits } from './upload-limits'
import { formatBytes } from './format'
import { apiFetch, setNetworkFailed } from './connectivity'
import type { ViewerKind } from './viewer'
export type { ViewerKind } from './viewer'
export class ApiError extends Error {
  status: number
  code: string
  details?: Record<string, string>
  constructor(status: number, code: string, message: string, details?: Record<string, string>) { super(message); this.status = status; this.code = code; this.details = details }
}
export type FileMetadata = { path: string; size: number; mediaType: string; viewer: ViewerKind; mtime: string }
export type EntryRevision = { path: string; kind: 'file' | 'directory'; revision: string }
export type TrashRecord = { id: string; path: string; kind: string; revision: string; deletedAt: string; state: string }
export type TrashPage = { entries: TrashRecord[]; total: number; offset: number; limit: number }
export type SearchStatus = { indexing: boolean; indexedAt: string; files: number; warning?: string }
export type FileIndexStatus = { size: number; bodyLimit: number; state: 'indexed' | 'names_only' | 'too_large' | 'pending' | 'not_indexed' | 'error' }
export type SearchResult = { path: string; name: string; excerpt: string }
export type SearchResponse = { entries: SearchResult[]; truncated: boolean; limit: number; status: SearchStatus }
export type Principal = { id: number; admin: boolean; username: string; csrfToken: string; workspaceId: string }
export type FileContent = { path: string; content: string; revision: string; size: number; encoding: string; mtime: string; kind: string }
export type SaveSource = 'manual' | 'auto' | 'restore'
export type HistoryEntry = { id: string; fileId: string; path: string; revision: string; size: number; savedAt: string; source: SaveSource | 'api' | 'links'; authorId: number; words: number }
export type HistoryPage = { entries: HistoryEntry[]; total: number; offset: number; limit: number }
export type Entry = { name: string; path: string; kind: 'directory' | 'file'; size: number }
export type TreePage = { entries: Entry[]; total: number; offset: number; limit: number }
let csrf = ''
let workspaceScope = ''
export function pinWorkspace(scope: string) { if (workspaceScope && workspaceScope !== scope) throw new Error('工作区身份已变化，请重新加载页面'); workspaceScope = scope }
export function setCSRF(token: string) { csrf = token }
export async function request<T>(url: string, init: RequestInit = {}): Promise<T> {
  const response = await apiFetch(`/api/v1${url}`, { ...init, credentials: 'same-origin', headers: { ...(!url.startsWith('/auth/') && workspaceScope ? { 'X-Folio-Workspace': workspaceScope } : {}), ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...(init.method && !['GET', 'HEAD'].includes(init.method) ? { 'X-CSRF-Token': csrf } : {}), ...init.headers } })
  if (!response.ok) {
    const problem = await response.json().catch(() => ({ error: { code: 'http_error', message: `请求失败（${response.status}）` } }))
    if (problem.error?.code === 'workspace_changed') window.dispatchEvent(new Event('folio:workspace-changed'))
    if (response.status === 401 && url !== '/auth/login') window.dispatchEvent(new Event('folio:unauthenticated'))
    throw new ApiError(response.status, problem.error?.code ?? 'http_error', problem.error?.message ?? '请求失败', problem.error?.details)
  }
  return (response.status === 204 ? undefined : await response.json()) as T
}
export type UserAccount = { id: number; username: string; admin: boolean; enabled: boolean; quota: number; used: number | null; usageError?: string; trafficQuota: number; trafficUsed: number }
export type UserInput = { username: string; enabled: boolean; quota: number; password: string; trafficQuota: number }
export type SystemConfiguration = { limits: { Text: number; Image: number; PDF: number; Attachment: number; ImagePixels: number }; indexLimit: number }
export type SystemRuntimeStatus = { goVersion: string; platform: string; uptime: number; goroutines: number; cpus: number; openWorkspaces: number; indexedFiles: number; memory: Record<string, number>; lastPauseNs: number; sinceGC: number }
export type SystemDisk = Record<'workspace' | 'appData', { bytes: number; files: number; directories: number; total: number; available: number; volumeError?: string }>
export type TokenPermissions = { files: 'none' | 'read' | 'write'; search: 'none' | 'read' | 'write'; trash: 'none' | 'read' | 'write' }
export type AccessToken = { id: number; name: string; prefix: string; createdAt: number; expiresAt: number; lastUsedAt: number; permissions: TokenPermissions }
export type StorageDetails = { used: number; quota: number; categories: { key: string; bytes: number }[] }
export type TrafficUsage = { used: number; quota: number; resetAt: string; categories: Record<'notes' | 'attachments' | 'shares' | 'exports' | 'api', number> }
export type LinkEntry = { source: string; target: string; raw: string; line: number; column: number; start: number; end: number; kind: string; query: string; fragment: string; excerpt: string }
export type LinkPage<T> = { entries: T[]; truncated: boolean; status: SearchStatus }
export type MoveLinkPlan = { id: string; count: number; files: { source: string; path: string; changes: { old: string; new: string; line: number; reason?: string }[] }[] }
export type MoveLinkResult = { path: string; status: 'updated' | 'skipped' | 'failed'; reason?: string; backupId?: string; revision?: string }

export const api = {
  checkWorkspaceArchive: () => request<void>('/workspace/archive', { headers: { 'X-Folio-Traffic-Check': '1' } }),
  verifyErase: (password: string, signal: AbortSignal) => request<{ proof: string }>('/user/erase/verify', { method: 'POST', body: JSON.stringify({ password }), signal }),
  eraseWorkspace: (password: string, proof: string) => request<void>('/user/erase', { method: 'POST', body: JSON.stringify({ password, proof }) }),
  tokens: () => request<{ entries: AccessToken[] }>('/user/tokens'),
  createToken: (name: string, expiresAt: number, permissions: TokenPermissions) => request<AccessToken & { token: string }>('/user/tokens', { method: 'POST', body: JSON.stringify({ name, expiresAt, permissions }) }),
  deleteToken: (id: number) => request('/user/tokens/' + id, { method: 'DELETE' }),
  storageDetails: () => request<StorageDetails>('/workspace/storage'),
 systemConfiguration: () => request<SystemConfiguration>('/admin/settings'),
 saveSystemConfiguration: (value: SystemConfiguration) => request<SystemConfiguration>('/admin/settings', { method: 'PUT', body: JSON.stringify(value) }),
 systemStatus: () => request<SystemRuntimeStatus>('/admin/status'),
 systemDisk: () => request<SystemDisk>('/admin/disk'),
  usage: () => request<{ used: number; quota: number; traffic: TrafficUsage }>('/workspace/usage'),
  users: (q = '', offset = 0) => request<{ entries: UserAccount[]; total: number }>(`/admin/users?q=${encodeURIComponent(q)}&offset=${offset}&limit=20`),
  saveUser: (id: number, data: UserInput) => request<UserAccount>(id ? `/admin/users/${id}` : '/admin/users', { method: id ? 'PATCH' : 'POST', body: JSON.stringify(data) }),
  resetUserTraffic: (id: number) => request<void>(`/admin/users/${id}/traffic/reset`, { method: 'POST' }),
  // 已在浏览器内的草稿和像素可离线导出，本地处理不产生 HTTP 流量。
  checkExport: () => navigator.onLine ? request<void>('/exports') : Promise.resolve(),
  resetUserPassword: (id: number, password: string) => request(`/admin/users/${id}/password`, { method: 'POST', body: JSON.stringify({ password }) }),
  changePassword: (oldPassword: string, newPassword: string) => request('/auth/password', { method: 'POST', body: JSON.stringify({ oldPassword, newPassword }) }),
  purge: (id: string) => request(`/trash/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  search: (query: string, mode: 'names' | 'full', signal?: AbortSignal) => request<SearchResponse>(`/search?q=${encodeURIComponent(query)}&mode=${mode === 'names' ? 'names' : ''}`, { signal }),
  fileIndexStatus: (path: string, revision: string, signal?: AbortSignal) => request<FileIndexStatus>(`/search/file-status?path=${encodeURIComponent(path)}&revision=${encodeURIComponent(revision)}`, { signal }),
  searchStatus: () => request<SearchStatus>('/search/status'),
  backlinks: (path: string, signal?: AbortSignal) => request<LinkPage<LinkEntry>>(`/links/backlinks?path=${encodeURIComponent(path)}&limit=50`, { signal }),
  brokenLinks: (path = '', signal?: AbortSignal) => request<LinkPage<LinkEntry>>(`/links/broken?path=${encodeURIComponent(path)}&limit=50`, { signal }),
  unreferenced: (signal?: AbortSignal) => request<LinkPage<string>>('/links/unreferenced?limit=50', { signal }),
  rebuildIndex: () => request('/search/rebuild', { method: 'POST' }),
  me: () => request<Principal>('/auth/me'),
  login: async (username: string, password: string) => { const principal = await request<Principal>('/auth/login', { method: 'POST', body: JSON.stringify({ username, password }) }); setCSRF(principal.csrfToken); return principal },
  logout: () => request('/auth/logout', { method: 'POST' }),
  tree: (path: string, offset = 0, workspaceId?: string, signal?: AbortSignal) => request<TreePage>(`/workspace/tree?path=${encodeURIComponent(path)}&offset=${offset}`, { signal, headers: workspaceId ? { 'X-Folio-Workspace': workspaceId } : undefined }),
  textRevision: (path: string, signal?: AbortSignal) => request<{ path: string; revision: string }>(`/files/revision?path=${encodeURIComponent(path)}`, { signal }),
  entryRevision: (path: string, signal?: AbortSignal) => request<EntryRevision>(`/entries/revision?path=${encodeURIComponent(path)}`, { signal }),
  previewMoveLinks: (from: string, to: string, revision: string) => request<MoveLinkPlan>('/entries/move/link-preview', { method: 'POST', headers: { 'If-Match': `"${revision}"` }, body: JSON.stringify({ from, to }) }),
  move: (from: string, to: string, revision: string, linkPlan?: string, skipLinksFor?: string[]) => request<{ from: string; to: string; revision: string; links?: MoveLinkResult[] }>('/entries/move', { method: 'PATCH', headers: { 'If-Match': `"${revision}"` }, body: JSON.stringify({ from, to, linkPlan, skipLinksFor }) }),
  retryMoveLinks: (linkPlan: string, skipLinksFor: string[]) => request<MoveLinkResult[]>('/entries/move/link-retry', { method: 'POST', body: JSON.stringify({ linkPlan, skipLinksFor }) }),
  trash: (path: string, revision: string) => request<TrashRecord>(`/entries?path=${encodeURIComponent(path)}`, { method: 'DELETE', headers: { 'If-Match': `"${revision}"` } }),
  trashList: (offset = 0) => request<TrashPage>(`/trash?offset=${offset}`),
  restore: (id: string) => request<{ path: string }>(`/trash/${encodeURIComponent(id)}/restore`, { method: 'POST' }),
  metadata: (path: string, signal?: AbortSignal) => request<FileMetadata>(`/files/metadata?path=${encodeURIComponent(path)}`, { signal }),
  read: (path: string, signal?: AbortSignal) => request<FileContent>(`/files/content?path=${encodeURIComponent(path)}`, { signal }),
  write: (path: string, content: string, revision: string, source: SaveSource = 'manual') => request<{ revision: string }>(`/files/content?path=${encodeURIComponent(path)}`, { method: 'PUT', headers: { 'If-Match': `"${revision}"`, 'X-Folio-Save-Source': source }, body: JSON.stringify({ content, encoding: 'utf-8' }) }),
  history: (path: string, offset: number, signal?: AbortSignal) => request<HistoryPage>(`/files/history?path=${encodeURIComponent(path)}&offset=${offset}&limit=15`, { signal }),
  historyContent: (path: string, id: string, signal?: AbortSignal) => request<HistoryEntry & { content: string }>(`/files/history/content?path=${encodeURIComponent(path)}&id=${encodeURIComponent(id)}`, { signal }),
  restoreHistory: (path: string, id: string, revision: string) => request<{ revision: string }>(`/files/history/restore?path=${encodeURIComponent(path)}&id=${encodeURIComponent(id)}`, { method: 'POST', headers: { 'If-Match': `"${revision}"` } }),
  create: (path: string, content = '') => request<{ path: string; revision: string }>('/files', { method: 'POST', headers: { 'If-None-Match': '*' }, body: JSON.stringify({ path, content, encoding: 'utf-8' }) }),
  createCopy: async (path: string, content: string) => {
    const copyPath = path.replace(/(\.[^/.]+)?$/, `.本地-${crypto.randomUUID().slice(0, 12)}$1`)
    return request<{ path: string; revision: string }>('/files', { method: 'POST', headers: { 'If-None-Match': '*' }, body: JSON.stringify({ path: copyPath, content, encoding: 'utf-8' }) })
  },
  mkdir: (path: string) => request('/directories', { method: 'POST', body: JSON.stringify({ path }) }),
}
export function downloadDraft(path: string, source: string) {
  downloadBlob(path, new Blob([source], { type: 'text/plain;charset=utf-8' }))
}

export function downloadBlob(path: string, blob: Blob) {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a'); anchor.href = url; anchor.download = path.split('/').at(-1) ?? path; anchor.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function workspaceFileURL(route: string, path: string) { return `/api/v1/${route}?path=${encodeURIComponent(path)}${workspaceScope ? `&workspace=${encodeURIComponent(workspaceScope)}` : ''}` }
export const fileURL = (path: string, preview = false) => workspaceFileURL(preview ? 'files/preview' : 'files/download', path)
export const exportImageURL = (path: string) => workspaceFileURL('exports/image', path)
export const workspaceArchiveURL = () => `/api/v1/workspace/archive${workspaceScope ? `?workspace=${encodeURIComponent(workspaceScope)}` : ''}`
export async function uploadFile(file: File, directory: string, onProgress?: (percent: number) => void, imageOnly = false, signal?: AbortSignal): Promise<FileMetadata> {
  const [settings, usage] = await Promise.all([
    request<{ limits: UploadLimits }>('/settings', { signal }),
    request<{ used: number; quota: number }>('/workspace/usage', { signal }),
  ])
  const { limit, kind } = await uploadLimit(file, settings.limits, imageOnly)
  if (!Number.isFinite(limit) || limit <= 0 || !Number.isFinite(usage.used) || !Number.isFinite(usage.quota) || usage.used < 0 || usage.quota < 0) throw new Error('无法确认上传限制或剩余配额，请刷新后重试。')
  if (file.size > limit) throw new ApiError(413, 'too_large', uploadSizeMessage(file.name, file.size, kind, limit))
  const remaining = Math.max(0, usage.quota - usage.used)
  if (file.size > remaining) throw new ApiError(413, 'quota_exceeded', `「${file.name}」为 ${formatBytes(file.size)}，工作区仅剩 ${formatBytes(remaining)}；请清理回收站或联系管理员增加配额。`)
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', `/api/v1/uploads?directory=${encodeURIComponent(directory)}&image=${imageOnly}`)
    if (workspaceScope) xhr.setRequestHeader('X-Folio-Workspace', workspaceScope)
    xhr.withCredentials = true; xhr.setRequestHeader('X-CSRF-Token', csrf); xhr.timeout = 120_000
    const abort = () => xhr.abort()
    if (signal?.aborted) { reject(new Error('上传已取消')); return }
    signal?.addEventListener('abort', abort, { once: true })
    const finish = () => signal?.removeEventListener('abort', abort)
    xhr.upload.onprogress = (event) => { if (event.lengthComputable) onProgress?.(Math.round(event.loaded / event.total * 100)) }
    xhr.onerror = () => { finish(); setNetworkFailed(true); reject(new Error('未收到服务器的有效上传响应，可能是连接中断或服务提前拒绝；请检查目录确认结果后重试。')) }
    xhr.ontimeout = () => { finish(); reject(new Error('上传超时，请确认目录中的文件后重试')) }
    xhr.onabort = () => { finish(); reject(new Error('上传已取消，请确认服务端是否已接收文件')) }
    xhr.onload = () => {
      finish()
      setNetworkFailed(false)
      let body: FileMetadata & { error?: { code: string; message: string } }
      try { body = JSON.parse(xhr.responseText) } catch {
        if (xhr.status === 413) reject(new ApiError(413, 'too_large', '服务器或代理拒绝了上传：文件超过其允许的大小，请调整上传限制。'))
        else reject(new Error(`上传响应无效（${xhr.status}），请确认文件是否已接收`))
        return
      }
      if (xhr.status >= 200 && xhr.status < 300) resolve(body)
      else {
        if (body.error?.code === 'workspace_changed') window.dispatchEvent(new Event('folio:workspace-changed'))
        if (xhr.status === 401) window.dispatchEvent(new Event('folio:unauthenticated'))
        reject(new ApiError(xhr.status, body.error?.code ?? 'upload_failed', body.error?.message ?? '上传失败'))
      }
    }
    const form = new FormData(); form.append('file', file); xhr.send(form)
})
}
