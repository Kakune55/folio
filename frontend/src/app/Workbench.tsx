import { isEditableViewer, hasRichMode, hasJsonTree } from '../services/viewer'
import { ShareDialog } from '../features/sharing/ShareDialog'
import { DiffView } from '../components/diff/DiffView'
import { AppearanceDialog } from '../features/appearance/AppearanceDialog'
import { useAppearance } from '../stores/appearance'
import { createDocumentImageLoads } from '../stores/image-trust'
import type { createImageTrust } from '../stores/image-trust'
import type { CSSProperties } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { useTabRestore } from '../features/tabs/useTabRestore'
import { useTabMotion } from '../features/tabs/useTabMotion'
import { TabMenu } from '../features/tabs/TabMenu'
import type { CloseTabsAction } from '../features/tabs/TabMenu'
import type { SearchTarget, SearchLocated } from '../features/search/location'
import { DialogContent, DialogExitSnapshot } from '../components/ui/dialog-content'
import { Component, Suspense, useMemo, useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import * as Dialog from '@radix-ui/react-dialog'
import * as Menu from '@radix-ui/react-dropdown-menu'
import { ArrowDownToLine, BookOpen, Braces, Camera, Check, ChevronRight, CircleUser, FilePlus2, FileText, FolderPlus, History, Info, Keyboard, ListTree, LogOut, Monitor, Moon, MoreHorizontal, PanelLeft, RefreshCw, Save, Search, Settings, Share2, SlidersHorizontal, Sun, Table2, Trash2, Type, Upload, Users, X } from 'lucide-react'
import { Button } from '../components/ui/button'
import { AttachmentDownload } from '../components/AttachmentDownload'
import { OfflineBanner } from '../components/ui/offline-banner'
import { api, ApiError, downloadDraft, uploadFile, fileURL } from '../services/api'
import { ExportMenu } from '../features/export/ExportMenu'
import { AccountControls } from '../features/auth/AccountControls'
import type { Principal, FileContent } from '../services/api'
import { workspace } from '../sessions/current'
import { reloadCleanSession, reloadConflictSession } from '../sessions/reconcile'
import { useExternalChanges } from '../features/explorer/useExternalChanges'
import { RemoteChangeNotices } from '../features/explorer/RemoteChangeNotices'
import { useUI } from '../stores/ui'
import { DocumentSidePanel, documentPanelTabs, readDocumentPanelWidth, saveDocumentPanelWidth, type DocumentPanelTab } from './DocumentSidePanel'
import { getDraftManager } from '../sessions/drafts'
import { DraftRecovery } from '../features/recovery/DraftRecovery'
import { SaveAsDialog } from '../components/save-as/SaveAsDialog'
import { copyName } from '../components/save-as/save-as'
import { FileStatus, useFileStatus } from '../features/search/FileStatus'
import { readingPositionKey } from '../sessions/reading-position'
import type { WordCount } from '../editors/codemirror/word-count'
import { SearchDialog } from '../features/search/SearchDialog'
import { useMobile } from './useMobile'
import { uploadQueue } from '../sessions/uploads'
import type { PendingUpload } from '../sessions/uploads'
import { UploadFailures } from '../features/explorer/UploadFailures'
import { ExplorerPanel } from '../features/explorer/ExplorerPanel'
import { FileIcon } from '../features/explorer/FileIcon'
import { Explorer } from '../features/explorer/Explorer'
import { TrashDialog } from '../features/explorer/TrashDialog'
import { useEntryOperations } from '../features/explorer/useEntryOperations'
import { LinkReport, LinksPanel } from '../features/links/LinksPanel'
import { HistoryPanel } from '../features/history/HistoryPanel'
import { FestiveCharm, FestiveCorner, FestiveGarland, FestiveScene, FestiveShower, useFestival } from '../features/festive/Festive'
import type { LinkEntry } from '../services/api'
import type { Session } from '../sessions/workspace'
import { DocumentEditor } from '../editors/registry'
import { MarkupPreview } from '../viewers/MarkupPreview'
import { imageMarkdown, relativeFileLink, resolveFileLink } from '../editors/bridge'
import type { EditorBridge } from '../editors/bridge'
import { ImagePreviewDialog, type ImagePreviewFile } from '../viewers/ImagePreviewDialog'
import { notify } from '../stores/notifications'
import { defaultName, kindOfName, renameForKind, renameForSeparator, separatorOfName, stemLength, uniqueName, type FileKind, type Separator } from '../features/explorer/file-kinds'
const separatorOptions: { separator: Separator; title: string }[] = [{ separator: 'tab', title: '制表符' }, { separator: 'comma', title: '逗号' }, { separator: 'semicolon', title: '分号' }, { separator: 'pipe', title: '竖线' }]
const fileKindOptions = [{ kind: 'note', sample: 'a.md', title: '笔记' }, { kind: 'table', sample: 'a.tsv', title: '表格' }, { kind: 'other', sample: 'a.txt', title: '其他' }] as const

const basename = (path: string) => path.split('/').at(-1) ?? path
const isSessionBusy = (session: Session) => session.composing || session.pendingUploads > 0 || session.locked || session.state === 'saving'
const saveLabels = { saved: '已保存', dirty: '未保存', saving: '正在保存…', error: '保存失败 · 草稿已保留', conflict: '版本冲突 · 草稿已保留' }
const themeOptions = [
  { value: 'light', label: '浅色', Icon: Sun },
  { value: 'dark', label: '深色', Icon: Moon },
  { value: 'system', label: '跟随系统', Icon: Monitor },
] as const

class EditorBoundary extends Component<{ children: ReactNode; retry: () => void }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  render() { return this.state.failed ? <div className="editor-error" role="alert"><p>编辑器加载失败。草稿仍保留，可下载或重试源码模式。</p><Button variant="outline" onClick={this.props.retry}>重试源码模式</Button></div> : this.props.children }
}

