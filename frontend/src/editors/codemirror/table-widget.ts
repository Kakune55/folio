import { EditorState, type Text } from '@codemirror/state'
import { defaultKeymap, redo, undo } from '@codemirror/commands'
import { EditorView, keymap, WidgetType } from '@codemirror/view'
import { tableCellTransaction, tableClipboardValue, tableNavigation, tablePasteTransaction, tableTransaction, type tableAlignments } from './tables'
import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { TableControls } from './TableControls'
import type { SyntaxNode } from '@lezer/common'
import { markdownLinkTarget, markdownReferences } from './links'
import { followMarkdownLink } from './link-gestures'
import { renderTableInline } from './table-inline'
import { includesCell, rangeRows, rectangle, serializeTsv, type Position } from '../table/selection'

export type TableWidgetOptions = {
  canEdit?: () => boolean
  canEditCell?: () => boolean
  onBlocked?: (message: string) => void
  onCellComposition?: (active: boolean, view: EditorView, interrupted?: boolean) => void
  bridge?: { openLink: (href: string) => void }
}
export type TableCell = { from: number; to: number; text: string; node?: SyntaxNode }
type Active = { view: EditorView; row: number; column: number; from: number; to: number; doc: Text; writing: boolean; composing: boolean }
const lives = new WeakMap<HTMLElement, { update: (widget: TableWidget) => void; destroy: () => void }>()

export function focusTableCell(view: EditorView) {
  view.dom.querySelectorAll('.folio-preview-table').forEach(root => root.dispatchEvent(new Event('folio-table-focus')))
}

