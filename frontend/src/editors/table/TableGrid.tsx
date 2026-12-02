import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { ClipboardEvent, KeyboardEvent, ReactNode } from 'react'
import { EditorView } from '@codemirror/view'
import type { EditorState, Text } from '@codemirror/state'
import { isolateHistory, redo, undo } from '@codemirror/commands'
import * as ContextMenu from '@radix-ui/react-context-menu'
import * as Menu from '@radix-ui/react-dropdown-menu'
import { Database, MoreHorizontal, Play, PanelLeft, PanelTop, Pencil, Search, X } from 'lucide-react'
import { Button } from '../../components/ui/button'
import { checkTableSize, columnName, deleteRow, editCell, editColumn, insertRow, insertRowAbove, parseDelimited } from './delimited'
import type { Delimiter, Edit, ParsedTable } from './delimited'
import { inferColumnTypes, typeNames } from './column-types'
import { inspectTableFormat } from './format'
import { detectDelimiter } from './detect'
import { loadDelimiter, storeDelimiter } from './delimiter-preference'
import { TableFormatInfo, type DelimiterControls } from './TableFormatInfo'
import { visibleRows, type Sort } from './row-order'
import { includesCell, originalCell, planClear, planPaste, rangeRows, rectangle, selectionSummary, serializeTsv, type Position } from './selection'
import { executeQuery } from './query/worker-client'
import type { QueryOutcome } from './query/query.worker'
import { queryColumns, quoteLiteral } from './query/columns'
import { singleLineSql } from './query/completion'
import { SqlEditor } from './SqlEditor'
import './table.css'

type Props = {
  view: EditorView; raw: (state?: EditorState) => string; path: string; workspaceId: string; disabled: boolean; imeActive: boolean; queryKey?: string
  onComposition: (active: boolean, interrupted?: boolean) => void
  onSource: () => void; onBlocked?: (message: string) => void
}
const rowHeight = 40
type ActiveCell = Position & { slot?: number; derived?: boolean }
type QueryBar = 'search' | 'sql'
const noRows: number[] = []
const freezeKey = 'folio.table-freeze-first-column.v1'
const arrowSteps: Record<string, Position | undefined> = { ArrowUp: { row: -1, col: 0 }, ArrowDown: { row: 1, col: 0 }, ArrowLeft: { row: 0, col: -1 }, ArrowRight: { row: 0, col: 1 } }
function loadFreeze() {
  try { return { frozen: localStorage.getItem(freezeKey) === '1', unavailable: false } }
  catch { return { frozen: false, unavailable: true } }
}
function clickedCell(target: EventTarget) {
  const cell = (target as Element).closest<HTMLElement>('[data-view-row]')
  return cell ? { row: Number(cell.dataset.viewRow), col: Number(cell.dataset.viewCol) } : undefined
}
function loadSql(key?: string) {
  try { return { sql: key ? singleLineSql(localStorage.getItem(key) ?? '') : '', unavailable: false } }
  catch { return { sql: '', unavailable: true } }
}

export function TableGrid(props: Props) {
  const { view, raw, path, workspaceId } = props
  const [preference, setPreference] = useState(() => loadDelimiter(workspaceId, path))
  // 自动结果在本次表格编辑期间保持稳定，不因局部写回而改变字段边界。
  const [automatic, setAutomatic] = useState(() => detectDelimiter(raw(), path))
  const delimiter = preference.override ?? automatic.delimiter
  const controls: DelimiterControls = {
    path, delimiter, automatic, preference,
    onChange(next) {
      if (next === undefined) setAutomatic(detectDelimiter(raw(), path))
      setPreference(storeDelimiter(workspaceId, path, next))
    },
  }
  const subscribe = useCallback((notify: () => void) => {
    view.dom.addEventListener('folio-table-document', notify)
    return () => view.dom.removeEventListener('folio-table-document', notify)
  }, [view])
  const doc = useSyncExternalStore(subscribe, () => view.state.doc)
  const parsed = useMemo(() => {
    try { checkTableSize(raw()); return { table: parseDelimited(doc.toString(), delimiter, false) } }
    catch (error) {
      return { error: error instanceof Error ? error.message : '无法解析分隔文本。' }
    }
  }, [doc, delimiter, raw])
  if (!parsed.table) return <div className="editor-error" role="alert"><p>无法显示表格：{parsed.error} 原文已保留。</p>
    <Button variant="outline" onClick={props.onSource}>切换到源码</Button> <TableFormatInfo controls={controls} /></div>
  return <Grid key={props.queryKey} {...props} table={parsed.table} doc={doc} controls={controls} />
}

