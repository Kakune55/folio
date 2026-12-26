import { clearSourceChangeMarks, sourceChangeMarks } from '../changes/source'
import { entryMime, hasEntryTransfer, readEntryTransfer } from '../../features/explorer/entry-transfer'
import { markdownLinkGestures } from './link-gestures'
import { SourceNavigation } from '../navigation/SourceNavigation'
import { createPortal } from 'react-dom'
import { TableGrid } from '../table/TableGrid'
import JsonTree from '../json/JsonTree'
import { hasJsonTree } from '../../services/viewer'
import { literalRange } from '../../features/search/location'
import type { SearchTarget, SearchLocated } from '../../features/search/location'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Compartment, EditorState, type Extension } from '@codemirror/state'
import { EditorView, keymap, lineNumbers, highlightSpecialChars, drawSelection, dropCursor } from '@codemirror/view'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { bracketMatching, LanguageDescription } from '@codemirror/language'
import { languages } from '@codemirror/language-data'
import { markdown, commonmarkLanguage } from '@codemirror/lang-markdown'
import { GFM } from '@lezer/markdown'
import { codeTheme } from '../theme'
import type { Session, WorkspaceSessions } from '../../sessions/workspace'
import type { EditorBridge } from '../bridge'
import { imageMarkdown, referenceMarkdown, resolveFileLink } from '../bridge'
import { countLineEndings, preserveLineEndings } from './line-endings'
import { markdownLivePreview } from './live-preview'
import { markdownPreviewBlocks } from './preview-blocks'
import { codeBlockControls } from './code-blocks'
import { createCodeLanguages } from './code-languages'
import { TableControls } from './TableControls'
import { focusTableCell, type TableWidgetOptions } from './table-widget'
import { mathMarkdown } from './math-syntax'
import { markdownMathPreview } from './math-preview'
import { tableNavigation } from './tables'
import { markdownCommands, markdownFormatKeymap } from './markdown-commands'
import { Bold, Italic, Code, Link2, List, ListTodo, Quote } from 'lucide-react'
import { Button } from '../../components/ui/button'
import { useAppearance, type ComfortScroll } from '../../stores/appearance'
import { readPosition, writePosition, type ReadingPosition } from '../../sessions/reading-position'
import { createWordCounter, type WordCount } from './word-count'

// 舒适区滚动：光标不低于编辑区指定高度；末尾留白由 CSS 提供，仅影响显示。
const comfortScrolling = (position: ComfortScroll): Extension => {
  if (position === 'off') return []
  const margin = position === '2/3' ? 1 / 3 : 1 / 4
  return [
    EditorView.scrollMargins.of(view => ({ bottom: Math.round(view.scrollDOM.clientHeight * margin) })),
    EditorView.editorAttributes.of({ class: position === '2/3' ? 'cm-comfort-scroll cm-comfort-scroll-high' : 'cm-comfort-scroll' }),
  ]
}

const formats = [
  { label: '加粗', icon: Bold, run: markdownCommands.bold }, { label: '斜体', icon: Italic, run: markdownCommands.italic },
  { label: '行内代码', icon: Code, run: markdownCommands.code }, { label: '插入链接', icon: Link2, run: markdownCommands.link },
  { label: '无序列表', icon: List, run: markdownCommands.bullet }, { label: '任务列表', icon: ListTodo, run: markdownCommands.task },
  { label: '引用', icon: Quote, run: markdownCommands.quote },
]
const editorAttributes = (preview: boolean) => EditorView.contentAttributes.of({ 'aria-label': preview ? 'Markdown 编辑器' : '源码编辑器', 'aria-multiline': 'true', 'aria-description': '按 Escape 后再按 Tab 或 Shift+Tab 离开编辑器。' })
function tableNavigationKeys(options: { canEdit: () => boolean; onBoundary: () => void; onBlocked?: (message: string) => void }) {
  const navigate = (backward: boolean) => (view: EditorView) => {
    if (view.composing || view.compositionStarted) return false
    const result = tableNavigation(view.state, backward)
    if (!result) return false
    if (!options.canEdit() || view.state.readOnly || !view.state.facet(EditorView.editable)) { options.onBlocked?.('当前不能编辑表格，请先处理未确认输入或文件操作。'); return true }
    if ('error' in result) { options.onBlocked?.(result.error); return true }
    if ('boundary' in result) { options.onBoundary(); return true }
    view.dispatch(result); return true
  }
  return keymap.of([{ key: 'Tab', run: navigate(false) }, { key: 'Shift-Tab', run: navigate(true) }])
}