export class TableWidget extends WidgetType {
  readonly rows: TableCell[][]
  readonly raw: string
  readonly options: TableWidgetOptions
  readonly alignments: NonNullable<ReturnType<typeof tableAlignments>>
  readonly document: Text
  constructor(rows: TableCell[][], raw: string, options: TableWidgetOptions, alignments: NonNullable<ReturnType<typeof tableAlignments>>, document: Text) {
    super(); this.rows = rows; this.raw = raw; this.options = options; this.alignments = alignments; this.document = document
  }
  eq(other: TableWidget) { return this.document === other.document && this.raw === other.raw && this.rows[0][0].from === other.rows[0][0].from && this.options === other.options }
  get estimatedHeight() { return this.rows.length * 38 + 52 }
  toDOM(outer: EditorView) {
    const root = document.createElement('div'), table = document.createElement('table')
    root.className = 'folio-preview-table'
    root.contentEditable = 'false'
    let widget = { rows: this.rows, options: this.options, alignments: this.alignments, document: this.document }
    let active: Active | undefined, destroyed = false, syncing = false
    const cells: HTMLElement[][] = []
    const points = new WeakMap<Element, Position>()
    let anchor: Position | undefined, rangeEnd: Position | undefined, focusPending = false, returningToBody = false
    const grid = document.createElement('div')
    grid.className = 'folio-table-grid'
    const columns = document.createElement('colgroup')
    const lockWidths = () => {
      if (table.style.width || !table.isConnected) return
      const width = table.getBoundingClientRect().width
      const widths = cells[0].map(cell => cell.getBoundingClientRect().width)
      if (!width || widths.some(value => !value)) return
      for (const value of widths) {
        const col = document.createElement('col'); col.style.width = `${value}px`; columns.append(col)
      }
      table.style.width = `${width}px`
      table.classList.add('folio-table-fixed')
    }
    const unlockWidths = () => {
      table.classList.remove('folio-table-fixed'); table.style.removeProperty('width'); columns.replaceChildren()
    }
    let referenceState: EditorState | undefined, references: ReadonlyMap<string, string> | undefined
    const linkTarget = (node: SyntaxNode) => {
      const state = outer.state
      if (referenceState !== state) { referenceState = state; references = undefined }
      if (node.name === 'Link' && node.getChildren('LinkMark').length === 2) references ??= markdownReferences(state)
      return markdownLinkTarget(state, node, references)
    }
    const renderCell = (td: HTMLElement, row: number, column: number) => {
      const cell = widget.rows[row]?.[column]
      td.replaceChildren()
      if (cell?.node) renderTableInline(td, outer.state, cell.node, linkTarget)
      else td.textContent = cell?.text ?? ''
      td.setAttribute('aria-label', td.textContent?.trim() || `${row === 0 ? '表头' : `第 ${row} 行`}，第 ${column + 1} 列，空单元格`)
    }
    const writable = () => !destroyed && outer.dom.isConnected && !outer.state.readOnly && outer.state.facet(EditorView.editable) && (widget.options.canEditCell?.() ?? widget.options.canEdit?.() ?? true)
    const report = (message: string) => widget.options.onBlocked?.(message)
    const controlsHost = document.createElement('div'), initialHost = document.createElement('div')
    const controls = createRoot(controlsHost)
    const composing = () => outer.composing || outer.compositionStarted || !!(active?.composing || active?.view.composing || active?.view.compositionStarted)
    const canControl = () => writable() && widget.options.canEdit?.() !== false && !composing()
    const blocked = () => report('当前不能编辑表格，请先处理未确认输入或文件操作。')
    const paintSelection = () => {
      const area = anchor && rectangle(anchor, rangeEnd ?? anchor)
      for (const [row, values] of cells.entries()) for (const [col, td] of values.entries()) {
        td.toggleAttribute('data-table-range', !active && !!area && includesCell(area, row, col))
        td.toggleAttribute('data-table-anchor', !active && anchor?.row === row && anchor.col === col)
      }
    }
    const selectCell = (point: Position, extend = false, focus = true) => {
      if (!extend || !anchor) anchor = point
      rangeEnd = extend ? point : undefined
      if (focus) cells[point.row]?.[point.col]?.focus({ preventScroll: true })
      paintSelection()
    }
    const prepareControls = (point?: Position) => {
      if (composing()) { blocked(); return false }
      if (destroyed || widget.document !== outer.state.doc) { report('表格原文已变化，请重新选择单元格。'); return false }
      const selection = outer.state.selection.main
      const selected = widget.rows.flat().find(cell => selection.from >= cell.from && selection.to <= cell.to)
      const preferred = point ?? anchor
      const cell = preferred ? widget.rows[preferred.row][preferred.col] : selected ?? widget.rows[0][0]
      outer.dispatch({ selection: { anchor: cell.from, head: cell.to } })
      return true
    }
    const restore = () => { if (anchor) cells[anchor.row]?.[anchor.col]?.focus({ preventScroll: true }) }
    const value = (row: number, col: number) => tableClipboardValue(widget.rows[row][col].text)
    const copyTable = () => {
      if (!navigator.clipboard) { report('无法写入剪贴板，请检查浏览器权限。'); return }
      void navigator.clipboard.writeText(serializeTsv(widget.rows.map((row, i) => row.map((_, col) => value(i, col)))))
        .catch(() => report('无法写入剪贴板，请检查浏览器权限。'))
    }
    queueMicrotask(() => {
      if (!destroyed) controls.render(createElement(TableControls, { view: outer, disabled: false, canEdit: canControl, onBlocked: report, local: {
        prepare: prepareControls, restore, copy: copyTable,
        context: target => {
          const element = target instanceof Element && target.closest('td, th'), point = element && points.get(element)
          if (!point) return false
          if (composing()) { blocked(); return false }
          close(); selectCell(point); return prepareControls(point)
        },
        mount: host => {
          if (!host || destroyed) return
          host.append(grid); initialHost.remove(); outer.requestMeasure()
          if (focusPending) queueMicrotask(focusSelection)
        },
      } }))
    })
    const close = (unlock = true) => {
      if (!active) return
      const previous = active; active = undefined
      if (previous.composing) widget.options.onCellComposition?.(false, previous.view, true)
      previous.view.destroy()
      const cell = cells[previous.row]?.[previous.column]
      if (cell) { cell.classList.remove('folio-table-active'); renderCell(cell, previous.row, previous.column) }
      if (unlock) { unlockWidths(); if (!destroyed) outer.requestMeasure() }
    }
    const returnToBody = (position: number) => {
      close(); anchor = rangeEnd = undefined; paintSelection()
      returningToBody = true
      outer.dispatch({ selection: { anchor: position } }); outer.focus()
      // EOF 可能正是末格的内容末尾；返回正文时不应因该选区立即重进单元格。
      queueMicrotask(() => { returningToBody = false })
    }
    const leave = () => {
      const position = widget.rows.at(-1)!.at(-1)!.to
      returnToBody(Math.min(outer.state.doc.length, outer.state.doc.lineAt(position).to + 1))
    }
    const focusSelection = () => {
      if (destroyed || returningToBody || !outer.dom.isConnected) return
      if (!controlsHost.contains(grid) || !grid.isConnected) { focusPending = true; return }
      focusPending = false
      const selection = outer.state.selection.main
      for (const [row, values] of widget.rows.entries()) for (const [column, cell] of values.entries()) {
        if (selection.from >= cell.from && selection.to <= cell.to) { activate(row, column); return }
      }
    }
    const activate = (row: number, column: number) => {
      if (composing()) { report('请先确认或取消输入法候选，再切换单元格。'); return }
      if (!writable() || widget.options.canEdit?.() === false) { report('当前不能编辑单元格，请先处理未确认输入或文件操作。'); return }
      if (active?.row === row && active.column === column) { active.view.focus(); return }
      const cell = widget.rows[row]?.[column], td = cells[row]?.[column]
      if (!cell || !td) return
      lockWidths(); close(false)
      // 先同步原文选区，现有行列工具与撤销始终作用于同一个外层文档。
      outer.dispatch({ selection: { anchor: cell.from, head: cell.to } })
      td.textContent = ''; td.classList.add('folio-table-active')
      const navigate = (backward: boolean, vertical = false) => {
        if (!active || composing()) return false
        if (!canControl()) { blocked(); return true }
        const result = tableNavigation(outer.state, backward, vertical)
        if (!result) return false
        if ('error' in result) { report(result.error); return true }
        if ('boundary' in result) {
          close(); paintSelection(); outer.dom.closest('.editor-content-column')?.querySelector<HTMLButtonElement>('[data-table-trigger]')?.focus(); return true
        }
        outer.dispatch(result); queueMicrotask(focusSelection); return true
      }
      const history = (run: typeof undo) => () => {
        if (composing()) return false
        if (!canControl()) { blocked(); return true }
        run(outer); queueMicrotask(() => { if (outer.dom.isConnected) outer.focus() }); return true
      }
      const arrow = (direction: 'left' | 'right' | 'up' | 'down') => (view: EditorView) => {
        if (!active || composing()) return false
        const selection = view.state.selection.main, length = view.state.doc.length
        if (!selection.empty) return false
        const horizontal = direction === 'left' || direction === 'right'
        const forward = direction === 'right' || direction === 'down'
        const boundary = horizontal ? selection.head : view.moveToLineBoundary(selection, forward, true).head
        if (boundary !== (forward ? length : 0)) return false
        const targetRow = active.row + (horizontal ? 0 : forward ? 1 : -1)
        const targetColumn = active.column + (horizontal ? forward ? 1 : -1 : 0)
        if (!widget.rows[targetRow]?.[targetColumn]) return false
        if (!canControl()) { blocked(); return true }
        const position = horizontal ? forward ? 0 : widget.rows[targetRow][targetColumn].text.length : selection.head
        queueMicrotask(() => {
          if (destroyed || !outer.dom.isConnected) return
          activate(targetRow, targetColumn)
          if (active?.row === targetRow && active.column === targetColumn) active.view.dispatch({ selection: { anchor: Math.min(position, active.view.state.doc.length) }, scrollIntoView: true })
        })
        return true
      }
      const input = new EditorView({ parent: td, state: EditorState.create({ doc: cell.text, selection: { anchor: 0, head: cell.text.length }, extensions: [
        EditorView.contentAttributes.of({ 'aria-label': `表格第 ${row === 0 ? '表头' : row} 行，第 ${column + 1} 列`, 'aria-description': 'Tab 切换单元格，Enter 前往下一行，Escape 返回正文；字面管线请加反斜线转义。' }),
        EditorView.lineWrapping,
        keymap.of([
          { key: 'ArrowLeft', run: arrow('left') }, { key: 'ArrowRight', run: arrow('right') },
          { key: 'ArrowUp', run: arrow('up') }, { key: 'ArrowDown', run: arrow('down') },
          { key: 'Tab', run: () => navigate(false) }, { key: 'Shift-Tab', run: () => navigate(true) },
          { key: 'Enter', run: () => navigate(false, true) },
          { key: 'Escape', run: () => { if (composing()) return false; leave(); return true } },
          { key: 'Mod-z', run: history(undo) }, { key: 'Mod-Shift-z', run: history(redo) }, { key: 'Mod-y', run: history(redo) },
          { key: 'Mod-End', run: () => { if (composing()) return false; returnToBody(outer.state.doc.length); return true } },
          { key: 'Mod-Home', run: () => { if (composing()) return false; returnToBody(0); return true } },
          ...defaultKeymap,
        ]),
        EditorState.transactionFilter.of(transaction => {
          if (syncing || !transaction.docChanged) return transaction
          if (!active || !writable() || active.doc !== outer.state.doc) { report('正文或文件状态已变化，未写入旧单元格；请重新选择单元格。'); return [] }
          const result = tableCellTransaction(outer.state, active.from, active.to, transaction.newDoc.toString())
          if ('error' in result) { report(result.error); return [] }
          return transaction
        }),
        EditorView.updateListener.of(update => {
          if (syncing || !update.docChanged || !active) return
          const current = active, value = update.state.doc.toString()
          const result = tableCellTransaction(outer.state, current.from, current.to, value)
          if ('error' in result) { report(result.error); return }
          current.writing = true
          try {
            outer.dispatch(result)
            if (outer.state.sliceDoc(current.from, current.from + value.length) !== value) {
              report('单元格事务未应用，原文已保留，请核对源码。')
              queueMicrotask(() => {
                if (destroyed || active !== current) return
                syncing = true
                try { current.view.dispatch({ changes: { from: 0, to: current.view.state.doc.length, insert: outer.state.sliceDoc(current.from, current.to) } }) }
                finally { syncing = false }
              })
              return
            }
            current.to = current.from + value.length; current.doc = outer.state.doc
          } finally { current.writing = false }
          outer.requestMeasure()
        }),
        EditorView.domEventHandlers({
          compositionstart: (_event, view) => { if (active) active.composing = true; widget.options.onCellComposition?.(true, view) },
          compositionend: (_event, view) => { if (active) active.composing = false; widget.options.onCellComposition?.(false, view) },
          blur: (_event, view) => {
            if (active?.composing) { active.composing = false; widget.options.onCellComposition?.(false, view, true) }
            queueMicrotask(() => { if (active?.view === view && !view.hasFocus) { close(); paintSelection() } })
          },
          paste: event => {
            if (!canControl()) { event.preventDefault(); blocked(); return true }
            if (event.clipboardData?.files.length || (!event.clipboardData?.getData('text/plain') && event.clipboardData?.getData('text/html'))) { event.preventDefault(); report('单元格只接受纯文本，附件或 HTML 请在正文中处理。'); return true }
            return false
          },
          drop: event => { event.preventDefault(); report('单元格暂不支持拖放，请使用纯文本粘贴或源码编辑。'); return true },
        }),
      ] }) })
      active = { view: input, row, column, from: cell.from, to: cell.to, doc: outer.state.doc, writing: false, composing: false }
      selectCell({ row, col: column }, false, false)
      input.focus(); outer.requestMeasure()
    }
    const render = () => {
      table.replaceChildren(columns); cells.length = 0
      for (const [row, values] of widget.rows.entries()) {
        const tr = document.createElement('tr'), elements: HTMLElement[] = []
        for (const column of values.keys()) {
          const td = document.createElement(row === 0 ? 'th' : 'td')
          const point = { row, col: column }; points.set(td, point)
          renderCell(td, row, column); td.tabIndex = 0
          td.style.textAlign = widget.alignments[column] === 'none' ? 'left' : widget.alignments[column] ?? 'left'
          td.addEventListener('mousedown', event => { if (!td.classList.contains('folio-table-active')) event.preventDefault() })
          td.addEventListener('focus', () => { if (anchor !== point && rangeEnd !== point && !active) selectCell(point, false, false) })
          td.addEventListener('click', event => {
            if (event.shiftKey && !td.classList.contains('folio-table-active')) {
              if (composing()) { blocked(); return }
              close(); selectCell(point, true); return
            }
            const href = (event.target as Element).closest<HTMLElement>('[data-table-link]')?.dataset.tableLink
            if (href && (event.ctrlKey || event.metaKey) && widget.options.bridge) {
              if (composing()) report('请先确认或取消输入法候选，再打开链接。')
              else followMarkdownLink(outer, href, widget.options.bridge.openLink)
              return
            }
            if (!td.classList.contains('folio-table-active')) activate(row, column)
          })
          td.addEventListener('keydown', event => {
            if (event.target !== td || composing() || event.isComposing || event.keyCode === 229) return
            if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); activate(row, column) }
            if (event.key === 'Escape') { event.preventDefault(); leave() }
            if ((event.metaKey || event.ctrlKey) && ['z', 'y'].includes(event.key.toLowerCase())) {
              event.preventDefault()
              if (!canControl()) { blocked(); return }
              if (event.shiftKey || event.key.toLowerCase() === 'y') redo(outer); else undo(outer)
            }
          })
          tr.append(td); elements.push(td)
        }
        table.append(tr); cells.push(elements)
      }
    }
    const add = (direction: 'row' | 'column') => {
      if (!canControl()) { blocked(); return }
      if (widget.document !== outer.state.doc) { report('表格原文已变化，请重新选择单元格。'); return }
      const rows = widget.rows
      const cell = direction === 'row' ? rows.at(-1)![0] : rows[anchor?.row ?? Math.min(1, rows.length - 1)].at(-1)!
      const result = tableTransaction(outer.state, direction === 'row' ? 'insertRowAfter' : 'insertColumnAfter', cell.from)
      if ('error' in result) { report(result.error); return }
      outer.dispatch(result); queueMicrotask(focusSelection)
    }
    const edge = (direction: 'row' | 'column', label: string) => {
      const area = document.createElement('div'), button = document.createElement('button')
      area.className = `folio-table-edge folio-table-edge-${direction}`
      button.type = 'button'; button.textContent = '+'; button.title = label; button.setAttribute('aria-label', label)
      button.addEventListener('pointerdown', event => { if (composing()) event.preventDefault() })
      button.addEventListener('click', () => add(direction)); area.append(button)
      return area
    }
    grid.addEventListener('copy', event => {
      if (active || !anchor || !event.clipboardData) return
      event.preventDefault(); event.stopPropagation()
      event.clipboardData.setData('text/plain', serializeTsv(rangeRows(rectangle(anchor, rangeEnd ?? anchor), value)))
    })
    grid.addEventListener('paste', event => {
      if (active || !anchor) return
      event.preventDefault(); event.stopPropagation()
      if (!canControl()) { blocked(); return }
      if (widget.document !== outer.state.doc) { report('表格原文已变化，请重新选择单元格。'); return }
      if (!event.clipboardData?.types.includes('text/plain')) { report('表格只接受纯文本 TSV，未粘贴。'); return }
      const result = tablePasteTransaction(outer.state, widget.rows[anchor.row][anchor.col].from, event.clipboardData.getData('text/plain'))
      if ('error' in result) { report(result.error); return }
      outer.dispatch(result.spec)
      if (result.ignored) report(`超出表格范围，已截断 ${result.ignored} 个单元格。`)
    })
    render(); grid.append(table, edge('column', '在末尾追加列'), edge('row', '在末尾追加行'))
    // 短文档的 .cm-content 已填满视口，异步挂载表格不改变其总高度，CM 可能不再测量各块。
    // 在首次测量前就挂载网格并留出工具条高度，等上下文菜单挂载后再移入它的触发容器。
    const toolbarSpacer = document.createElement('div'), initialGridHost = document.createElement('div')
    toolbarSpacer.className = 'folio-table-local-controls'; toolbarSpacer.setAttribute('aria-hidden', 'true')
    initialGridHost.append(grid); initialHost.append(toolbarSpacer, initialGridHost); root.append(initialHost, controlsHost)
    root.addEventListener('folio-table-focus', focusSelection)
    lives.set(root, {
      update: next => {
        const shapeChanged = widget.rows.length !== next.rows.length || widget.rows[0].length !== next.rows[0].length
        const previous = widget; widget = next
        if (shapeChanged) { close(); anchor = rangeEnd = undefined; render(); return }
        for (const [row, values] of widget.rows.entries()) for (const [column, cell] of values.entries()) {
          const td = cells[row][column]
          td.style.textAlign = widget.alignments[column] === 'none' ? 'left' : widget.alignments[column] ?? 'left'
          if (active?.row === row && active.column === column) {
            if (!active.writing && active.doc !== outer.state.doc) {
              const current = active
              if (current.composing) { report('正文在输入法候选期间变化，请核对草稿。'); close(); return }
              current.from = cell.from; current.to = cell.to; current.doc = outer.state.doc
              if (current.view.state.doc.toString() === cell.text) continue
              // 外层撤销/重做才同步回当前单元格；同步本身不得再次写原文。
              const view = current.view; syncing = true
              try { view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: cell.text }, selection: { anchor: 0, head: cell.text.length } }) }
              finally { syncing = false }
            }
          } else if (previous.rows[row][column].text !== cell.text || cell.text.includes('[')) renderCell(td, row, column)
        }
      },
      destroy: () => { destroyed = true; close(); queueMicrotask(() => controls.unmount()) },
    })
    return root
  }
  updateDOM(dom: HTMLElement, _view: EditorView, previous: TableWidget) {
    if (this.options !== previous.options) return false
    const life = lives.get(dom)
    if (!life) return false
    life.update(this); return true
  }
  destroy(dom: HTMLElement) { lives.get(dom)?.destroy(); lives.delete(dom) }
}
