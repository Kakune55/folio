import { hasJsonTree, isEditableViewer } from '../../services/viewer'
import { SharePasswordInput } from './SharePasswordInput'
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link, useSearchParams } from 'react-router'
import { Button } from '../../components/ui/button'
import { AttachmentDownload } from '../../components/AttachmentDownload'
import { OfflineBanner } from '../../components/ui/offline-banner'
import { Login } from '../auth/Login'
import type { FileMetadata, Principal } from '../../services/api'
import { apiFetch } from '../../services/connectivity'
import { publicRequest, shareFileURL } from './api'
import type { Share, ShareFile } from './api'
import { ShareImportDialog } from './ShareImportDialog'
import { challengeError, solveShareChallenge } from './shareChallenge'
import { useTheme } from '../../app/useTheme'
import { notify } from '../../stores/notifications'
import PdfViewer from '../../viewers/PdfViewer'
import { MediaViewer } from '../../viewers/MediaViewer'
import { MarkupPreview } from '../../viewers/MarkupPreview'
const SharedMarkdown = lazy(() => import('./SharedMarkdown'))
const JsonTree = lazy(() => import('../../editors/json/JsonTree'))

export default function SharePage({ id }: { id: string }) {
 useTheme()
 const [params, setParams] = useSearchParams()
 const [record, setRecord] = useState<Share>(), [password, setPassword] = useState('')
 const entering = useRef(false)
 const [busy, setBusy] = useState(false), [error, setError] = useState('')
 const [proof, setProof] = useState<string | null>()
 const [challengeAttempt, setChallengeAttempt] = useState(0)
 const pendingPassword = useRef<string | undefined>(undefined)
 const [login, setLogin] = useState(false)
 const [importTarget, setImportTarget] = useState<{ file: ShareFile; principal: Principal; includeAttachments: boolean } | null>(null)
 const [showSource, setShowSource] = useState(false), [imageError, setImageError] = useState(false)
 const info = useQuery({ queryKey: ['public-share', id], queryFn: () => publicRequest<{ protected: boolean; challenge?: boolean }>(id), retry: false })
 const principal = useQuery({ queryKey: ['share-principal'], queryFn: async () => {
   const response = await apiFetch('/api/v1/auth/me', { credentials: 'same-origin' }).catch(() => {throw new Error('无法确认登录状态，请检查连接后重试。')})
  if (response.status === 401) return null
  if (!response.ok) throw new Error('无法确认登录状态，请重试。')
  return response.json() as Promise<Principal>
 }, retry: false, refetchOnWindowFocus: true })
 // 刷新仅检查既有访问资格；不自动消耗访问次数，也不会触发密码验证。
 useEffect(() => { const controller = new AbortController();void publicRequest<Share>(`${id}/manifest`, undefined, controller.signal).then(setRecord).catch(() => {});return () => controller.abort() }, [id])
 const file = record?.files.find(file => file.id === params.get('file')) ?? record?.files.find(file => file.path === record.root)
 const metadata = useQuery({ queryKey: ['public-file-metadata', id, record?.version, file?.id], enabled: !!record && !!file, queryFn: () => publicRequest<FileMetadata>(`${id}/files/${file!.id}/metadata`), retry: false, refetchOnWindowFocus: true, refetchInterval: record?.mode === 'live' ? 10000 : false })
 const content = useQuery({ queryKey: ['public-file-content', id, record?.version, file?.id, metadata.data?.mtime, metadata.data?.size], enabled: !!record && !!file && isEditableViewer(metadata.data?.viewer ?? ''), queryFn: () => publicRequest<{ content: string; html: string }>(`${id}/files/${file!.id}/content`), retry: false })
 const previewURL = file ? `${shareFileURL(id, file.id, 'preview')}?v=${encodeURIComponent(metadata.data?.mtime ?? '')}` : ''
 const select = (value: string) => {setParams({ file: value });setShowSource(false);setImageError(false)}
 const retryChallenge = useCallback(() => {setProof(undefined);setChallengeAttempt(attempt => attempt + 1)}, [])
 const submitEnter = useCallback(async (code: string, altcha?: string) => {
  if (entering.current) return
  entering.current = true;setBusy(true);setError('')
  try {
   setRecord(await publicRequest<Share>(`${id}/enter`, { password: code, altcha }))
   setPassword('')
  } catch (e) {
   setError(e instanceof Error ? e.message : '无法进入分享')
   if (altcha) retryChallenge()
  } finally {
   entering.current = false;setBusy(false)
  }
 }, [id, retryChallenge])
 const challengeRequired = info.data?.challenge === true
 const shouldSolve = challengeRequired && !record && !info.error
 useEffect(() => {
  if (!shouldSolve) return
  const controller = new AbortController()
  void solveShareChallenge(controller.signal).then(payload => {
   if (controller.signal.aborted) return
   setProof(payload)
   const code = pendingPassword.current
   pendingPassword.current = undefined
   if (code !== undefined) void submitEnter(code, payload)
  }).catch(() => {if (!controller.signal.aborted) setProof(null)})
  return () => controller.abort()
 }, [shouldSolve, challengeAttempt, submitEnter])
 const verifying = busy || (challengeRequired && proof === undefined)
 const proofFailed = challengeRequired && proof === null
 const formError = proofFailed ? challengeError : error
 const enter = () => {
  if (proofFailed) {setError('');retryChallenge()}
  else if (!verifying) void submitEnter(password, challengeRequired ? proof ?? undefined : undefined)
 }
 const changePassword = (value: string) => {
  setPassword(value);setError('')
  pendingPassword.current = undefined
  if (value.length !== 6 || value === password) return
  if (!challengeRequired) void submitEnter(value)
  else if (proof) void submitEnter(value, proof)
  else pendingPassword.current = value
 }
 if (login) return <><Button className="share-login-back" onClick={() => setLogin(false)}>返回分享</Button><Login expired={false} onLogin={() => window.location.reload()} /></>
  return <main className="public-share"><header className="share-page-header"><Link className="share-brand" to="/"><span className="brand-mark">f</span>Folio</Link><span>文件分享</span><div className="share-header-actions">{principal.data ? <Link className="button" to="/">我的工作区</Link> : <Button onClick={() => setLogin(true)}>登录</Button>}</div></header>
   <OfflineBanner />
  {!record ? <section className="share-entry"><h1>打开分享</h1>{info.isPending ? <p role="status">正在检查分享…</p> : info.error ? <p role="alert">{info.error.message}<Button onClick={() => void info.refetch()}>重试</Button></p> : <form onSubmit={e => {e.preventDefault();enter()}}>{info.data?.protected && <><label htmlFor="access-password">六位数字访问密码</label><SharePasswordInput value={password} onChange={changePassword} disabled={busy} invalid={!!formError} /></>}{formError && <p id="share-access-error" className="form-error" role="alert">{formError}</p>}<Button variant="primary" type="submit" disabled={verifying} formNoValidate={proofFailed || undefined}>{verifying ? '正在验证…' : '进入分享'}</Button></form>}</section> : <>
     <div className="share-content-heading"><div><h1>{record.title}</h1><p>{record.mode === 'snapshot' ? '分享快照' : '实时内容'} · {record.files.length} 个文件</p></div><div className="share-content-actions"><Button variant="outline" disabled={!principal.data || !file || busy || !!metadata.error} title={principal.data ? '创建独立副本，不覆盖已有文件' : '登录后可保存到自己的工作区'} onClick={() => {if (principal.data && file) setImportTarget({ file, principal: principal.data, includeAttachments: file.path === record.root })}}>保存到我的工作区</Button>{file && <AttachmentDownload className="button button-outline" href={shareFileURL(id, file.id, 'download')}>下载当前文件</AttachmentDownload>}</div></div>
   {principal.error && <p role="alert">{principal.error.message}<Button onClick={() => void principal.refetch()}>重试登录状态</Button></p>}
   <div className="share-reader-layout">{record.files.length > 1 && <nav className="share-files" aria-label="分享中的文件">{record.files.map(entry => <button key={entry.id} aria-current={file?.id === entry.id ? 'page' : undefined} onClick={() => select(entry.id)}>{entry.path}</button>)}</nav>}
   <section className="share-reader" aria-label="分享内容">{file && <div className="share-file-heading"><span>{file.path}</span><Button onClick={() => {setImageError(false);void metadata.refetch();void content.refetch()}}>刷新内容</Button>{metadata.data && (metadata.data.viewer === 'markdown' || hasJsonTree(metadata.data.viewer, file.path)) && <Button aria-pressed={showSource} onClick={() => setShowSource(value => !value)}>{showSource ? metadata.data.viewer === 'markdown' ? '查看预览' : '查看树形' : '查看源码'}</Button>}</div>}
    {metadata.isPending && <p role="status">正在读取文件…</p>}
    {(metadata.error || content.error) && <div role="alert"><p>{metadata.error?.message ?? content.error?.message}</p><Button onClick={() => {pendingPassword.current = undefined;setProof(undefined);setRecord(undefined);void info.refetch();setError('请重新进入分享；若已暂停或过期，将无法继续读取。')}}>重新检查分享</Button></div>}
    {metadata.data && !metadata.error && <Suspense fallback={<p role="status">正在加载预览…</p>}>
     {isEditableViewer(metadata.data.viewer) ? content.isPending ? <p role="status">正在读取正文…</p> : content.data && (metadata.data.viewer === 'markdown' && !showSource ? <div onClick={event => {
      const a = event.target instanceof Element ? event.target.closest('a') : null;if (!a) return
      const href = a.getAttribute('href') ?? '';if (href.startsWith('?file=')) {event.preventDefault();const next = new URLSearchParams(href.slice(1)).get('file');if (next && record.files.some(file => file.id === next)) select(next)}
      else if (href === '#not-included') {event.preventDefault();notify.info('此文件未包含在分享中。')}
      else if (/^https?:\/\//i.test(href)) {event.preventDefault();window.open(href, '_blank', 'noopener,noreferrer')}
     }}><SharedMarkdown html={content.data.html} /></div> : hasJsonTree(metadata.data.viewer, file!.path) && !showSource ? <JsonTree source={content.data.content} /> : <>
      {metadata.data.viewer === 'text' && <MarkupPreview key={file!.id} path={file!.path} readSource={() => content.data!.content} />}
      <pre className="shared-source">{content.data.content}</pre>
     </>) : metadata.data.viewer === 'image' ? <div className="shared-image">{imageError ? <p role="alert">图片无法加载，分享可能已失效，请重新检查分享。</p> : <img src={previewURL} alt={file!.path} onError={() => setImageError(true)} />}</div>
      : metadata.data.viewer === 'pdf' ? <PdfViewer url={previewURL} title={file!.path} />
      : metadata.data.viewer === 'audio' || metadata.data.viewer === 'video' ? <MediaViewer key={previewURL} kind={metadata.data.viewer} url={previewURL} title={file!.path} />
      : <p>此类型提供原件下载，不执行或解压文件。</p>}
    </Suspense>}
   </section></div>
  </>}
  <ShareImportDialog shareId={id} target={importTarget} onClose={() => setImportTarget(null)} />
 </main>
}