export type EditorFeedback = { workspaceId: string; positionKey?: string; onWordCount?: (id: string, generation: number, count: WordCount) => void }

const revealedUpdates = new Set<string>()

export default function SourceEditor({ session, sessions, onBlocked, bridge, searchTarget, onSearchLocated, navigationTarget, formatbarVisible = true, workspaceId, positionKey, onWordCount }: EditorFeedback & { navigationTarget?: HTMLElement | null; formatbarVisible?: boolean; session: Session; sessions: WorkspaceSessions; onBlocked?: (message: string) => void; bridge?: EditorBridge; searchTarget?: SearchTarget; onSearchLocated?: SearchLocated }) {
  const [navigationView, setNavigationView] = useState<EditorView | null>(null)
  const editorView = useRef<EditorView | null>(null)
  const restoreFrame = useRef<number | null>(null)
  const host = useRef<HTMLDivElement>(null)
  const preview = useRef(new Compartment()), editable = useRef(new Compartment()), comfort = useRef(new Compartment())
  const comfortScroll = useAppearance(state => state.comfortScroll)
  const displayedMode = useRef(session.mode)
  const codeControls = useRef<Extension>([])
  const cellOptions = useRef<TableWidgetOptions>({})
  const tableSerializer = useRef<(state: EditorState) => string>(undefined)
  const isMarkdown = session.viewer === 'markdown'
  const showTable = session.viewer === 'table' && session.mode === 'rich'
  const showTree = hasJsonTree(session.viewer, session.path) && session.mode === 'rich'
  const treeSource = showTree ? session.source : ''
  const rawTableSource = useCallback((state?: EditorState) => {
    if (!state) return session.source
    if (!tableSerializer.current) throw new Error('表格原始字节映射已失效，未应用编辑。')
    return tableSerializer.current(state)
  }, [session])
  const tableComposition = useCallback((active: boolean, interrupted = false) => sessions.setComposing(session.path, active, interrupted), [sessions, session])
  useEffect(() => {
    if (!session.externalUpdate) editorView.current?.dispatch({ effects: clearSourceChangeMarks.of() })
  }, [session.externalUpdate])
  useLayoutEffect(() => {
    let disposed = false
    let compositionTimer: ReturnType<typeof setTimeout> | undefined
    let countTimer: ReturnType<typeof setTimeout> | undefined
    const generation = session.generation
    const path = session.path
    const current = () => sessions.has(path) && sessions.get(path) === session && session.path === path && session.generation === generation
    const canEdit = () => !disposed && current() && !session.locked && !sessions.isLocked(path)
    const canEditWidget = () => canEdit() && !session.composing && !session.compositionInterrupted
    const isTable = session.viewer === 'table'
    const lineEndings = preserveLineEndings(session.source, isTable ? countLineEndings(session.source).dominant : undefined)
    tableSerializer.current = lineEndings.serialize
    const countWords = createWordCounter()
    let positionWarning = false
    const warnPosition = () => {
      if (positionWarning) return
      positionWarning = true
      onBlocked?.('本机续写位置不可用；请检查或清除站点的续写位置记录。正文和草稿不受影响。')
    }
    let saved: ReadingPosition | undefined = session.sourceView?.generation === generation ? session.sourceView : undefined
    if (!saved && positionKey) {
      try { saved = readPosition(localStorage, positionKey, session) }
      catch { warnPosition() }
    }
    if (saved && (saved.anchor > lineEndings.doc.length || saved.head > lineEndings.doc.length)) saved = undefined
    const codeLanguages = createCodeLanguages(name => {
      if (!disposed) onBlocked?.(`${name} 语法高亮加载失败，原文仍可编辑和复制；请保存或下载草稿后刷新页面重试。`)
    })
    codeControls.current = codeBlockControls({ slice: lineEndings.slice, onBlocked })
    const finishComposition = (view: EditorView) => {
      clearTimeout(compositionTimer)
      const deadline = performance.now() + 1000
      const finish = () => {
        if (disposed || !current()) return
        if (view.composing || view.compositionStarted) {
          if (performance.now() < deadline) { compositionTimer = setTimeout(finish, 30); return }
          sessions.setComposing(path, false, true)
          return
        }
        sessions.setComposing(path, false)
      }
      compositionTimer = setTimeout(finish, 30)
    }
    const language = new Compartment()
    const uploads = new Map<symbol, number>()
    const handleFiles = (event: ClipboardEvent | DragEvent, view: EditorView, files?: FileList) => {
      if (!bridge || !files?.length) return false
      event.preventDefault()
      if (!canEdit()) { onBlocked?.('文件正在处理或已切换，请稍后再上传。'); return true }
      const position = event instanceof DragEvent ? view.posAtCoords({ x: event.clientX, y: event.clientY }) ?? view.state.selection.main.head : view.state.selection.main.head
      for (const file of Array.from(files)) {
        if (!bridge.beginUpload()) { onBlocked?.('文件操作正在进行，请稍后再粘贴图片。'); continue }
        const id = Symbol('图片上传'); uploads.set(id, position)
        void bridge.upload(file).then((url) => {
          if (session.composing || session.compositionInterrupted) {
            let location = url
            try { location = resolveFileLink(path, url) } catch { /* 保留上传位置供手动恢复。 */ }
            onBlocked?.(`图片已上传到「${location}」，输入法候选尚未确认，未自动插入；请确认后从文件列表插入。`)
            return
          }
          if (disposed || !canEdit()) {
            if (current() && !session.locked && !sessions.isLocked(path)) bridge.detachedImage(url, file.name)
            else {
              let location = url
              try { location = resolveFileLink(path, url) } catch { /* 保留服务端返回的已上传位置供恢复。 */ }
              onBlocked?.(`图片已上传到「${location}」，原笔记上下文已变化，未自动插入；请从文件列表重新插入。`)
            }
            return
          }
          const position = uploads.get(id) ?? view.state.doc.length
          view.dispatch({ changes: { from: position, insert: imageMarkdown(url, file.name) } })
        }).catch((error: unknown) => onBlocked?.(error instanceof Error ? error.message : '图片上传失败，原文已保留'))
          .finally(() => { uploads.delete(id); bridge.endUpload() })
      }
      return true
    }
    cellOptions.current = {
      canEdit: canEditWidget,
      canEditCell: () => canEdit() && !session.compositionInterrupted,
      onBlocked,
      onCellComposition: (active, view, interrupted) => {
        if (!current()) return
        if (active) { clearTimeout(compositionTimer); sessions.setComposing(path, true) }
        else if (interrupted) { clearTimeout(compositionTimer); sessions.setComposing(path, false, true) }
        else finishComposition(view)
      },
    }
    const rendering = () => [editorAttributes(isMarkdown && session.mode === 'rich'), ...(isMarkdown && session.mode === 'rich'
      ? [markdownLivePreview({ canEdit: canEditWidget, onBlocked }), markdownPreviewBlocks({ ...cellOptions.current, bridge, revealTables: () => !!session.externalUpdate }), markdownMathPreview({ revealSource: () => !!session.externalUpdate, canReveal: () => !session.composing && !session.compositionInterrupted, onBlocked }), codeControls.current] : [])]
    displayedMode.current = session.mode
    const view = new EditorView({ parent: host.current!, state: EditorState.create({
      doc: lineEndings.doc,
      selection: saved ? { anchor: saved.anchor, head: saved.head } : undefined,
      extensions: [sourceChangeMarks(session.externalUpdate, session.externalUpdate ? session.source : undefined), lineNumbers(), highlightSpecialChars(), drawSelection(), dropCursor(), history(), bracketMatching(),
        lineEndings.extension, codeTheme, isMarkdown ? [tableNavigationKeys({ canEdit: canEditWidget, onBlocked, onBoundary: () => host.current?.parentElement?.querySelector<HTMLButtonElement>('[data-table-trigger]')?.focus() }), keymap.of(markdownFormatKeymap)] : [], keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]), language.of([]), EditorView.lineWrapping,
        preview.current.of(rendering()),
        isMarkdown && bridge ? markdownLinkGestures(bridge.openLink) : [],
        comfort.current.of(comfortScrolling(useAppearance.getState().comfortScroll)),
        editable.current.of([EditorState.readOnly.of(session.locked), EditorView.editable.of(!session.locked)]),
        EditorState.transactionFilter.of(transaction => {
          if (!transaction.docChanged) return transaction
          if (!canEdit()) { queueMicrotask(() => onBlocked?.('文件正在处理，暂不能修改；当前正文已保留。')); return [] }
          const tableEdit = (isMarkdown || isTable) && (transaction.isUserEvent('input.table') || transaction.isUserEvent('input.paste.table') || transaction.isUserEvent('delete.table'))
          try { lineEndings.serialize(transaction.state, tableEdit); return transaction }
          catch (error) { queueMicrotask(() => onBlocked?.(error instanceof Error ? error.message : '原始字节映射校验失败，未应用编辑。')); return [] }
        }),
        EditorView.domEventHandlers({
          focus: (_event, view) => { queueMicrotask(() => { if (!disposed && view.hasFocus) focusTableCell(view) }) },
          compositionstart: () => { if (canEdit()) sessions.setComposing(path, true) },
          compositionend: (_event, view) => finishComposition(view),
          blur: (_event, view) => { if (session.composing) finishComposition(view) },
          dragover: (event) => {
            if (!bridge || !hasEntryTransfer(event.dataTransfer)) return false
            event.preventDefault(); event.dataTransfer!.dropEffect = 'copy'; return true
          }, paste: (event, view) => {
            if (handleFiles(event, view, event.clipboardData?.files)) return true
            const text = event.clipboardData?.getData('text/plain')
            if (!text) {
              if (event.clipboardData?.getData('text/html')) { event.preventDefault(); onBlocked?.('剪贴板只有富 HTML，未自动转换；请使用纯文本粘贴。'); return true }
              return false
            }
            event.preventDefault()
            if (!canEdit()) return true
            try { view.dispatch(lineEndings.paste(view.state, text)) }
            catch (error) { onBlocked?.(error instanceof Error ? error.message : '粘贴失败，原文已保留。') }
            return true
          }, drop: (event, view) => {
            if (bridge && event.dataTransfer?.types.includes(entryMime)) {
              event.preventDefault()
              if (!canEdit()) return true
              const entry = readEntryTransfer(event.dataTransfer)
              const reference = entry && bridge.reference(entry)
              if (reference) {
                const position = view.posAtCoords({ x: event.clientX, y: event.clientY }) ?? view.state.selection.main.head
                view.dispatch({ changes: { from: position, insert: referenceMarkdown(reference) } }); view.focus()
              }
              return true
            }
            return handleFiles(event, view, event.dataTransfer?.files)
          } }),
        EditorView.updateListener.of((update) => {
          if (onWordCount && (update.docChanged || update.selectionSet)) {
            clearTimeout(countTimer)
            countTimer = setTimeout(() => { if (!disposed && current()) onWordCount(session.id, generation, countWords(update.view.state)) }, 120)
          }
          if (update.selectionSet && update.view.hasFocus) queueMicrotask(() => { if (!disposed && update.view.hasFocus) focusTableCell(update.view) })
          if (update.docChanged || update.viewportChanged || update.selectionSet) update.view.dom.dispatchEvent(new Event('folio-navigation'))
          if (update.docChanged) {
            for (const [id, position] of uploads) uploads.set(id, update.changes.mapPos(position))
            if (!disposed && current()) {
              if (update.view.composing || update.view.compositionStarted) sessions.setComposing(path, true)
               sessions.update(session.path, lineEndings.serialize(update.state))
              if (session.viewer === 'table') update.view.dom.dispatchEvent(new Event('folio-table-document'))
            }
          }
        }),
      ],
    }) })
    view.scrollDOM.tabIndex = 0
    view.scrollDOM.setAttribute('aria-label', '编辑器滚动区域')
    editorView.current = view
    setNavigationView(view)
    if (session.viewer === 'markdown') view.dispatch({ effects: language.reconfigure(markdown({ base: commonmarkLanguage, extensions: [GFM, mathMarkdown], codeLanguages, pasteURLAsLink: false })) })
    else {
      const description = LanguageDescription.matchFilename(languages, session.path)
      if (description) void description.load().then((support) => { if (!disposed) view.dispatch({ effects: language.reconfigure(support) }) }).catch(() => onBlocked?.('语言高亮加载失败，当前仍可编辑纯文本。'))
    }
    // 远程变更后首次挂载时定位到第一处改动；同一次变更只定位一次。
    const firstMark = session.externalUpdate && !revealedUpdates.has(session.externalUpdate.id) ? session.externalUpdate.marks[0] : undefined
    if (firstMark && session.externalUpdate) {
      const updateId = session.externalUpdate.id
      const line = view.state.doc.line(Math.min(Math.max(1, firstMark.line), view.state.doc.lines))
      restoreFrame.current = requestAnimationFrame(() => {
        restoreFrame.current = null
        revealedUpdates.add(updateId)
        // 已在可视区时不滚动；否则留出约三分之一视口的上下文。
        view.dispatch({ effects: EditorView.scrollIntoView(line.from, { y: 'nearest', yMargin: Math.round(view.scrollDOM.clientHeight / 3) }) })
      })
    } else if (saved) {
      const position = saved
      restoreFrame.current = requestAnimationFrame(() => {
        restoreFrame.current = null
        if (position.mode === session.mode) {
          view.scrollDOM.scrollTop = position.scrollTop
          view.scrollDOM.scrollLeft = position.scrollLeft
        } else {
          view.dispatch({ effects: EditorView.scrollIntoView(position.head, { y: 'center' }) })
        }
      })
    }
    if (onWordCount) onWordCount(session.id, generation, countWords(view.state))
    const capturePosition = () => {
      // 旧视图的偏移不能标记成外部新正文的版本。
      if (session.generation !== generation || session.path !== path || restoreFrame.current !== null) return
      const { anchor, head } = view.state.selection.main
      const position = { anchor, head, mode: displayedMode.current, scrollTop: Math.max(0, view.scrollDOM.scrollTop), scrollLeft: Math.max(0, view.scrollDOM.scrollLeft) }
      session.sourceView = { ...position, generation }
      if (positionKey) {
        try { writePosition(localStorage, positionKey, session, position) }
        catch { warnPosition() }
      }
    }
    if (positionKey) window.addEventListener('pagehide', capturePosition)
    return () => {
      window.removeEventListener('pagehide', capturePosition)
      // 在 React 移除编辑器 DOM 前读取滚动位置。
      capturePosition()
      disposed = true; clearTimeout(compositionTimer); clearTimeout(countTimer)
      if (sessions.has(session.path) && sessions.get(session.path) === session && session.composing) sessions.setComposing(session.path, false, true)
      if (restoreFrame.current !== null) cancelAnimationFrame(restoreFrame.current)
      restoreFrame.current = null
      tableSerializer.current = undefined; editorView.current = null; view.destroy()
    }
  }, [session, sessions, onBlocked, bridge, isMarkdown, positionKey, onWordCount])
  useEffect(() => {
    const view = editorView.current
    if (!view || displayedMode.current === session.mode) return
    displayedMode.current = session.mode
    const canEdit = () => !session.composing && !session.compositionInterrupted && !session.locked && !sessions.isLocked(session.path)
    view.dispatch({ effects: preview.current.reconfigure([editorAttributes(isMarkdown && session.mode === 'rich'), ...(isMarkdown && session.mode === 'rich'
      ? [markdownLivePreview({ canEdit, onBlocked }), markdownPreviewBlocks({ ...cellOptions.current, bridge, revealTables: () => !!session.externalUpdate }), markdownMathPreview({ revealSource: () => !!session.externalUpdate, canReveal: () => !session.composing && !session.compositionInterrupted, onBlocked }), codeControls.current] : [])]) })
    view.requestMeasure()
  }, [session.mode, isMarkdown, session, sessions, bridge, onBlocked])
  useEffect(() => {
    editorView.current?.dispatch({ effects: comfort.current.reconfigure(comfortScrolling(comfortScroll)) })
  }, [comfortScroll])
  useEffect(() => {
    editorView.current?.dispatch({ effects: editable.current.reconfigure([EditorState.readOnly.of(session.locked), EditorView.editable.of(!session.locked)]) })
  }, [session.locked, session.composing, session.compositionInterrupted])
  useEffect(() => {
    const view = editorView.current
    if (!view || !searchTarget || searchTarget.path !== session.path || session.locked) return
    const location = searchTarget.location
    let range: { from: number; to: number } | undefined
    if (location) {
      if (location.line <= view.state.doc.lines) {
        const line = view.state.doc.line(location.line)
        const from = location.column - 1
        if (line.text.slice(from, from + searchTarget.query.length) === searchTarget.query) range = { from: line.from + from, to: line.from + from + searchTarget.query.length }
      }
    } else range = literalRange(view.state.doc.toString(), searchTarget.query)
    if (range) {
      if (!isMarkdown && session.mode === 'rich') sessions.setMode(session.path, 'source')
      // 显式搜索导航优先，不能再被初始化的延迟滚动恢复覆盖。
      if (restoreFrame.current !== null) cancelAnimationFrame(restoreFrame.current)
      restoreFrame.current = null
      view.dispatch({ selection: { anchor: range.from, head: range.to }, effects: EditorView.scrollIntoView(range.from, { y: 'center' }) })
      view.focus()
    }
    onSearchLocated?.(searchTarget, !!range)
  }, [searchTarget, onSearchLocated, session, session.locked, sessions, isMarkdown])
  return <div className="editor-content-column">{isMarkdown && formatbarVisible && <div id={`formatbar-${session.id}`} className="editor-formatbar" role="toolbar" aria-label="Markdown 格式">{formats.map(({ label, icon: Icon, run }) => <Button key={label} size="icon" aria-label={label} title={label} disabled={session.locked || session.composing} onMouseDown={event => event.preventDefault()} onClick={() => { if (editorView.current) run(editorView.current) }}><Icon size={15} /></Button>)}<TableControls view={navigationView} disabled={!!(session.locked || session.composing || session.compositionInterrupted)} onBlocked={onBlocked} /></div>}
    <div hidden={showTable || showTree} className={`source-host ${isMarkdown ? 'markdown-host' : ''} ${isMarkdown && session.mode === 'rich' ? 'live-preview-host' : ''}`} data-mode={isMarkdown ? session.mode : 'source'} ref={host} />
    {showTree && navigationView && <JsonTree source={treeSource} locate={(from, to) => {
      sessions.setMode(session.path, 'source')
      requestAnimationFrame(() => {
        if (editorView.current !== navigationView || session.mode !== 'source') return
        // 树中的范围对应原文，CodeMirror 去掉 BOM 并将 CRLF 视作一个字符。
        const normalized = (text: string) => text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
        if (normalized(treeSource) !== navigationView.state.doc.toString()) {
          onBlocked?.('正文已变化，请重新打开树形视图定位。')
          return
        }
        const anchor = normalized(treeSource.slice(0, from)).length
        const head = normalized(treeSource.slice(0, to)).length
        navigationView.dispatch({ selection: { anchor, head }, effects: EditorView.scrollIntoView(anchor, { y: 'center' }) })
        navigationView.focus()
      })
    }} />}
    {showTable && navigationView && <TableGrid view={navigationView} raw={rawTableSource} path={session.path} workspaceId={workspaceId} queryKey={positionKey && `folio.table-query.v1:${JSON.stringify([positionKey, session.path])}`} disabled={session.locked || !!session.compositionInterrupted} imeActive={!!session.composing} onComposition={tableComposition} onSource={() => sessions.setMode(session.path, 'source')} onBlocked={onBlocked} />}
    {!showTable && !showTree && navigationTarget && navigationView && createPortal(<SourceNavigation view={navigationView} markdown={isMarkdown} />, navigationTarget)}
  </div>
}