export default function Workbench({ onLogout, workspaceId, principal, imageTrust }: { onLogout: () => void; workspaceId: string; principal: Principal; imageTrust: ReturnType<typeof createImageTrust> }) {
  useSyncExternalStore(workspace.subscribe, workspace.snapshot)
  const tabRestore = useTabRestore(workspaceId, principal.id)
  const { tabsRef, markNewTab, removeWithMotion } = useTabMotion()
  const client = useQueryClient()
  const { activePath, sidebar, theme, open, toggleSidebar, setSidebar, setTheme } = useUI()
  const { width, fontSize } = useAppearance()
  const [sharingPath, setSharingPath] = useState<string | null>(null)
  const [appearanceOpen, setAppearanceOpen] = useState(false)
  const documentImageLoads = useMemo(() => new WeakMap<Session, ReturnType<typeof createDocumentImageLoads>>(), [imageTrust])
  const mobile = useMobile()
  const route = useLocation()
  const navigate = useNavigate()
  const current = workspace.has(activePath) ? workspace.get(activePath) : undefined
  const fileStatus = useFileStatus(current)
  const [wordCount, setWordCount] = useState<{ id: string; generation: number; count: WordCount }>()
  const onWordCount = useCallback((id: string, generation: number, count: WordCount) => setWordCount({ id, generation, count }), [])
  const imageOwner = current ? `${current.id}:${current.generation}:${current.path}:${current.mode}` : ''
  const json = current && hasJsonTree(current.viewer, current.path)
  const canSwitchMode = current && (json || hasRichMode(current.viewer))
  const richLabel = json ? '树形' : current?.viewer === 'table' ? '表格' : '实时预览'
  const RichIcon = json ? ListTree : current?.viewer === 'table' ? Table2 : BookOpen
  const formatOwner = current ? `${current.id}:${current.generation}` : ''
  const [mobileFormats, setMobileFormats] = useState({ owner: '', open: false })
  const formatsOpen = mobileFormats.owner === formatOwner && mobileFormats.open
  const [imagePreview, setImagePreview] = useState<{ owner: string; file?: ImagePreviewFile }>({ owner: imageOwner })
  if (imagePreview.owner !== imageOwner) setImagePreview({ owner: imageOwner })
  const manager = useMemo(() => getDraftManager(workspaceId, workspace), [workspaceId])
  const recovery = useSyncExternalStore(manager.subscribe, manager.snapshot)
  const draftCacheLabel = current?.dirty && isEditableViewer(current.viewer) ? recovery.phase === 'ready' ? '本机恢复副本已更新' : recovery.phase === 'failed' ? '本机恢复副本不可用' : '正在更新本机恢复副本…' : undefined
  const recoveryTitle = recovery.entries.length > 0 ? `浏览器恢复稿：${recovery.entries.length}` : undefined
  const [recoveryOpen, setRecoveryOpen] = useState(false)
  useEffect(() => { manager.start() }, [manager])
  const [directory, setDirectory] = useState('')
  const [trashOpen, setTrashOpen] = useState(false)
  const [panelTab, setPanelTab] = useState<DocumentPanelTab | null>(null)
  const [panelWidth, setPanelWidth] = useState(readDocumentPanelWidth)
  const [outlineTarget, setOutlineTarget] = useState<HTMLDivElement | null>(null)
  const panelActions = useRef<HTMLDivElement>(null)
  const accountTrigger = useRef<HTMLButtonElement>(null)
  useEffect(() => { saveDocumentPanelWidth(panelWidth) }, [panelWidth])
  const [linkReportOpen, setLinkReportOpen] = useState(false)
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const [closingTabs, setClosingTabs] = useState(false)
  const closingTabsRef = useRef(false)
  const [searchOpen, setSearchOpen] = useState(false)
  const [focusPath, setFocusPath] = useState<string | null>(null)
  const [searchTarget, setSearchTarget] = useState<SearchTarget>()
  const searchSequence = useRef(0)
  const festival = useFestival()
  const [notice, setNotice] = useState('')
  const cameraInput = useRef<HTMLInputElement>(null)
  const uploadInput = useRef<HTMLInputElement>(null)
  const [uploading, setUploading] = useState(false)
  const uploads = useSyncExternalStore(uploadQueue.subscribe, uploadQueue.snapshot)
  const [discardUpload, setDiscardUpload] = useState<PendingUpload>()
  const [loading, setLoading] = useState(false)
  const [createKind, setCreateKind] = useState<'file' | 'directory' | null>(null)
  const [createParent, setCreateParent] = useState('')
  const [name, setName] = useState('')
  const [createError, setCreateError] = useState('')
  const [busy, setBusy] = useState(false)
  const [editorAttempt, setEditorAttempt] = useState(0)
  const [comparison, setComparison] = useState<{ session: Session; path: string; generation: number }>()
  const [comparisonError, setComparisonError] = useState('')
  const [comparisonLoading, setComparisonLoading] = useState(false)
  const [saveAsOpen, setSaveAsOpen] = useState(false)
  const comparisonAction = useRef(false)
  const useMineButton = useRef<HTMLButtonElement>(null)
  const comparisonSequence = useRef(0)
  const external = useExternalChanges(workspaceId)
  const [remote, setRemote] = useState<FileContent>()
  const requestSequence = useRef(0)
  const onBlocked = useCallback((message: string) => setNotice(message), [setNotice])
  const onSearchLocated = useCallback<SearchLocated>((target, found) => {
    if (target.id !== searchSequence.current) return
    setSearchTarget(undefined)
    if (!found && target.contentMatch) notify.info(target.location ? '索引位置与当前正文不符，未定位到链接。请保存或重建索引后重试。' : '当前正文中未找到该关键词，文件可能已修改；Markdown 标记中的命中可切换源码后重搜。')
  }, [])
  const availablePanelTabs = documentPanelTabs.filter(({ id }) => id === 'links' ? current?.viewer !== 'table' :
    current && isEditableViewer(current.viewer) && (id === 'history' || (!json && current.viewer !== 'table') || current.mode === 'source'))

  const operations = useEntryOperations({
    uploading, onNotice: onBlocked, onRecovery: () => setTrashOpen(true),
    onRemap: (from, to) => {
      const active = useUI.getState().activePath
      if (active === from || active.startsWith(`${from}/`)) open(to + active.slice(from.length))
      setDirectory((current) => current === from || current.startsWith(`${from}/`) ? to + current.slice(from.length) : current)
    },
    onDelete: (path) => {
      const active = useUI.getState().activePath
      if (active === path || active.startsWith(`${path}/`)) open(workspace.list().at(-1)?.path ?? '')
      setDirectory((current) => current === path || current.startsWith(`${path}/`) ? path.split('/').slice(0, -1).join('/') : current)
    },
  })

  const openFile = useCallback(async (path: string) => {
    setSearchTarget((target) => target?.path === path ? target : undefined)
    const sequence = ++requestSequence.current
    setNotice('')
    if (workspace.has(path)) { open(path); if (window.matchMedia('(max-width: 767px)').matches) setSidebar(false); setLoading(false); return }
    setLoading(true)
    try {
      const metadata = await api.metadata(path)
      const file = isEditableViewer(metadata.viewer) ? await api.read(path) : undefined
      if (sequence !== requestSequence.current) return
      if (!workspace.has(path)) markNewTab(path)
      workspace.add({ path, source: file?.content ?? '', revision: file?.revision ?? '', viewer: metadata.viewer, metadata, mode: hasRichMode(metadata.viewer) ? 'rich' : 'source' })
      open(path); if (window.matchMedia('(max-width: 767px)').matches) setSidebar(false)
    } catch (error) { if (sequence === requestSequence.current) notify.error(error instanceof Error ? error.message : '文件打开失败') }
    finally { if (sequence === requestSequence.current) setLoading(false) }
  }, [open, setNotice, setLoading, setSidebar, markNewTab])

  const locateLink = (entry: LinkEntry) => {
    const id = ++searchSequence.current
    void openFile(entry.source).then(() => {
      if (id === searchSequence.current && useUI.getState().activePath === entry.source) {
        setSearchTarget({ id, path: entry.source, query: entry.raw, contentMatch: true, location: { line: entry.line, column: entry.column } })
      }
    })
  }

  useEffect(() => {
    if (!focusPath || activePath !== focusPath || loading || searchOpen) return
    const root = document.querySelector('.document-panel')
    if (!root) return
    const focus = () => {
      const editor = root.querySelector<HTMLElement>('[role="textbox"]')
      if (!editor || editor.closest('[inert]') || getComputedStyle(editor).visibility === 'hidden' || document.querySelector('[role="dialog"]')) return
      editor.focus(); setFocusPath(null)
    }
    const observer = new MutationObserver(focus)
    observer.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ['style', 'inert', 'aria-busy'] })
    observer.observe(document.body, { childList: true })
    const frame = requestAnimationFrame(focus)
    const timeout = setTimeout(() => setFocusPath(null), 5000)
    return () => { observer.disconnect(); cancelAnimationFrame(frame); clearTimeout(timeout) }
  }, [focusPath, activePath, loading, searchOpen])

  const externalImages = useMemo(() => {
    if (current?.viewer !== 'markdown') return
    const loads = documentImageLoads.get(current) ?? createDocumentImageLoads(imageTrust)
    documentImageLoads.set(current, loads)
    return loads
  }, [current, documentImageLoads, imageTrust])
  const bridge = useMemo<EditorBridge | undefined>(() => current?.viewer === 'markdown' ? {
    reference: (entry) => {
      if (entry.kind !== 'file') { notify.info('请拖入文件，暂不支持插入目录引用。'); return }
      if (current.locked || workspace.isLocked(current.path) || workspace.isLocked(entry.path)) { notify.info('相关文件正在处理操作，请稍后再插入引用。'); return }
      return { url: relativeFileLink(current.path, entry.path), alt: entry.name, image: /\.(png|apng|jpe?g|webp|gif|avif|bmp|ico)$/i.test(entry.name) }
    },
    beginUpload: () => workspace.beginUpload(current.path),
    endUpload: () => workspace.endUpload(current.path),
    upload: async (file) => {
      const extension = /\.(png|apng|jpg|jpeg|webp|gif|avif|bmp|ico)$/i.exec(file.name)?.[1] ?? ({ 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif', 'image/avif': 'avif', 'image/bmp': 'bmp', 'image/x-icon': 'ico', 'image/apng': 'apng' } as Record<string, string>)[file.type] ?? 'png'
      const named = new File([file], `image-${crypto.randomUUID().slice(0, 12)}.${extension}`, { type: file.type })
      const parent = current.path.split('/').slice(0, -1).join('/')
      const pending = uploadQueue.add(named, parent, true)
      pending.onUploaded = (path) => {
        if (!workspace.has(current.path) || workspace.get(current.path) !== current || current.locked) throw new Error(`图片已上传到「${path}」，原笔记已关闭或正在处理文件操作，请重新打开笔记后手动插入引用。`)
        if (!workspace.appendAttachment(current.path, imageMarkdown(relativeFileLink(current.path, path), file.name))) throw new Error(`图片已上传到「${path}」，原笔记输入法候选尚未确认或正在处理，请确认后从文件列表插入。`)
      }
      const notification = notify.loading(`${basename(current.path)}：正在上传图片`, { progress: 0 })
      try {
        const metadata = await uploadFile(named, parent, (percent) => notify.update(notification, { progress: percent }), true)
        uploadQueue.remove(pending.id)
        void client.invalidateQueries({ queryKey: ['tree'] }); notify.success(`${basename(current.path)}：图片已上传。`, { id: notification })
        return relativeFileLink(current.path, metadata.path)
      } catch (error) {
        notify.dismiss(notification)
        uploadQueue.fail(pending.id, error instanceof Error ? error.message : '图片上传失败')
        throw error
      }
    },
    imageURL: (href) => { try { return fileURL(resolveFileLink(current.path, href), true) } catch { return '' } },
    externalImages,
    previewImage: (href, label, loadedExternal) => {
      if (current.composing || current.compositionInterrupted) { notify.info('请先确认或取消输入法候选，再放大图片。'); return }
      const owner = `${current.id}:${current.generation}:${current.path}:${current.mode}`
      if (loadedExternal) {
        if (externalImages?.allowed(loadedExternal)) setImagePreview({ owner, file: { url: loadedExternal.href, downloadURL: loadedExternal.href, label, external: true } })
        return
      }
      try {
        const path = resolveFileLink(current.path, href)
        setImagePreview({ owner, file: { url: fileURL(path, true), downloadURL: fileURL(path), label } })
      } catch (error) { notify.error(error instanceof Error ? error.message : '图片地址不可用。') }
    },
    openLink: (href) => {
      try {
        if (/^https?:\/\//i.test(href)) { const url = new URL(href); window.open(url.href, '_blank', 'noopener,noreferrer'); return }
        void openFile(resolveFileLink(current.path, href))
      } catch (error) { notify.error(error instanceof Error ? error.message : '此链接不受支持') }
    },
    detachedImage: (url, alt) => {
      if (!workspace.appendAttachment(current.path, imageMarkdown(url, alt))) setNotice(`图片已上传为「${alt}」，原笔记有未确认输入或正在处理，未自动插入；请从文件列表插入。`)
    },
  } : undefined, [current, client, openFile, setNotice, externalImages])
  const uploadAttachments = async (files: File[], retry?: PendingUpload[]) => {
    if (uploading || files.length === 0) return
    const entries = retry ?? files.map((file) => uploadQueue.add(file, directory))
    if (retry) retry.forEach((entry) => uploadQueue.retry(entry.id, directory))
    setUploading(true)
    const failures: string[] = []
    let completed = 0
    const notification = notify.loading('正在上传文件', { progress: 0 })
    try {
      for (const [index, entry] of entries.entries()) {
        const file = entry.file
        try {
          const metadata = await uploadFile(file, directory, (percent) => notify.update(notification, { message: `正在上传 ${file.name}`, progress: (index + percent / 100) / entries.length * 100 }), entry.imageOnly)
          try { entry.onUploaded?.(metadata.path) } catch (error) { failures.push(error instanceof Error ? error.message : `图片已上传到「${metadata.path}」，引用插入失败，请手动插入。`) }
          uploadQueue.remove(entry.id); completed++; void client.invalidateQueries({ queryKey: ['tree'] })
        } catch (error) { const message = error instanceof Error ? error.message : '上传失败'; uploadQueue.fail(entry.id, message); failures.push(`${file.name}：${message}`) }
      }
      if (failures.length) {
        notify.dismiss(notification)
        setNotice(`已上传 ${completed} 个文件。以下项目需要处理，请核对提示：${failures.join('；')}`)
      } else notify.success(`已上传 ${completed} 个文件。`, { id: notification })
    } finally { setUploading(false); if (uploadInput.current) uploadInput.current.value = ''; if (cameraInput.current) cameraInput.current.value = '' }
  }

  const closeFile = useCallback(async (session: Session, focusAfter = true) => {
    const path = session.path
    if (!workspace.has(path) || workspace.get(path) !== session) return false
    if (!(await workspace.flush(path))) { setNotice('此文件尚未保存或仍有未完成操作，已保留标签页。请重试保存或先处理冲突。'); return false }
    if (!workspace.has(path) || workspace.get(path) !== session || session.path !== path) return false
    if (removeWithMotion(path, () => workspace.remove(path))) {
      setSearchTarget((target) => target?.path === path ? undefined : target)
      if (useUI.getState().activePath === path) open(workspace.list().at(-1)?.path ?? '')
      if (focusAfter) requestAnimationFrame(() => (document.querySelector<HTMLButtonElement>('.tabs [role="tab"][aria-selected="true"]') ?? document.getElementById('explorer-toggle'))?.focus())
      return true
    }
    setNotice('文件仍有未完成操作，已保留标签页。')
    return false
  }, [open, removeWithMotion])

  const closeTabs = useCallback(async (action: CloseTabsAction, anchor: Session) => {
    if (closingTabsRef.current) return
    const files = workspace.list(), index = files.indexOf(anchor)
    if (index < 0) return
    const saved = (file: Session) => !file.composing && !file.dirty && file.state === 'saved' && !file.pendingUploads && !file.locked
    const targets = files.filter((file, position) => action === 'one' ? file === anchor : action === 'others' ? file !== anchor : action === 'right' ? position > index : action === 'saved' ? saved(file) : true)
    closingTabsRef.current = true; setClosingTabs(true)
    let retained = 0
    try {
      for (const session of targets) {
        if (!workspace.has(session.path) || workspace.get(session.path) !== session) continue
        // 关闭已保存仅处理仍然干净的会话，执行期间新增的输入不能被顺带保存并关闭。
        if (action === 'saved' && !saved(session)) continue
        if (!(await closeFile(session, false))) retained++
      }
      if (retained) setNotice(`${retained} 个标签页因保存失败、冲突或未完成操作而保留，请处理后重试。`)
    } catch (error) { setNotice(`关闭标签页未完成，未关闭的正文仍保留：${error instanceof Error ? error.message : '未知错误'}`) }
    finally {
      closingTabsRef.current = false; setClosingTabs(false)
      requestAnimationFrame(() => (document.querySelector<HTMLButtonElement>('.tabs [role="tab"][aria-selected="true"]') ?? document.getElementById('explorer-toggle'))?.focus())
    }
  }, [closeFile])

  const readComparison = useCallback(async (path: string, changed = false) => {
    const sequence = ++comparisonSequence.current
    const message = '磁盘版本又有变化，请重新确认'
    setRemote(undefined); setComparisonError(changed ? message : ''); setComparisonLoading(true)
    try { const file = await api.read(path, AbortSignal.timeout(10_000)); if (sequence === comparisonSequence.current) setRemote(file) }
    catch (error) { if (sequence === comparisonSequence.current) setComparisonError(changed ? message : error instanceof Error ? error.message : '磁盘版本读取失败') }
    finally { if (sequence === comparisonSequence.current) setComparisonLoading(false) }
  }, [])
  const loadComparison = useCallback(async (target?: Session) => {
    const session = target ?? current
    if (!session) return
    setComparison({ session, path: session.path, generation: session.generation })
    await readComparison(session.path)
  }, [current, readComparison])
  const handleSave = useCallback(async (path: string) => {
    if (!workspace.has(path)) return
    const session = workspace.get(path)
    if (session.composing) { setNotice('请先确认或取消输入法候选，再保存。'); return }
    workspace.confirmComposition(path)
    const saved = await workspace.save(path)
    if (!saved && workspace.has(path) && workspace.get(path) === session && useUI.getState().activePath === path && (session.state === 'conflict' || session.external)) await loadComparison(session)
  }, [loadComparison, setNotice])

  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => { if (!workspace.isErased() && (uploading || uploads.length || workspace.list().some((session) => session.composing || session.dirty || session.pendingUploads > 0 || session.state === 'saving'))) event.preventDefault() }
    const keydown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return
      if (location.pathname !== '/') return
      const key = event.key.toLowerCase(), modifier = event.ctrlKey || event.metaKey
      if (document.querySelector('[role="dialog"]')) {
        if (modifier && !event.altKey && ((!event.shiftKey && (key === 'p' || key === 's')) || (event.shiftKey && key === 'f'))) event.preventDefault()
        return
      }
      if (modifier && event.altKey && key === 'w') {
        event.preventDefault(); event.stopPropagation()
        const path = useUI.getState().activePath; if (workspace.has(path)) void closeFile(workspace.get(path))
        return
      }
      if (event.altKey && !modifier && ['PageUp', 'PageDown'].includes(event.key)) {
        event.preventDefault(); event.stopPropagation()
        const files = workspace.list(), index = files.findIndex((session) => session.path === useUI.getState().activePath)
        if (files.length) void openFile(files[(index + (event.key === 'PageDown' ? 1 : -1) + files.length) % files.length].path)
        return
      }
      if (key === '?' && !(event.target instanceof Element && event.target.closest('input,textarea,[contenteditable="true"]'))) { event.preventDefault(); setShortcutsOpen(true); return }
      if (modifier && !event.altKey && !event.shiftKey && key === 'p') { event.preventDefault(); setSearchOpen(true); event.stopPropagation(); return }
      if (modifier && !event.altKey && event.shiftKey && key === 'f') { event.preventDefault(); setSearchOpen(true); event.stopPropagation(); return }
      if (modifier && !event.altKey && !event.shiftKey && key === 'b' && !(event.target instanceof Element && event.target.closest('input,textarea,[contenteditable="true"]'))) { event.preventDefault(); useUI.getState().toggleSidebar(); return }
      if (modifier && !event.altKey && !event.shiftKey && key === 's') { event.preventDefault(); const path = useUI.getState().activePath; if (workspace.has(path) && isEditableViewer(workspace.get(path).viewer)) void handleSave(path) }
    }
    window.addEventListener('beforeunload', beforeUnload); window.addEventListener('keydown', keydown, true)
    return () => { window.removeEventListener('beforeunload', beforeUnload); window.removeEventListener('keydown', keydown, true) }
  }, [uploading, uploads.length, closeFile, openFile, handleSave])


  const startCreate = (kind: 'file' | 'directory', parent = directory) => { setCreateParent(parent); setCreateError(''); setName(freeName(kind === 'file' ? defaultName('note') : '新建文件夹', parent)); setCreateKind(kind) }
  const freeName = (value: string, parent: string) => uniqueName(value, new Set(client.getQueryData<{ pages: { entries: { name: string }[] }[] }>(['tree', parent])?.pages.flatMap((page) => page.entries.map((entry) => entry.name)) ?? []))
  const nameInput = useRef<HTMLInputElement>(null)
  const chooseSeparator = (separator: Separator) => { const next = freeName(renameForSeparator(name, separator), createParent); setName(next); requestAnimationFrame(() => { const input = nameInput.current; if (input) { input.focus(); input.setSelectionRange(0, stemLength(next)) } }) }
  const chooseKind = (kind: FileKind) => { const renamed = renameForKind(name, kind), next = renamed === name ? name : freeName(renamed, createParent); setName(next); requestAnimationFrame(() => { const input = nameInput.current; if (input) { input.focus(); input.setSelectionRange(0, stemLength(next)) } }) }
  const finishComparison = () => { comparisonSequence.current++; setSaveAsOpen(false); setComparison(undefined) }
  const closeComparison = () => { if (!comparisonAction.current && !saveAsOpen) finishComparison() }
  const checkComparison = (target: NonNullable<typeof comparison>) => {
    const { session, path, generation } = target
    if (!workspace.has(path) || workspace.get(path) !== session || session.generation !== generation) throw new Error('原会话已变化，请关闭后重新比较')
    if (isSessionBusy(session) || session.compositionInterrupted) throw new Error('保存、上传、输入法确认或文件操作尚未结束，请稍后重试')
  }
  const chooseVersion = async (useMine: boolean) => {
    if (!comparison || !remote || comparisonAction.current || saveAsOpen) return
    const { session, path } = comparison
    comparisonAction.current = true; setBusy(true); setComparisonError('')
    try {
      checkComparison(comparison)
      if (useMine) {
        if (!await workspace.saveCompared(path, remote.revision)) throw new Error('保存失败，草稿仍保留')
      } else await reloadConflictSession(workspace, session, () => manager.preserveOnReload(session))
      external.notices.discard(path); finishComparison()
    } catch (error) {
      if (useMine && error instanceof ApiError && error.status === 412) await readComparison(path, true)
      else setComparisonError(error instanceof Error ? error.message : '处理失败，草稿仍保留')
    } finally { comparisonAction.current = false; setBusy(false) }
  }
  const handleKeepSeparate = async (copyPath: string) => {
    if (!comparison) return
    const { session, path } = comparison
    checkComparison(comparison)
    if (workspace.isLocked(copyPath)) throw new Error('目标路径正在进行文件操作，请稍后重试')
    const source = session.source
    comparisonAction.current = true
    try {
      const saved = await api.create(copyPath, source)
      void client.invalidateQueries({ queryKey: ['tree'] })
      const unchanged = () => {
        checkComparison(comparison)
        if (session.source !== source) throw new Error('本地又有变化，已保留当前正文，请重试')
      }
      try {
        unchanged()
        await reloadConflictSession(workspace, session, async () => { unchanged() })
        external.notices.discard(path)
      } catch (error) {
        if (error instanceof ApiError && error.code === 'not_found') {
          try {
            unchanged()
            // 原路径已无版本可加载；只在成功另存且草稿未变时切换到副本。
            if (!workspace.has(saved.path)) markNewTab(saved.path)
            workspace.add({ path: saved.path, source, revision: saved.revision, mode: session.mode })
            workspace.acceptRemote(path, source, session.revision)
            workspace.remove(path)
            external.notices.discard(path)
            await openFile(saved.path)
          } catch (error) { notify.error(error instanceof Error ? error.message : '重新加载失败，当前正文仍保留') }
        } else notify.error(error instanceof Error ? error.message : '重新加载失败，当前正文仍保留')
      }
      finishComparison(); notify.success(`已另存为 ${saved.path}`)
    } finally { comparisonAction.current = false }
  }
  const reloadCurrent = async () => {
    if (!current) return
    try { await reloadCleanSession(workspace, current); notify.success('已加载磁盘版本。') }
    catch (error) { setNotice(error instanceof Error ? error.message : '重新加载失败，当前正文仍保留') }
  }
  const restoreHistory = async (session: Session, id: string) => {
    const { path, revision, generation } = session
    const same = () => workspace.has(path) && workspace.get(path) === session && session.revision === revision && session.generation === generation
    if (!same() || session.dirty || session.external || session.compositionInterrupted || isSessionBusy(session) || session.state !== 'saved') throw new Error('请先保存或放弃修改，并确认当前磁盘版本。')
    const affected = workspace.lockTree(path)
    try {
      const restored = await api.restoreHistory(path, id, revision)
      try {
        const [file, metadata] = await Promise.all([api.read(path), api.metadata(path)])
        if (!same() || session.dirty || file.revision !== restored.revision || !isEditableViewer(metadata.viewer)) throw new Error('恢复后文件又有变化')
        workspace.acceptRemote(path, file.content, file.revision)
        workspace.setMetadata(path, metadata)
        external.notices.discard(path)
        notify.success('已恢复历史版本，编辑器撤销历史已清空。')
      } catch {
        if (same()) workspace.markExternal(path, 'changed')
        throw new Error('历史版本已写入，但编辑器未能重新读取；请加载磁盘版本核对。')
      }
    } finally { workspace.unlock(affected, [path]) }
  }
  const togglePanel = (tab: DocumentPanelTab) => setPanelTab(current => current === tab ? null : tab)
  const closePanel = () => {
    setPanelTab(null)
    const trigger = panelActions.current?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]') ?? panelActions.current?.querySelector('button') ?? accountTrigger.current
    trigger?.focus()
  }
  const goToSettings = (path: string) => { if (mobile) setSidebar(false); navigate(path) }
  const handleLogout = async () => {
    if (uploadQueue.snapshot().length) { setNotice('还有待确认的附件，请先重试上传或下载原件并移除待上传记录。'); return }
    for (const session of workspace.list()) if (!(await workspace.flush(session.path))) { setNotice('有文件未能保存，已保留登录状态。请先处理错误或冲突。'); return }
    try { await api.logout(); notify.clear(); onLogout() } catch (error) { notify.error(error instanceof Error ? error.message : '退出失败') }
  }

  return <div style={{ '--editor-width': `${width}px`, '--editor-font-size': `${fontSize}px` } as CSSProperties} className={`workbench ${sidebar ? '' : 'sidebar-hidden'}`} onDragOver={(event) => { if (event.dataTransfer.types.includes('Files')) event.preventDefault() }} onDrop={(event) => { if (event.defaultPrevented || !event.dataTransfer.files.length) return; event.preventDefault(); void uploadAttachments(Array.from(event.dataTransfer.files)) }}>
    <ShareDialog record={sharingPath !== null ? 'new' : null} initialPath={sharingPath ?? ''} fixedPath onClose={() => setSharingPath(null)} onSaved={() => setSharingPath(null)} />
    <AppearanceDialog open={appearanceOpen} onOpenChange={setAppearanceOpen} />
    <FestiveShower festival={festival} /><header className="topbar"><FestiveGarland festival={festival} /><div className="brand"><span className="brand-mark">f</span><span>Folio</span><span className="workspace-name">个人工作区</span></div>
      <input ref={uploadInput} className="visually-hidden" tabIndex={-1} aria-hidden="true" type="file" multiple aria-label="上传附件文件" onChange={(event) => void uploadAttachments(Array.from(event.target.files ?? []))} />
      <input ref={cameraInput} className="visually-hidden" tabIndex={-1} aria-hidden="true" type="file" accept="image/*" capture="environment" aria-label="拍照上传文件" onChange={(event) => void uploadAttachments(Array.from(event.target.files ?? []).map((file) => new File([file], `photo-${crypto.randomUUID().slice(0, 12)}-${file.name}`, { type: file.type, lastModified: file.lastModified })))} />
      <div className="topbar-actions">
        <Button className="quick-open-trigger" aria-label={mobile ? '搜索' : '搜索 Ctrl P'} aria-keyshortcuts="Control+p Meta+p Control+Shift+f Meta+Shift+f" title="搜索（Ctrl/Cmd+P）" onClick={() => setSearchOpen(true)}><Search size={16} /><span>搜索</span><kbd aria-hidden="true">Ctrl P</kbd></Button>
        {!mobile && <><Button size="icon" aria-label="上传附件" title={`上传到：${directory || '工作区根目录'}`} disabled={uploading} onClick={() => uploadInput.current?.click()}><Upload size={17} /></Button><Button size="icon" aria-label="打开回收站" title="回收站" onClick={() => setTrashOpen(true)}><Trash2 size={17} /></Button></>}
        {(() => { const option = themeOptions.find(item => item.value === theme) ?? themeOptions[2]; const Icon = option.Icon; return <Button size="icon" aria-label={`主题：${option.label}`} title={`主题：${option.label}`} onClick={() => setTheme(theme === 'system' ? 'light' : theme === 'light' ? 'dark' : 'system')}><Icon size={17} /></Button> })()}
        {mobile && <Menu.Root modal={false}>
          <Menu.Trigger asChild><Button size="icon" aria-label="更多操作" title="更多操作"><MoreHorizontal size={19} /></Button></Menu.Trigger>
          <Menu.Portal><Menu.Content className="context-menu workbench-more-menu workbench-mobile-menu" align="end" sideOffset={5}>
              {current && <><Menu.Label className="workbench-menu-label">{current.path}</Menu.Label>{isEditableViewer(current.viewer) && <Menu.Item disabled={current.composing || current.locked || current.state === 'saving' || (!current.dirty && !current.external)} onSelect={() => void handleSave(current.path)}><Save size={16} />保存当前文件</Menu.Item>}{current.viewer === 'markdown' ? <ExportMenu sub session={current} /> : isEditableViewer(current.viewer) ? <Menu.Item onSelect={() => downloadDraft(current.path, current.source)}><ArrowDownToLine size={16} />下载当前草稿</Menu.Item> : <Menu.Item asChild><AttachmentDownload href={fileURL(current.path)}><ArrowDownToLine size={16} />下载文件</AttachmentDownload></Menu.Item>}<Menu.Item disabled={current.locked} onSelect={() => setSharingPath(current.path)}><Share2 size={16} />分享</Menu.Item></>}
              {availablePanelTabs.map(({ id, label, Icon }) => <Menu.CheckboxItem key={id} checked={panelTab === id} onSelect={() => { setSidebar(false); togglePanel(id) }}><Icon size={16} />{label}<Menu.ItemIndicator className="workbench-menu-indicator"><Check size={14} /></Menu.ItemIndicator></Menu.CheckboxItem>)}
              <Menu.Item disabled={uploading} onSelect={() => uploadInput.current?.click()}><Upload size={16} />上传附件</Menu.Item>
              <Menu.Item aria-label="打开回收站" onSelect={() => setTrashOpen(true)}><Trash2 size={16} />回收站</Menu.Item>
          </Menu.Content></Menu.Portal>
        </Menu.Root>}
        <Menu.Root modal={false}>
          <Menu.Trigger asChild><Button ref={accountTrigger} size="icon" aria-label="账号" title={principal.username}><CircleUser size={17} /></Button></Menu.Trigger>
          <Menu.Portal><Menu.Content className={`context-menu workbench-more-menu${mobile ? ' workbench-mobile-menu' : ''}`} align="end" sideOffset={5}>
            <Menu.Label className="workbench-menu-label">{principal.username}</Menu.Label>
            <Menu.Separator />
            <Menu.Item onSelect={() => setAppearanceOpen(true)}><SlidersHorizontal size={16} />个性化…</Menu.Item>
            <Menu.Item onSelect={() => setShortcutsOpen(true)}><Keyboard size={16} />快捷键…</Menu.Item>
            <Menu.Item onSelect={() => navigate('/shares', { state: { path: current?.path } })}><Share2 size={16} />分享管理</Menu.Item>
            <Menu.Item onSelect={() => goToSettings('/user-setting')}><Settings size={16} />用户设置…</Menu.Item>
            {principal.admin && <Menu.Item onSelect={() => goToSettings('/system-setting')}><Users size={16} />系统设置</Menu.Item>}
            <Menu.Separator />
            <Menu.Item disabled={uploading} onSelect={() => void handleLogout()}><LogOut size={16} />退出登录</Menu.Item>
          </Menu.Content></Menu.Portal>
        </Menu.Root>
      </div>
    </header>
    <OfflineBanner />
    <div className="workspace-body"><ExplorerPanel mobile={mobile} open={route.pathname === '/' && sidebar && !(mobile && (createKind !== null || !!comparison || trashOpen || sharingPath !== null || appearanceOpen || shortcutsOpen || recoveryOpen || !!searchOpen || !!discardUpload || operations.dialogOpen))} onOpenChange={setSidebar}>
      <div className="explorer-heading"><div className="explorer-tools">{mobile && <Button size="icon" aria-label="关闭文件列表" onClick={() => setSidebar(false)}><X size={17} /></Button>}<Button size="icon" aria-label="新建笔记" title="新建笔记" onClick={() => startCreate('file')}><FilePlus2 size={15} /></Button><Button size="icon" aria-label="新建文件夹" title="新建文件夹" onClick={() => startCreate('directory')}><FolderPlus size={15} /></Button><Button size="icon" aria-label="刷新文件列表" title="刷新文件列表" disabled={external.checking} onClick={() => void external.check()}><RefreshCw size={14} /></Button></div></div>
      {mobile && <div className="drawer-upload-row"><Button className="drawer-upload" variant="outline" disabled={uploading} onClick={() => uploadInput.current?.click()}><Upload size={16} />上传到{directory ? `「${directory}」` : '工作区'}</Button><Button size="icon" variant="outline" disabled={uploading} aria-label="拍照上传" title="拍照上传到当前目录" onClick={() => cameraInput.current?.click()}><Camera size={17} /></Button></div>}
      {mobile && notice && <p className="tree-message" role="status">{notice}</p>}
      {mobile && <UploadFailures busy={uploading} onDiscard={setDiscardUpload} onRetry={(entries) => void uploadAttachments(entries.map((entry) => entry.file), entries)} />}
      <Explorer active={activePath} directory={directory} setDirectory={setDirectory} onOpen={(path) => void openFile(path)} onCreate={(kind, parent) => { setDirectory(parent); startCreate(kind, parent) }} onRename={operations.rename} onMove={operations.showMove} onDelete={operations.showDelete} onDropMove={operations.moveToDirectory} onNotice={onBlocked} disabled={uploading} />
      <div className="explorer-foot"><FestiveCharm festival={festival} /><AccountControls principal={principal} /><p aria-label={`Folio 版本 ${import.meta.env.VITE_APP_VERSION}`} title="前端构建版本">Folio v{import.meta.env.VITE_APP_VERSION}</p></div>
    </ExplorerPanel>
    <main className="main-pane"><div className="tabs-row"><Button id="explorer-toggle" size="icon" aria-label={sidebar ? '收起文件列表' : '展开文件列表'} aria-expanded={sidebar} onClick={toggleSidebar}><PanelLeft size={16} /></Button><div ref={tabsRef} className="tabs" role={workspace.list().length ? 'tablist' : undefined} aria-label={workspace.list().length ? '打开的文件' : undefined}>
      {workspace.list().map((session, index, files) => <TabMenu key={session.path} session={session} files={files} busy={closingTabs} onClose={(action, anchor) => { void closeTabs(action, anchor) }}><div data-tab-path={session.path} className={`tab-container ${activePath === session.path ? 'active' : ''}`}><button id={`file-tab-${index}`} role="tab" aria-controls="document-panel" aria-describedby="file-tab-help" aria-selected={activePath === session.path} tabIndex={activePath === session.path ? 0 : -1} className={`tab ${activePath === session.path ? 'active' : ''}`} title={session.path} onClick={(event) => {
        if (event.target instanceof Element && event.target.closest('.tab-close-target')) void closeFile(session)
        else void openFile(session.path)
      }} onKeyDown={(event) => {
        if (event.key === 'Delete' && !event.altKey && !event.ctrlKey && !event.metaKey) { event.preventDefault(); void closeFile(session); return }
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
        event.preventDefault(); const next = event.key === 'Home' ? 0 : event.key === 'End' ? files.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + files.length) % files.length
        void openFile(files[next].path); document.getElementById(`file-tab-${next}`)?.focus()
      }}><FileIcon path={session.path} size={14} /><span>{basename(session.path)}</span>{session.dirty && <span className="dirty-dot" aria-label="未保存" />}<span className="tab-close-target" aria-hidden="true" title={`关闭 ${session.path}`}><X size={12} /></span></button></div></TabMenu>)}
    </div>{mobile && current && canSwitchMode && <div className="mobile-editor-actions"><Button size="icon" aria-label={current.mode === 'rich' ? '源码' : richLabel} title={current.mode === 'rich' ? '切换为源码' : `切换为${richLabel}`} disabled={current.composing || current.locked} onMouseDown={event => event.preventDefault()} onClick={() => workspace.setMode(current.path, current.mode === 'rich' ? 'source' : 'rich')}>{current.mode === 'rich' ? <Braces size={17} /> : <RichIcon size={17} />}</Button>{current.viewer === 'markdown' && <Button size="icon" aria-label="格式工具" title={formatsOpen ? '收起格式工具' : '展开格式工具'} aria-expanded={formatsOpen} aria-controls={formatsOpen ? `formatbar-${current.id}` : undefined} disabled={current.composing || current.locked} onMouseDown={event => event.preventDefault()} onClick={() => setMobileFormats({ owner: formatOwner, open: !formatsOpen })}><Type size={17} /></Button>}</div>}{current && <Button size="icon" className="close-current-tab" aria-label={`关闭 ${current.path}`} title="保存并关闭当前标签（也可在标签上按 Delete）" onClick={() => void closeFile(current)}><X size={14} /></Button>}<span id="file-tab-help" className="visually-hidden">左右方向键切换标签，Home 和 End 跳到首尾。按 Delete 保存并关闭此标签；保存失败时保留。右键或 Shift+F10 打开标签页操作菜单。</span></div>
    <section className="document-panel" id="document-panel" role={current ? 'tabpanel' : undefined} aria-labelledby={current ? `file-tab-${workspace.list().findIndex((session) => session.path === activePath)}` : undefined}>
      {current && <h1 className="visually-hidden">{basename(current.path)}</h1>}
      {mobile && current?.viewer === 'text' && <MarkupPreview key={current.id} path={current.path} readSource={() => current.source} />}
      {!mobile && <div className="document-toolbar"><div className="breadcrumb">{current && <><span>工作区</span><ChevronRight size={13} /><span title={current.path}>{current.path}</span></>}</div><div className="document-actions">
        {current && <>{canSwitchMode && <div className="mode-switch" role="group" aria-label="编辑模式"><Button disabled={current.composing || current.locked} title="切换保留选区和撤销历史" aria-pressed={current.mode === 'rich'} onClick={() => workspace.setMode(current.path, 'rich')}><RichIcon size={14} />{richLabel}</Button><Button disabled={current.composing || current.locked} title="显示源码，切换不改写正文" aria-pressed={current.mode === 'source'} onClick={() => workspace.setMode(current.path, 'source')}><Braces size={14} />源码</Button></div>}
         {isEditableViewer(current.viewer) && <Button size="icon" aria-label="保存当前文件" title="保存（Ctrl/Cmd+S）" disabled={current.composing || current.locked || current.state === 'saving' || (!current.dirty && !current.external)} onClick={() => void handleSave(current.path)}><Save size={16} /></Button>}{current.viewer === 'markdown' ? <ExportMenu session={current} /> : isEditableViewer(current.viewer) ? <Button size="icon" aria-label="下载当前草稿" title="下载当前草稿" onClick={() => downloadDraft(current.path, current.source)}><ArrowDownToLine size={16} /></Button> : <AttachmentDownload className="button button-icon" href={fileURL(current.path)} aria-label="下载文件"><ArrowDownToLine size={16} /></AttachmentDownload>}
        {current.viewer === 'text' && <MarkupPreview key={current.id} path={current.path} readSource={() => current.source} />}
        <Button size="icon" aria-label="分享" title="分享" disabled={current.locked} onClick={() => setSharingPath(current.path)}><Share2 size={16} /></Button></>}
        <div className="document-panel-actions" ref={panelActions}>{availablePanelTabs.map(({ id, label, Icon }) => <Button key={id} size="icon" aria-label={label} title={label} aria-pressed={panelTab === id} onClick={() => togglePanel(id)}><Icon size={16} /></Button>)}</div>
      </div></div>}
      <UploadFailures busy={uploading} onDiscard={setDiscardUpload} onRetry={(entries) => void uploadAttachments(entries.map((entry) => entry.file), entries)} />
      {notice && <div className="notice" role="status"><Info size={16} /><span>{notice}</span><Button size="icon" aria-label="关闭提示" onClick={() => setNotice('')}><X size={14} /></Button></div>}
      {tabRestore.warning && <div className="notice save-error" role="alert"><Info size={16} /><span>{tabRestore.warning}</span><Button onClick={tabRestore.retry}>重试标签记录</Button><Button onClick={tabRestore.reset}>仅记住当前标签</Button></div>}
      {recovery.warning && <div className="notice save-error" role="alert"><Info size={16} /><span>{recovery.warning}</span><Button onClick={() => void manager.retry().catch(() => {})}>重试本地存储</Button></div>}
      {current?.externalUpdate && <span className="visually-hidden" role="status">已加载外部更新。差异标记随更新通知保留，接受或回滚后清除。</span>}
      {current?.externalUpdate?.limited && <div className="notice" role="status">已加载外部更新；修改范围较大，标记仅供参考或已省略。</div>}
      {external.warning && <div className="notice" role="status"><Info size={16} /><span>{external.warning}</span><Button disabled={external.checking} onClick={() => void external.check()}>重新检查</Button></div>}
      {current?.external && !current.dirty && <div className="notice" role="status"><Info size={16} /><span>{current.external === 'missing' ? '磁盘文件已被移走或删除，当前显示缓存内容。可下载草稿或另存副本。' : '磁盘文件已发生变化，当前显示旧版本。重新加载会重置撤销历史。'}</span>{current.external === 'changed' && <Button variant="outline" onClick={() => void reloadCurrent()}>加载磁盘版本</Button>}{isEditableViewer(current.viewer) && <Button onClick={() => void loadComparison()}>比较并另存</Button>}</div>}
      {current && ['error', 'conflict'].includes(current.state) && <div className="notice save-error" role="alert"><Info size={16} /><span>{current.error}</span>{current.state === 'conflict' ? <Button variant="outline" onClick={() => void loadComparison()}>比较版本</Button> : <Button variant="outline" onClick={() => void handleSave(current.path)}>重试保存</Button>}</div>}
      <div className="document-editor-row"><FestiveCorner festival={current ? festival : undefined} />{loading ? <div className="editor-loading" role="status">正在读取文件…</div> : current ? <div className="editor-scroll" inert={current.locked} key={current.id + current.path + current.generation + editorAttempt}><EditorBoundary retry={() => { workspace.setMode(current.path, 'source'); setEditorAttempt((value) => value + 1) }}><Suspense fallback={<div className="editor-loading">正在加载编辑器…</div>}><DocumentEditor formatbarVisible={!mobile || formatsOpen} navigationTarget={panelTab === 'outline' && !current.locked ? outlineTarget : null} session={current} sessions={workspace} onBlocked={onBlocked} bridge={bridge} searchTarget={searchTarget} onSearchLocated={onSearchLocated} workspaceId={workspaceId} positionKey={readingPositionKey(workspaceId, principal.id)} onWordCount={onWordCount} /></Suspense></EditorBoundary></div> : <div className="empty-workspace"><FestiveScene festival={festival} /><FileText size={28} strokeWidth={1.3} /><h1>为想法留一个位置</h1><p>从左侧打开文件，或写下第一篇笔记。</p><Button variant="outline" onClick={() => startCreate('file')}><FilePlus2 size={15} />新建笔记</Button></div>}
      {panelTab && !(panelTab === 'outline' && json && current.mode === 'rich') && <DocumentSidePanel tab={panelTab} width={panelWidth} onTabChange={setPanelTab} onWidthChange={setPanelWidth} onClose={closePanel} bodyRef={setOutlineTarget}>
        {panelTab === 'history' && current && isEditableViewer(current.viewer) && <HistoryPanel key={current.id + ':' + current.path} session={current} onRestore={id => restoreHistory(current, id)} onLine={line => setSearchTarget({ id: ++searchSequence.current, path: current.path, query: '', contentMatch: false, location: { line, column: 1 } })} />}
        {panelTab === 'links' && <LinksPanel path={current?.path ?? ''} locate={locateLink} onReport={() => setLinkReportOpen(true)} />}
      </DocumentSidePanel>}</div>
    </section></main></div>
    <footer className="statusbar" aria-label="编辑状态" title={[fileStatus.title, draftCacheLabel, recoveryTitle].filter(Boolean).join('\n') || undefined}>
      <div className="statusbar-left"><span className="save-status" role="status">{current ? current.composing ? '输入法候选待确认，自动保存暂停' : current.external && !current.dirty ? '磁盘版本已变化' : current.locked ? '正在处理文件操作…' : current.pendingUploads ? '正在上传图片…' : isEditableViewer(current.viewer) ? saveLabels[current.state] : '只读预览' : ''}</span></div>
      {current && <FileStatus warning={fileStatus.warning} wordCount={!loading && wordCount && wordCount.id === current.id && wordCount.generation === current.generation ? wordCount.count : undefined} onSearch={() => setSearchOpen(true)} />}
      {recoveryTitle && <Button className="draft-recovery-trigger" aria-label="查看浏览器恢复稿" onClick={() => setRecoveryOpen(true)}><History size={13} /></Button>}
    </footer>
    <ImagePreviewDialog key={imagePreview.file?.url} image={imagePreview.owner === imageOwner ? imagePreview.file : undefined} onClose={() => setImagePreview({ owner: imageOwner })} />
    <RemoteChangeNotices notices={external.notices} onConflict={session => void loadComparison(session)} />
    <LinkReport visible={linkReportOpen} close={() => setLinkReportOpen(false)} locate={locateLink} open={path => { void openFile(path) }} />

    <Dialog.Root open={!!discardUpload} onOpenChange={(value) => { if (!value) setDiscardUpload(undefined) }}><Dialog.Portal><Dialog.Overlay className="dialog-overlay" /><DialogContent className="dialog-content" inert={!discardUpload}><Dialog.Title>移除待上传原件？</Dialog.Title><Dialog.Description>「<DialogExitSnapshot open={!!discardUpload}>{discardUpload?.file.name}</DialogExitSnapshot>」移除后将不再由当前页面保留。请先确认已上传或已下载原件；此操作不会删除服务器文件。</Dialog.Description><div className="dialog-actions"><Button onClick={() => setDiscardUpload(undefined)}>取消</Button><Button variant="outline" onClick={() => { if (discardUpload) uploadQueue.remove(discardUpload.id); setDiscardUpload(undefined) }}>确认移除原件</Button></div></DialogContent></Dialog.Portal></Dialog.Root>
    <DraftRecovery manager={manager} open={recoveryOpen} onOpenChange={setRecoveryOpen} onNotice={onBlocked} onOpen={(path) => { void client.invalidateQueries({ queryKey: ['tree'] }); void openFile(path) }} />
    <SearchDialog open={searchOpen} onClose={() => setSearchOpen(false)} onOpen={(path, query, contentMatch) => { const id = ++searchSequence.current; setSearchTarget(undefined); setFocusPath(path); void client.invalidateQueries({ queryKey: ['tree'] }); void openFile(path).then(() => { if (id !== searchSequence.current) return; if (useUI.getState().activePath !== path) { setFocusPath(null); return }; if (query.trim()) setSearchTarget({ id, path, query, contentMatch }) }) }} />
    <Dialog.Root open={shortcutsOpen} onOpenChange={setShortcutsOpen}><Dialog.Portal><Dialog.Overlay className="dialog-overlay" /><DialogContent className="dialog-content" aria-describedby={undefined}><Dialog.Title>工作区快捷键</Dialog.Title>
      <dl className="shortcut-list"><div><dt>打开链接或图片引用</dt><dd>Ctrl / Cmd + 点击</dd></div><div><dt>插入图片引用</dt><dd>粘贴图片或拖入编辑器</dd></div><div><dt>保存当前文件</dt><dd>Ctrl / Cmd + S</dd></div><div><dt>搜索</dt><dd>Ctrl / Cmd + P 或 Ctrl / Cmd + Shift + F</dd></div><div><dt>上一个 / 下一个标签</dt><dd>Alt + PageUp / PageDown</dd></div><div><dt>保存并关闭当前标签</dt><dd>Ctrl / Cmd + Alt + W</dd></div><div><dt>切换文件列表</dt><dd>Ctrl / Cmd + B</dd></div><div><dt>浏览目录</dt><dd>↑ ↓ ← → / Home / End</dd></div><div><dt>重命名 / 删除确认</dt><dd>F2 / Delete</dd></div><div><dt>文件操作菜单</dt><dd>Shift + F10</dd></div></dl><div className="dialog-actions"><Dialog.Close asChild><Button variant="outline">关闭</Button></Dialog.Close></div>
    </DialogContent></Dialog.Portal></Dialog.Root>
    {operations.dialogs}<TrashDialog open={trashOpen} onOpenChange={setTrashOpen} />
    <Dialog.Root open={createKind !== null} onOpenChange={(value) => { if (!value && !busy) setCreateKind(null) }}><Dialog.Portal><Dialog.Overlay className="dialog-overlay" /><DialogContent className="dialog-content" inert={createKind === null}>
      <Dialog.Title><DialogExitSnapshot open={createKind !== null}>{createKind === 'directory' ? '新建文件夹' : '新建笔记'}</DialogExitSnapshot></Dialog.Title><Dialog.Description>创建位置：{createParent || '工作区根目录'}</Dialog.Description>
      <form onSubmit={async (event) => {
        event.preventDefault(); setBusy(true); setCreateError('')
        const path = createParent ? `${createParent}/${name}` : name
        try {
          if (createKind === 'directory') { await api.mkdir(path); setDirectory(path) }
          else { await api.create(path); await openFile(path) }
          await client.invalidateQueries({ queryKey: ['tree'] }); setCreateKind(null)
        } catch (error) { setCreateError(error instanceof Error ? error.message : '创建失败') }
        finally { setBusy(false) }
      }}>{createKind === 'file' && <div className="kind-list" role="radiogroup" aria-label="文件类型">{fileKindOptions.map(({ kind, sample, title }) => <button key={kind} type="button" role="radio" aria-checked={kindOfName(name) === kind} className="kind-option" onClick={() => chooseKind(kind)}><FileIcon path={sample} size={22} /><span>{title}</span></button>)}</div>}{createKind === 'file' && <div className="separator-collapse" data-open={kindOfName(name) === 'table'} inert={kindOfName(name) !== 'table'}><div className="separator-inner"><div className="separator-label">分隔符</div><div className="separator-list" role="radiogroup" aria-label="分隔符">{separatorOptions.map(({ separator, title }) => <button key={separator} type="button" role="radio" aria-checked={separatorOfName(name) === separator} className="separator-option" onClick={() => chooseSeparator(separator)}>{title}</button>)}</div></div></div>}<label htmlFor="entry-name">名称</label><input id="entry-name" ref={nameInput} value={name} onChange={(event) => setName(event.target.value)} required maxLength={255} autoFocus onFocus={(event) => event.target.setSelectionRange(0, createKind === 'file' ? stemLength(name) : name.length)} />{createError && <p className="form-error" role="alert">{createError}</p>}<div className="dialog-actions"><Button type="button" disabled={busy} onClick={() => setCreateKind(null)}>取消</Button><Button type="submit" variant="primary" disabled={busy}>{busy ? '正在创建…' : '创建'}</Button></div></form>
    </DialogContent></Dialog.Portal></Dialog.Root>

    <Dialog.Root open={!!comparison} onOpenChange={(value) => { if (!value) closeComparison() }}><Dialog.Portal><Dialog.Overlay className="dialog-overlay" /><DialogContent className="dialog-content conflict-dialog" inert={!comparison} onOpenAutoFocus={event => { event.preventDefault(); useMineButton.current?.focus() }}><DialogExitSnapshot open={!!comparison}><Dialog.Title>文件版本发生冲突</Dialog.Title>
      <div className="conflict-heading"><Dialog.Description className="conflict-path">{comparison?.path}</Dialog.Description><Button variant="ghost" size="icon" aria-label="下载我的修改" title="下载我的修改" onClick={() => comparison && downloadDraft(comparison.path, comparison.session.source)}><ArrowDownToLine size={16} aria-hidden="true" /></Button></div>
      {comparison && remote && <DiffView key={remote.revision} before={remote.content} after={comparison.session.source} label="磁盘版本与本地草稿的差异" />}
      {comparisonError && <p className="form-error" role="alert" title={comparisonError}>{comparisonError}</p>}
      <div className="dialog-actions"><Button variant="ghost" onClick={closeComparison} disabled={busy}>稍后处理</Button><Button disabled={comparisonLoading || busy} onClick={() => setSaveAsOpen(true)}>保留两份</Button><Button disabled={!remote || busy} title="放弃本地修改；修改保留在浏览器恢复稿中" onClick={() => void chooseVersion(false)}>用磁盘版本</Button><Button ref={useMineButton} variant="outline" aria-disabled={!remote || busy || undefined} title="覆盖磁盘版本；被覆盖的版本可在历史中恢复" onClick={() => void chooseVersion(true)}>用我的修改</Button></div>
    </DialogExitSnapshot></DialogContent></Dialog.Portal></Dialog.Root>
    <SaveAsDialog open={!!comparison && saveAsOpen} initialPath={comparison?.path ?? ''} defaultName={comparison ? copyName(comparison.path, '本地副本') : ''} onCancel={() => setSaveAsOpen(false)} onSave={handleKeepSeparate} />
  </div>
}
