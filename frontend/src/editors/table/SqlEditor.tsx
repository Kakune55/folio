import { useLayoutEffect, useRef, type RefObject } from 'react'
import { EditorState, Prec } from '@codemirror/state'
import { Decoration, drawSelection, EditorView, keymap, placeholder, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view'
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import { acceptCompletion, autocompletion, closeCompletion, completionStatus, moveCompletionSelection, startCompletion } from '@codemirror/autocomplete'
import { forEachDiagnostic, forceLinting, linter } from '@codemirror/lint'
import { singleLineSql, sqlCompletion, type CompletionData } from './query/completion'
import { lex, MAX_QUERY_LENGTH } from './query/lexer'
import { keywords } from './query/parser'
import { queryDiagnostics } from './query/validate'

type Props = {
  editorRef: RefObject<EditorView | null>; draft: RefObject<string>; data: CompletionData; value?: string
  onRun: (sql: string) => void; onExit: () => void
}

const marks = {
  keyword: Decoration.mark({ class: 'dt-sql-keyword' }),
  string: Decoration.mark({ class: 'dt-sql-string' }),
  number: Decoration.mark({ class: 'dt-sql-number' }),
}
function highlight(state: EditorState) {
  const sql = state.sliceDoc(0, Math.min(state.doc.length, MAX_QUERY_LENGTH))
  return Decoration.set(lex(sql, true).flatMap(token => {
    const mark = token.kind === 'word' && keywords.has(token.text.toUpperCase()) ? marks.keyword
      : token.kind === 'string' ? marks.string : token.kind === 'number' ? marks.number : undefined
    return mark ? [mark.range(token.offset, token.end)] : []
  }))
}
const sqlHighlight = ViewPlugin.fromClass(class {
  decorations: DecorationSet
  constructor(view: EditorView) { this.decorations = highlight(view.state) }
  update(update: ViewUpdate) { if (update.docChanged) this.decorations = highlight(update.state) }
}, { decorations: plugin => plugin.decorations })

export function SqlEditor(props: Props) {
  const { editorRef, value } = props
  const host = useRef<HTMLDivElement>(null), latest = useRef(props)
  useLayoutEffect(() => { latest.current = props })
  useLayoutEffect(() => {
    const view = new EditorView({ parent: host.current!, state: EditorState.create({
      doc: singleLineSql(latest.current.value ?? latest.current.draft.current),
      extensions: [
        drawSelection(),
        history(), keymap.of([...defaultKeymap, ...historyKeymap]),
        EditorState.transactionFilter.of(tr => tr.docChanged && tr.newDoc.lines !== 1 ? [] : tr),
        EditorView.clipboardInputFilter.of(singleLineSql),
        EditorView.contentAttributes.of(view => {
          let invalid = false
          forEachDiagnostic(view.state, diagnostic => { invalid ||= diagnostic.severity === 'error' })
          return { 'aria-label': 'SQL 查询', 'aria-multiline': 'false', 'aria-invalid': String(invalid),
            autocapitalize: 'off', autocomplete: 'off', spellcheck: 'false', enterkeyhint: 'go' }
        }),
        placeholder('SELECT * WHERE #1 > 10'), sqlHighlight,
        autocompletion({ override: [sqlCompletion(() => latest.current.data)], activateOnTyping: true, defaultKeymap: false, icons: false, interactionDelay: 0 }),
        linter(view => {
          const sql = view.state.doc.toString(), { columns, types } = latest.current.data
          return queryDiagnostics(sql, columns, types).map(({ fix, detail, ...hint }) => ({
            ...hint,
            renderMessage: detail ? () => {
              const fragment = document.createDocumentFragment(), secondary = document.createElement('span')
              secondary.className = 'dt-sql-lint-detail'
              secondary.textContent = detail
              fragment.append(hint.message, secondary)
              return fragment
            } : undefined,
            actions: fix ? [{ name: fix.label, apply(editor) {
              // 跨引号／语句的改法依赖原文，过时提示不能覆盖新输入。
              if (editor.state.doc.toString() === sql && !editor.compositionStarted) {
                closeCompletion(editor)
                editor.dispatch({ changes: { from: fix.from, to: fix.to, insert: fix.insert }, userEvent: 'input' })
                editor.focus()
              }
              forceLinting(editor)
            } }] : undefined,
          }))
        }, { delay: 250 }),
        Prec.highest(EditorView.domEventHandlers({ keydown(event, view) {
          if (event.isComposing || event.keyCode === 229 || view.compositionStarted) return false
          const active = completionStatus(view.state) === 'active'
          switch (event.key) {
            case 'Enter':
              if (!active) { closeCompletion(view); latest.current.onRun(view.state.doc.toString()) }
              else acceptCompletion(view)
              return true
            case 'Escape':
              if (!active) latest.current.onExit()
              else closeCompletion(view)
              return true
            case 'Tab': return active && acceptCompletion(view)
            case ' ': return event.ctrlKey && !event.altKey && startCompletion(view)
            case 'ArrowDown': return moveCompletionSelection(true)(view)
            case 'ArrowUp': return moveCompletionSelection(false)(view)
          }
          return false
        } })),
        EditorView.updateListener.of(update => { if (update.docChanged) latest.current.draft.current = update.state.doc.toString() }),
      ],
    }) })
    editorRef.current = view
    view.focus()
    return () => { editorRef.current = null; view.destroy() }
  }, [editorRef])
  useLayoutEffect(() => {
    if (value === undefined) return
    const view = editorRef.current!
    const next = singleLineSql(value)
    if (view.state.doc.toString() !== next) {
      closeCompletion(view)
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: next } })
    }
  }, [editorRef, value])
  useLayoutEffect(() => {
    const view = editorRef.current!
    closeCompletion(view)
    forceLinting(view)
  }, [editorRef, props.data])
  // 表格和搜索层的快捷键不应接管 SQL 的输入法、撤销或退出操作。
  return <div className="dt-sql-editor" ref={host} onKeyDown={event => event.stopPropagation()} />
}