function Grid({ table, doc, view, raw, disabled, imeActive, queryKey, onComposition, onBlocked, controls }: Props & { table: ParsedTable; doc: Text; controls: DelimiterControls }) {
  const [query, setQuery] = useState(''), [hide, setHide] = useState(false)
  const [filters, setFilters] = useState<Record<number, string>>({}), [filterCol, setFilterCol] = useState(0)
  const [sort, setSort] = useState<Sort>(), [hasHeader, setHasHeader] = useState(true), [queryBar, setQueryBar] = useState<QueryBar>()
  const [sqlMode, setSqlMode] = useState(false), [initialSql] = useState(() => loadSql(queryKey))
  const draftSql = useRef(initialSql.sql), sqlEditor = useRef<EditorView>(null)
  const [queryStorageUnavailable, setQueryStorageUnavailable] = useState(initialSql.unavailable)
  const [run, setRun] = useState<{ sql: string }>()
  const [execution, setExecution] = useState<{ run: { sql: string }; doc: Text; header: boolean; delimiter: Delimiter; outcome: QueryOutcome }>()
  const [selected, select] = useState<ActiveCell>({ row: 0, col: 0 }), [target, setTarget] = useState<Position>()
  const [freeze, setFreeze] = useState(loadFreeze)
  const [feedback, setFeedback] = useState<{ text: string; error?: boolean }>()
  const format = useMemo(() => inspectTableFormat(raw(), table, hasHeader), [raw, table, hasHeader])
  const columnTypes = useMemo(() => inferColumnTypes(table, hasHeader), [table, hasHeader])
  const sqlData = useMemo(() => ({ columns: queryColumns(table, hasHeader), types: columnTypes, rows: table.rows, header: hasHeader }), [table, hasHeader, columnTypes])
  // 输入期间保持显示顺序，避免修改筛选／排序列时焦点跟着行移动。
  const [editing, setEditing] = useState<Position & { slot: number; order: number[] }>()
  const isEditing = !!editing
  const delimiter = table.delimiter
  const currentExecution = execution && execution.run === run && execution.header === hasHeader && execution.delimiter === delimiter ? execution : undefined
  const currentOutcome = currentExecution?.doc === doc ? currentExecution.outcome : undefined
  useEffect(() => {
    if (!run || isEditing || currentOutcome) return
    return executeQuery({ source: doc.toString(), delimiter, header: hasHeader, columnTypes, sql: run.sql }, outcome => setExecution({ run, doc, header: hasHeader, delimiter, outcome }))
  }, [run, isEditing, currentOutcome, doc, delimiter, hasHeader, columnTypes])
  const outcome = isEditing ? currentExecution?.outcome : currentOutcome
  const result = outcome && 'result' in outcome ? outcome.result : undefined
  const projected = result?.kind === 'rows' ? result : undefined
  const derived = result?.kind === 'derived' ? result : undefined
  const pending = !!run && !outcome
  const priorOutcome = currentExecution?.outcome
  const historyAvailable = !run || !!projected || pending && priorOutcome && 'result' in priorOutcome && priorOutcome.result.kind === 'rows'
  const normalOrder = useMemo(() => run ? projected?.rows ?? noRows : visibleRows(table, sqlMode ? '' : query, !sqlMode && hide, sqlMode ? {} : filters, sqlMode ? undefined : sort, hasHeader, columnTypes), [run, projected, table, sqlMode, query, hide, filters, sort, hasHeader, columnTypes])
  const order = editing?.order ?? normalOrder
  const scroll = useRef<HTMLDivElement>(null), input = useRef<HTMLTextAreaElement>(null), search = useRef<HTMLInputElement>(null)
  const searchToggle = useRef<HTMLButtonElement>(null), sqlToggle = useRef<HTMLButtonElement>(null)
  const composing = useRef(false)
  const [top, setTop] = useState(0), [height, setHeight] = useState(480)
  useLayoutEffect(() => {
    const el = scroll.current!
    const resize = new ResizeObserver(() => setHeight(el.clientHeight))
    resize.observe(el); return () => resize.disconnect()
  }, [])
  useLayoutEffect(() => () => { if (composing.current) onComposition(false, true) }, [onComposition])
  useLayoutEffect(() => { if (editing) input.current?.focus({ preventScroll: true }) }, [editing])
  const draftRow = table.rows.length, canAppend = !sqlMode && !disabled && !view.state.readOnly
  const visibleCount = derived?.rows.length ?? (order.length + Number(canAppend))
  const start = Math.max(0, Math.floor(top / rowHeight) - 4), end = Math.min(visibleCount, start + Math.ceil(height / rowHeight) + 9)
  const indexes = Array.from({ length: Math.max(0, end - start) }, (_, i) => start + i)
  const editIndex = useMemo(() => editing ? editing.row === draftRow ? order.length : editing.order.indexOf(editing.row) : -1, [editing, draftRow, order])
  if (editIndex >= 0 && (editIndex < start || editIndex >= end)) indexes.push(editIndex)
  const allCols = useMemo(() => Array.from({ length: table.columns }, (_, i) => i), [table.columns]), cols = projected?.columns ?? allCols
  const layout = useMemo(() => ({ rows: derived || run && !projected ? noRows : hasHeader ? [0, ...order] : order, columns: cols, derived }), [derived, run, projected, hasHeader, order, cols])
  const [range, setRange] = useState<{ layout: typeof layout; anchor: Position; focus: Position; all?: boolean }>()
  const lastRow = (derived?.rows.length ?? layout.rows.length) - 1
  const totalCols = derived?.columns.length ?? cols.length
  const header = (col: number) => hasHeader ? table.rows[0].cells[col]?.value || `第 ${col + 1} 列` : `${columnName(col)} 列`
  const isHead = (row: number) => hasHeader && row === 0
  const dataRows = table.rows.length - (hasHeader ? 1 : 0)
  const filtering = !sqlMode && (!!query || Object.values(filters).some(Boolean))
  const selectedIndex = useMemo(() => layout.rows.indexOf(selected.row), [layout.rows, selected.row])
  const activeRow = (!selected.derived && selectedIndex >= 0 ? layout.rows[selectedIndex] : layout.rows[0]) ?? 0
  const activeCol = cols.includes(selected.col) ? selected.col : cols[0]
  const active = derived
    ? { row: selected.derived ? Math.min(selected.row, Math.max(0, lastRow)) : 0, col: selected.derived ? Math.min(selected.col, totalCols - 1) : 0 }
    : { row: !selected.derived ? Math.max(0, selectedIndex) : 0, col: selected.slot !== undefined && cols[selected.slot] === activeCol ? selected.slot : cols.indexOf(activeCol) }
  const currentRange = range?.layout === layout && !isEditing ? range : undefined
  const { row: activeDisplayRow, col: activeSlot } = active
  const bounds = useMemo(() => lastRow < 0 || totalCols === 0 ? undefined : currentRange?.all
    ? rectangle({ row: 0, col: 0 }, { row: lastRow, col: totalCols - 1 })
    : rectangle(currentRange?.anchor ?? { row: activeDisplayRow, col: activeSlot }, currentRange?.focus ?? { row: activeDisplayRow, col: activeSlot }),
  [lastRow, totalCols, currentRange, activeDisplayRow, activeSlot])
  const cellReference = editing ? `${columnName(editing.col)}${editing.row + 1}` : bounds && !derived ? `${columnName(activeCol)}${activeRow + 1}` : ''
  const rowCount = run ? order.length : dataRows
  const valueAt = useCallback((row: number, col: number) => derived
    ? derived.rows[row]?.[col]
    : hasHeader && row === 0 && projected?.labels?.[col] !== undefined
      ? projected.labels[col]
      : table.rows[layout.rows[row]]?.cells[cols[col]]?.value, [derived, hasHeader, projected, table, layout, cols])
  const summary = useMemo(() => bounds && (bounds.top !== bounds.bottom || bounds.left !== bounds.right)
    ? selectionSummary(bounds, valueAt, col => derived ? 'number' : columnTypes[cols[col]].type) : undefined,
  [bounds, valueAt, derived, columnTypes, cols])
  const filter = Math.min(filterCol, table.columns - 1)

  function apply(changes: Edit | Edit[]) {
    if (disabled || view.state.readOnly || view.state.doc !== doc) { onBlocked?.('表格版本或编辑权限已变化，请核对当前内容后重试。'); return }
    view.dispatch({ changes, userEvent: 'input.table' })
  }
  function begin(row: number, col: number, slot = cols.indexOf(col)) {
    if (disabled || view.state.readOnly || slot < 0 || run && (!projected || !isHead(row) && !order.includes(row))) return
    if (!(row === draftRow && canAppend || table.rows[row]?.cells[col])) return
    setRange(undefined); setFeedback(undefined); select({ row, col, slot }); setEditing({ row, col, slot, order })
  }
  function finish() {
    if (composing.current) { composing.current = false; onComposition(false, true) }
    setEditing(undefined)
  }
  function selectPoint(point: Position) {
    setRange(undefined); setFeedback(undefined)
    const origin = originalCell(layout, point.row, point.col)
    if (derived) select({ ...point, derived: true })
    else if (origin) select({ ...origin, slot: point.col })
  }
  function extend(point: Position) {
    setRange({ layout, anchor: currentRange?.anchor ?? active, focus: point })
    setFeedback(undefined)
  }
  function showPoint(point: Position) {
    const el = scroll.current
    if (!el) return
    const y = (point.row + Number(!!derived || !hasHeader)) * rowHeight
    if (y && y < el.scrollTop + rowHeight) el.scrollTop = y - rowHeight
    else if (y + rowHeight > el.scrollTop + el.clientHeight) el.scrollTop = y + rowHeight - el.clientHeight
    const head = el.querySelector('.dt-head'), cell = head?.children[point.col + 1]
    if (!head || !cell || freeze.frozen && point.col === 0) return
    const edge = el.getBoundingClientRect().left
    const inset = head.children[0].getBoundingClientRect().width + (freeze.frozen ? head.children[1].getBoundingClientRect().width : 0)
    const left = edge + inset
    const { left: x, right } = cell.getBoundingClientRect()
    if (x < left || right - x > el.clientWidth - inset) el.scrollLeft += x - left
    else if (right > edge + el.clientWidth) el.scrollLeft += right - edge - el.clientWidth
  }
  function toggleFreeze() {
    const frozen = !freeze.frozen
    try { localStorage.setItem(freezeKey, frozen ? '1' : '0'); setFreeze({ frozen, unavailable: false }) }
    catch { setFreeze({ frozen, unavailable: true }) }
  }
  const source = { table, slice: (from: number, to: number) => doc.sliceString(from, to), order: layout }
  function bulkEdit(operation: '粘贴' | '清空', text?: string) {
    const report = (message: string) => setFeedback({ text: `无法${operation}：${message}`, error: true })
    if (composing.current || imeActive || view.composing || view.compositionStarted) return report('输入法正在合成，请先确认输入。')
    if (derived || disabled || view.state.readOnly || !view.state.facet(EditorView.editable)) return report('当前表格为只读。')
    if (isEditing) return report('请先退出单元格编辑。')
    if (view.state.doc !== doc || !bounds) return report('没有可编辑的选区，请核对当前表格后重试。')
    try {
      checkTableSize(raw())
      const paste = operation === '粘贴' ? planPaste(source, active, text ?? '') : undefined
      const changes = paste?.changes ?? planClear(source, bounds)
      if (changes.length) {
        const state = view.state
        const transaction = state.update({ changes, userEvent: paste ? 'input.paste.table' : 'delete.table', annotations: isolateHistory.of('full') })
        if (!transaction.docChanged) return report('编辑权限或原文映射已变化，原文已保留。')
        checkTableSize(raw(transaction.state))
        view.dispatch(transaction)
      }
      setFeedback(paste ? { text: `已粘贴 ${paste.pasted} 个单元格${paste.ignored ? `，${paste.ignored} 个超出范围被忽略` : ''}` } : undefined)
    } catch (error) { report(error instanceof Error ? error.message : '原文已保留。') }
  }
  function copyRange(event: ClipboardEvent<HTMLDivElement>) {
    if (event.target instanceof HTMLTextAreaElement || !bounds) return
    event.preventDefault()
    event.clipboardData.setData('text/plain', serializeTsv(rangeRows(bounds, (row, col) => valueAt(row, col) ?? '')))
  }
  function pasteRange(event: ClipboardEvent<HTMLDivElement>) {
    if (event.target instanceof HTMLTextAreaElement) return
    event.preventDefault()
    if (!event.clipboardData.types.includes('text/plain')) { setFeedback({ text: '无法粘贴：剪贴板没有纯文本。', error: true }); return }
    bulkEdit('粘贴', event.clipboardData.getData('text/plain'))
  }
  function selectWithKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.target instanceof HTMLTextAreaElement || event.nativeEvent.isComposing || event.keyCode === 229 || event.altKey || !bounds) return
    if (event.ctrlKey || event.metaKey) {
      if (event.key.toLowerCase() === 'a') { event.preventDefault(); setRange({ layout, anchor: active, focus: active, all: true }); setFeedback(undefined) }
      return
    }
    if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); bulkEdit('清空'); return }
    const step = arrowSteps[event.key]
    if (step) {
      event.preventDefault()
      scroll.current?.focus({ preventScroll: true })
      const base = (event.shiftKey && currentRange?.focus) || active
      const point = { row: Math.max(0, Math.min(lastRow, base.row + step.row)), col: Math.max(0, Math.min(totalCols - 1, base.col + step.col)) }
      if (event.shiftKey) extend(point); else selectPoint(point)
      showPoint(point)
    } else if (event.target === scroll.current && (event.key === 'Enter' || event.key === 'F2')) {
      const origin = originalCell(layout, active.row, active.col)
      if (origin) { event.preventDefault(); begin(origin.row, origin.col, active.col) }
    } else if (event.key === 'Escape' && currentRange) {
      event.preventDefault(); event.stopPropagation(); setRange(undefined)
    }
  }
  function cellSelection(row: number, col: number) {
    if (row < 0 || row > lastRow) return {}
    const primary = row === active.row && col === active.col
    return { 'data-view-row': row, 'data-view-col': col,
      'data-selected': primary || undefined, 'data-range': bounds && includesCell(bounds, row, col) && !primary || undefined }
  }
  function navigate(event: KeyboardEvent<HTMLTextAreaElement>, row: number, slot: number) {
    if (composing.current || event.nativeEvent.isComposing || event.keyCode === 229) return
    if (event.key === 'Escape') { event.preventDefault(); finish(); scroll.current?.focus({ preventScroll: true }); return }
    if (event.key !== 'Tab' && (event.key !== 'Enter' || event.shiftKey)) return
    event.preventDefault()
    const step = event.key === 'Tab' && event.shiftKey ? -1 : 1
    let next = slot + step, i = isHead(row) ? -1 : row === draftRow ? order.length : order.indexOf(row)
    while (i >= (hasHeader ? -1 : 0) && i < visibleCount) {
      const target = i === -1 ? 0 : order[i] ?? draftRow
      for (; next >= 0 && next < cols.length; next += step) {
        if (target !== draftRow && !table.rows[target]?.cells[cols[next]]) continue
        if (i >= 0 && scroll.current) {
          const el = scroll.current, y = i * rowHeight
          if (y < el.scrollTop || y + 2 * rowHeight > el.scrollTop + el.clientHeight) el.scrollTop = y
        }
        begin(target, cols[next], next); return
      }
      i += step; next = step > 0 ? 0 : cols.length - 1
    }
    finish(); scroll.current?.focus({ preventScroll: true })
  }
  function renderSortHeader(col: number, name: ReactNode) {
    const { type, invalidCount } = columnTypes[col], typeName = typeNames[type]
    const description = `类型：${typeName}${invalidCount ? `。${invalidCount} 个值无法按${typeName}解析，排序时置后` : ''}`
    const typeMark = type !== 'text' && <span className="dt-column-type" title={description} aria-hidden="true">{type === 'number' ? '123' : typeName}</span>
    if (sqlMode) return <span className="dt-value dt-sort" title="SQL 模式：请使用 ORDER BY 排序" aria-description={description}><span className="dt-column-name">{name}</span>{typeMark}</span>
    return <button type="button" className="dt-value dt-sort" title={`按 ${header(col)} 排序`} aria-description={description} onClick={() => {
      setSort(sort?.col !== col ? { col, direction: 1 } : sort.direction === 1 ? { col, direction: -1 } : undefined)
    }}><span className="dt-column-name">{name}</span>{typeMark}{sort?.col === col && <span aria-hidden="true">{sort.direction === 1 ? '↑' : '↓'}</span>}</button>
  }
  function renderCell(row: number, col: number, slot: number) {
    const draft = row === draftRow, cell = table.rows[row]?.cells[col], label = `第 ${row + 1} 行 ${columnName(col)} 列`
    if (editing?.row === row && editing.slot === slot && (cell || draft)) return <textarea ref={input} rows={1} aria-label={`编辑${label}`} value={cell?.value ?? ''} readOnly={disabled}
      onCompositionStart={() => { composing.current = true; onComposition(true) }} onCompositionEnd={() => { composing.current = false; onComposition(false) }}
      onBlur={finish} onKeyDown={event => navigate(event, row, slot)} onChange={event => {
        if (!cell) {
          const value = event.target.value
          if (!value || disabled || view.state.readOnly || view.state.doc !== doc) return
          const fields = Array<string>(table.columns).fill('')
          fields[col] = editCell({ from: 0, to: 0, quoted: false, value: '' }, table.delimiter, value, '').insert
          const last = table.rows[row - 1], record = fields.join(table.delimiter)
          setEditing({ row, col, slot, order: [...order, row] })
          apply({ from: last.end, to: last.end, insert: last.to === last.end ? table.newline + record : record + table.newline })
          return
        }
        // 无末尾换行的最后一条单列记录，删光字面值会被解析成上一条记录的终止符。
        if (!event.target.value && !cell.quoted && row > 0 && table.rows[row].cells.length === 1 && table.rows[row].to === table.rows[row].end) {
          onBlocked?.('无末尾换行的单列记录不能直接清空；可删除整行，或在源码中用一对双引号表示空值。'); return
        }
        apply(editCell(cell, table.delimiter, event.target.value, doc.sliceString(cell.from, cell.to)))
      }} />
    const content = cell?.value ?? '', match = !sqlMode && query ? content.toLowerCase().indexOf(query.toLowerCase()) : -1
    const text = match < 0 ? content : <>{content.slice(0, match)}<mark>{content.slice(match, match + query.length)}</mark>{content.slice(match + query.length)}</>
    if (isHead(row)) return <>{renderSortHeader(col, projected?.labels?.[slot] ?? (text || header(col)))}{cell && <button className="dt-pencil" aria-label={`编辑${label}`} onClick={() => begin(row, col, slot)} disabled={disabled || !!run && !projected}><Pencil size={14} /></button>}</>
    if (draft) return <button className="dt-value" aria-label={`新增行 ${columnName(col)} 列`} title="输入以新增一行" onClick={() => begin(row, col, slot)} />
    if (!cell) return <span className="dt-missing" title="原文中没有此单元格">—</span>
    return <button className="dt-value" aria-label={`${label}：${content}`} title={content} aria-disabled={disabled || undefined} onClick={() => begin(row, col, slot)}>{text}</button>
  }
  type Kit = { Item: typeof Menu.Item; Separator: typeof Menu.Separator; Label: typeof Menu.Label }
  /** 右键菜单与“更多”下拉共用；row 为 -1 表示无表头时的列名行。 */
  function actions({ row, col }: Position, { Item, Separator, Label }: Kit) {
    const cell = table.rows[row]?.cells[col], record = table.rows[row], dataRow = !!record && !isHead(row)
    const structure = (edits: () => Edit | Edit[], resetView = false) => {
      try {
        const changes = edits()
        setRange(undefined); apply(changes); if (resetView) { setSort(undefined); setFilters({}) }
      } catch (error) { onBlocked?.(error instanceof Error ? error.message : '表格结构无法安全修改，原文已保留。') }
    }
    const copy = (text: string) => { navigator.clipboard.writeText(text).catch(() => onBlocked?.('无法写入剪贴板，请检查浏览器权限。')) }
    return <>
      <Label className="tree-menu-label">{row >= 0 ? `第 ${row + 1} 行 · ` : ''}{columnName(col)} 列{hasHeader ? ` · ${header(col)}` : ''}</Label>
      {cell && <Item disabled={disabled} onSelect={() => begin(row, col)}>编辑单元格</Item>}
      {cell && <Item onSelect={() => copy(cell.value)}>复制单元格</Item>}
      {record && <Item onSelect={() => copy(doc.sliceString(record.from, record.to))}>复制整行原文</Item>}
      {cell && cell.value && <Item disabled={sqlMode} onSelect={() => { setFilters({ ...filters, [col]: cell.value }); setFilterCol(col); openSearch(); resetTop() }}>筛选此值</Item>}
      <Separator />
      <Item disabled={sqlMode} onSelect={() => setSort({ col, direction: 1 })}>按此列升序</Item>
      <Item disabled={sqlMode} onSelect={() => setSort({ col, direction: -1 })}>按此列降序</Item>
      {!sqlMode && sort && <Item onSelect={() => setSort(undefined)}>恢复原顺序</Item>}
      {record && <><Separator />
        <Item disabled={structureDisabled || !dataRow} onSelect={() => structure(() => insertRowAbove(table, row))}>上方插入行</Item>
        <Item disabled={structureDisabled} onSelect={() => structure(() => insertRow(table, row))}>下方插入行</Item></>}
      <Separator />
      <Item disabled={structureDisabled} onSelect={() => structure(() => editColumn(table, col, true, true), true)}>左侧插入列</Item>
      <Item disabled={structureDisabled} onSelect={() => structure(() => editColumn(table, col, true), true)}>右侧插入列</Item>
      <Separator />
      {record && <Item className="destructive" disabled={structureDisabled || !dataRow || table.rows.length < 2} onSelect={() => { structure(() => deleteRow(table, row, !hasHeader)); select({ row: hasHeader ? 0 : order[0] ?? 0, col }) }}>删除此行</Item>}
      <Item className="destructive" disabled={structureDisabled || table.columns === 1} onSelect={() => structure(() => editColumn(table, col, false), true)}>删除此列</Item>
    </>
  }
  const toggleHeader = (next: boolean) => { finish(); setRange(undefined); setHasHeader(next); setSort(undefined); resetTop() }
  const resetTop = () => { if (scroll.current) scroll.current.scrollTop = 0 }
  const structureDisabled = disabled || imeActive || sqlMode
  const noActions = !!run && (!projected || !hasHeader && !order.length)
  const switchMode = (sql: boolean) => {
    finish(); setRange(undefined); setFeedback(undefined); setSqlMode(sql); if (!sql) setRun(undefined); resetTop()
  }
  const closeBar = (bar: QueryBar) => {
    const toggle = bar === 'sql' ? sqlToggle : searchToggle
    setQueryBar(undefined)
    toggle.current?.focus({ preventScroll: true })
  }
  const openSearch = () => {
    if (sqlMode) switchMode(false)
    if (queryBar === 'search') search.current?.focus({ preventScroll: true })
    else setQueryBar('search')
  }
  const openSql = () => { if (!sqlMode) switchMode(true); setQueryBar('sql') }
  const submit = (sql: string) => {
    if (!sql.trim()) { setRun(undefined); resetTop(); return }
    if (queryKey) {
      try { localStorage.setItem(queryKey, sql); setQueryStorageUnavailable(false) }
      catch { setQueryStorageUnavailable(true) }
    }
    finish(); setRange(undefined); setFeedback(undefined); setRun({ sql }); resetTop()
  }
  const exitSql = () => { switchMode(false); closeBar('sql') }
  const near = result?.nearMatch
  const nearReason = near?.difference === 'space' ? (near.example.trim() === near.example ? '空格不同' : '含空格')
    : near?.difference === 'case' ? '大小写不同' : '空格和大小写不同'
  const nearStatus = near && `0 行 · 有 ${near.count} 个近似值，如 ${quoteLiteral(singleLineSql(near.example))}（${nearReason}）`
  // 可见文字只保留短提示，完整说明放在 title／读屏标签中。
  const [status, statusShort] = outcome && 'message' in outcome
    ? [`${outcome.from === undefined ? '' : `第 ${[...(run?.sql.slice(0, outcome.from) ?? '')].length + 1} 个字符附近：`}${outcome.message}${outcome.detail ? `\n${outcome.detail}` : ''}`, outcome.message]
    : outcome && 'result' in outcome
      ? near && nearStatus
        ? [`${nearStatus}\n可用 ILIKE 忽略大小写，或试试 LIKE ${quoteLiteral(`%${singleLineSql(near.value).trim()}%`)} 查找包含文字的值。`, nearStatus]
        : [`匹配 ${outcome.result.rows.length} / ${dataRows} 行 · ${outcome.ms} ms${result?.truncated ? ' · 仅显示前 10 万行' : ''}`, `${outcome.result.rows.length}/${dataRows}${result?.truncated ? '+' : ''}`]
      : pending ? ['正在查询…', '…'] : ['按 Enter 执行，Esc 退出 SQL', '']
  const statusText = status + (queryStorageUnavailable ? ' · 无法使用本机查询历史' : '')
  const statusLine = <div className="dt-sql-status" role={outcome && 'message' in outcome ? 'alert' : 'status'} title={statusText} aria-label={statusShort === undefined ? undefined : statusText}>{statusShort ?? statusText}</div>
  return <section className="dt-editor" aria-label="表格编辑器" onKeyDownCapture={event => {
    if (event.key.toLowerCase() !== 'f' || !(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || disabled
      || composing.current || event.nativeEvent.isComposing || event.keyCode === 229 || sqlEditor.current?.compositionStarted) return
    event.preventDefault(); event.stopPropagation(); openSearch()
  }} onKeyDown={event => {
    if (event.key === 'Escape' && (queryBar || sqlMode) && !editing && !event.defaultPrevented && !event.nativeEvent.isComposing && event.keyCode !== 229) {
      event.preventDefault(); event.stopPropagation(); if (sqlMode) exitSql(); else closeBar('search'); return
    }
    if (event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement || !(event.metaKey || event.ctrlKey) || event.altKey || composing.current || disabled) return
    const key = event.key.toLowerCase()
    if ((key === 'z' || key === 'y') && historyAvailable && !view.state.readOnly) { event.preventDefault(); finish(); setRange(undefined); setFeedback(undefined); scroll.current?.focus({ preventScroll: true }); (key === 'y' || event.shiftKey ? redo : undo)(view) }
  }}>
    <div className="dt-tools" aria-label="表格工具">
      <span className="dt-position">{derived ? '只读查询结果' : `${cellReference ? `${cellReference} · ` : ''}共 ${rowCount} 行`}</span>
      <div className="dt-actions">
        <Button size="icon" aria-label="首行为表头" title={hasHeader ? '首行作为表头（点击改为 A、B、C 列名）' : '列名为 A、B、C（点击将首行作为表头）'} aria-pressed={hasHeader} onClick={() => toggleHeader(!hasHeader)}><PanelTop size={15} /></Button>
        <Button size="icon" aria-label="冻结首列" title={freeze.frozen ? '取消冻结首列' : '冻结首列'} aria-pressed={freeze.frozen} onClick={toggleFreeze}><PanelLeft size={15} /></Button>
        <Button ref={searchToggle} size="icon" className="dt-query-toggle" aria-label="搜索与筛选" title="搜索与筛选（Ctrl+F）" aria-pressed={queryBar === 'search'} data-active={filtering || undefined} onClick={() => queryBar === 'search' ? closeBar('search') : openSearch()}><Search size={15} /></Button>
        <Button ref={sqlToggle} size="icon" className="dt-query-toggle" aria-label="SQL" title={queryBar === 'sql' ? '收起 SQL（保留查询结果，Esc 退出）' : '展开 SQL 查询（Esc 退出）'} aria-pressed={queryBar === 'sql'} data-active={!!run || undefined} onClick={() => queryBar === 'sql' ? closeBar('sql') : openSql()}><Database size={15} /></Button>
        {!noActions && <Menu.Root><Menu.Trigger asChild><Button size="icon" aria-label="行列操作" title="当前单元格的行列操作（也可在表格中右键）"><MoreHorizontal size={15} /></Button></Menu.Trigger>
          <Menu.Portal><Menu.Content className="context-menu" align="end" sideOffset={4} onCloseAutoFocus={e => e.preventDefault()}>{actions({ row: activeRow, col: activeCol }, Menu)}</Menu.Content></Menu.Portal></Menu.Root>}
      </div>
      {queryBar === 'search' && <div className="dt-query-bar dt-search-bar" role="search" aria-label="搜索与筛选">
        <input className="dt-search-field" ref={search} autoFocus type="search" aria-label="搜索表格" placeholder="搜索表格" value={query} onChange={e => { setQuery(e.target.value); resetTop() }} />
        <fieldset className="dt-column-filter" aria-label="列筛选"><select aria-label="筛选列" value={filter} onChange={e => setFilterCol(Number(e.target.value))}>{allCols.map(c => <option key={c} value={c}>{header(c)}{filters[c] ? '（已筛选）' : ''}</option>)}</select>
          <input aria-label="列筛选：包含" placeholder="列中包含…" value={filters[filter] ?? ''} onChange={e => { setFilters({ ...filters, [filter]: e.target.value }); resetTop() }} /></fieldset>
        <div className="dt-search-options"><label><input type="checkbox" checked={hide} onChange={e => { setHide(e.target.checked); resetTop() }} />仅显示命中行</label><span>{order.length} 行</span>
          {filtering && <Button onClick={() => { setQuery(''); setFilters({}); setHide(false); resetTop() }}>清除</Button>}
        </div>
      </div>}
      {queryBar === 'sql' && <form className="dt-query-bar dt-sql-form" aria-label="SQL 查询" onSubmit={e => { e.preventDefault(); if (!sqlEditor.current?.compositionStarted) submit(draftSql.current) }}>
        <div className="dt-sql-input-row">
          <SqlEditor editorRef={sqlEditor} draft={draftSql} data={sqlData} onRun={submit} onExit={exitSql} />
          {statusLine}
          <Button type="submit" size="icon" className="dt-sql-run" aria-label="执行" title="执行查询（Enter）"><Play size={14} fill="currentColor" /></Button>
          <Button type="button" size="icon" aria-label="退出 SQL" title="退出 SQL 并恢复普通视图（Esc）" onClick={exitSql}><X size={14} /></Button>
        </div>
      </form>}
    </div>
    <ContextMenu.Root modal={false}><ContextMenu.Trigger asChild disabled={noActions} onContextMenu={event => {
      if (noActions) return
      const el = (event.target as Element).closest<HTMLElement>('[data-row]')
      const row = Number(el?.dataset.row ?? NaN), col = el?.dataset.col === undefined ? activeCol : Number(el.dataset.col)
      if (!el || Number.isNaN(row)) { event.preventDefault(); return }
      finish(); setRange(undefined); setTarget({ row, col }); if (row >= 0) select({ row, col })
    }}>
    <div className="dt-scroll" data-freeze={freeze.frozen || undefined} data-multi={!!summary || undefined} aria-label="表格滚动区域" tabIndex={0} ref={scroll} onScroll={e => setTop(e.currentTarget.scrollTop)}
      onKeyDown={selectWithKey} onCopy={copyRange} onPaste={pasteRange}
      onMouseDown={event => {
        if (event.shiftKey && event.button === 0 && !(event.target instanceof HTMLTextAreaElement) && clickedCell(event.target)) event.preventDefault()
      }} onClickCapture={event => {
        if (event.target instanceof HTMLTextAreaElement) return
        const point = clickedCell(event.target)
        if (!point) return
        if (event.shiftKey) {
          event.preventDefault(); event.stopPropagation()
          if (composing.current || imeActive) return
          finish(); extend(point)
        } else selectPoint(point)
        if (event.shiftKey || !(event.target as Element).closest('button')) scroll.current?.focus({ preventScroll: true })
      }}>
      <div role="table" aria-label={derived ? '只读查询结果' : '分隔文本'} aria-busy={pending || undefined} aria-rowcount={visibleCount + 1} aria-colcount={totalCols} style={{ height: (visibleCount + 1) * rowHeight, minWidth: totalCols * 160 + 44 }}>
        <div role="row" className="dt-head"><div className="dt-rownum" aria-hidden="true">{!derived && hasHeader ? 1 : ''}</div>{derived
          ? derived.columns.map((name, slot) => <div role="columnheader" key={slot}><span className="dt-value" title={name}>{name}</span></div>)
          : cols.map((c, slot) => <div role="columnheader" className={columnTypes[c].type === 'number' ? 'dt-number' : undefined} {...(hasHeader ? cellSelection(0, slot) : {})} data-row={hasHeader ? 0 : -1} data-col={c} aria-sort={sqlMode ? undefined : sort?.col === c ? sort.direction === 1 ? 'ascending' : 'descending' : 'none'} key={`${c}:${slot}`}>{hasHeader ? renderCell(0, c, slot) : renderSortHeader(c, projected?.labels?.[slot] ?? columnName(c))}</div>)}</div>
        {indexes.map(i => {
          if (derived) return <div className="dt-row" role="row" aria-rowindex={i + 2} key={`result:${i}`} style={{ top: (i + 1) * rowHeight }}><div role="rowheader" className="dt-rownum" title="结果行号">{i + 1}</div>{derived.rows[i].map((value, slot) => <div role="cell" key={slot} {...cellSelection(i, slot)}><span className="dt-value" title={value}>{value}</span></div>)}</div>
          const row = order[i] ?? draftRow, draft = row === draftRow
          return <div className="dt-row" role="row" aria-rowindex={i + 2} key={row} style={{ top: (i + 1) * rowHeight }}><div role="rowheader" className="dt-rownum" data-row={draft ? undefined : row} title={draft ? '输入以新增一行' : '原文行号'}>{draft ? '+' : row + 1}</div>{cols.map((c, slot) => <div role="cell" key={`${c}:${slot}`} className={columnTypes[c].type === 'number' ? 'dt-number' : undefined} data-row={draft ? undefined : row} data-col={c} {...(draft ? { 'data-selected': selected.row === row && selected.slot === slot || undefined } : cellSelection(i + Number(hasHeader), slot))}>{renderCell(row, c, slot)}</div>)}</div>
        })}
      </div>
      {!pending && !(derived?.rows.length ?? order.length) && !(outcome && 'message' in outcome) && <p className="dt-empty">没有可显示的数据行。</p>}
    </div></ContextMenu.Trigger>
    {!noActions && <ContextMenu.Portal><ContextMenu.Content className="context-menu" onCloseAutoFocus={e => e.preventDefault()}>{target && actions(target, ContextMenu)}</ContextMenu.Content></ContextMenu.Portal>}</ContextMenu.Root>
    <div className="dt-query-footer">
      <TableFormatInfo format={format} controls={{ ...controls, onChange(next) {
        finish(); setRange(undefined); setTarget(undefined); select({ row: 0, col: 0 })
        setSort(undefined); setFilters({}); setFilterCol(0); setFeedback(undefined); resetTop()
        controls.onChange(next)
      } }} />
      {(sqlMode && !queryBar || feedback || summary || freeze.unavailable) && <div className="dt-footer-status">
        {sqlMode && !queryBar && statusLine}
        {summary && <span role="status" className="dt-sql-status">{summary}</span>}
        {feedback && <span role={feedback.error ? 'alert' : 'status'} className="dt-sql-status">{feedback.text}</span>}
        {freeze.unavailable && <span role="status" className="dt-sql-status">无法记住本机冻结首列偏好</span>}
      </div>}
    </div>
  </section>
}
