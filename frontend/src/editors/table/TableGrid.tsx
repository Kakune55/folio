import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { KeyboardEvent, ReactNode } from 'react'
import type { EditorView } from '@codemirror/view'
import type { Text } from '@codemirror/state'
import { redo, undo } from '@codemirror/commands'
import * as ContextMenu from '@radix-ui/react-context-menu'
import * as Menu from '@radix-ui/react-dropdown-menu'
import { MoreHorizontal, PanelTop, Pencil, Search, X } from 'lucide-react'
import { Button } from '../../components/ui/button'
import { checkTableSize, columnName, deleteRow, editCell, editColumn, insertRow, insertRowAbove, parseDelimited } from './delimited'
import type { Delimiter, Edit, ParsedTable } from './delimited'
import { inferColumnTypes } from './column-types'
import { visibleRows, type Sort } from './row-order'
import { executeQuery } from './query/worker-client'
import type { QueryOutcome } from './query/query.worker'
import './table.css'

type Props = {
  view: EditorView; raw: () => string; delimiter: Delimiter; disabled: boolean; imeActive: boolean; queryKey?: string
  onComposition: (active: boolean, interrupted?: boolean) => void
  onSource: () => void; onBlocked?: (message: string) => void
}
const rowHeight = 40
const typeNames = { number: '数字', date: '日期', text: '文本' }
type Position = { row: number; col: number }
const noRows: number[] = []
function loadSql(key?: string) {
  try { return { sql: key ? localStorage.getItem(key) ?? '' : '', unavailable: false } }
  catch { return { sql: '', unavailable: true } }
}

export function TableGrid(props: Props) {
  const { view, delimiter, raw } = props
  const subscribe = useCallback((notify: () => void) => {
    view.dom.addEventListener('folio-table-document', notify)
    return () => view.dom.removeEventListener('folio-table-document', notify)
  }, [view])
  const doc = useSyncExternalStore(subscribe, () => view.state.doc)
  const parsed = useMemo(() => {
    try { checkTableSize(raw()); return { table: parseDelimited(doc.toString(), delimiter, false) } }
    catch (error) { return { error: error instanceof Error ? error.message : '无法解析分隔文本。' } }
  }, [doc, delimiter, raw])
  if (!parsed.table) return <div className="editor-error" role="alert"><p>无法显示表格：{parsed.error} 原文已保留。</p><Button variant="outline" onClick={props.onSource}>切换到源码</Button></div>
  return <Grid key={props.queryKey} {...props} table={parsed.table} doc={doc} />
}

function Grid({ table, doc, view, disabled, imeActive, queryKey, onComposition, onBlocked }: Props & { table: ParsedTable; doc: Text }) {
  const [query, setQuery] = useState(''), [hide, setHide] = useState(false)
  const [filters, setFilters] = useState<Record<number, string>>({}), [filterCol, setFilterCol] = useState(0)
  const [sort, setSort] = useState<Sort>(), [hasHeader, setHasHeader] = useState(true), [searchOpen, setSearchOpen] = useState(false)
  const [sqlMode, setSqlMode] = useState(false), [draftSql, setDraftSql] = useState(() => loadSql(queryKey))
  const [run, setRun] = useState<{ sql: string }>()
  const [execution, setExecution] = useState<{ run: { sql: string }; doc: Text; header: boolean; outcome: QueryOutcome }>()
  const [selected, select] = useState<Position>({ row: 0, col: 0 }), [target, setTarget] = useState<Position>()
  const columnTypes = useMemo(() => inferColumnTypes(table, hasHeader), [table, hasHeader])
  // 输入期间保持显示顺序，避免修改筛选／排序列时焦点跟着行移动。
  const [editing, setEditing] = useState<Position & { slot: number; order: number[] }>()
  const isEditing = !!editing
  const currentExecution = execution && execution.run === run && execution.header === hasHeader ? execution : undefined
  const currentOutcome = currentExecution?.doc === doc ? currentExecution.outcome : undefined
  useEffect(() => {
    if (!run || isEditing || currentOutcome) return
    return executeQuery({ source: doc.toString(), delimiter: table.delimiter, header: hasHeader, columnTypes, sql: run.sql }, outcome => setExecution({ run, doc, header: hasHeader, outcome }))
  }, [run, isEditing, currentOutcome, doc, table.delimiter, hasHeader, columnTypes])
  const outcome = isEditing ? currentExecution?.outcome : currentOutcome
  const result = outcome && 'result' in outcome ? outcome.result : undefined
  const projected = result?.kind === 'rows' ? result : undefined
  const derived = result?.kind === 'derived' ? result : undefined
  const pending = !!run && !outcome
  const order = useMemo(() => editing?.order ?? (run ? projected?.rows ?? noRows : visibleRows(table, sqlMode ? '' : query, !sqlMode && hide, sqlMode ? {} : filters, sqlMode ? undefined : sort, hasHeader, columnTypes)), [editing, run, projected, table, sqlMode, query, hide, filters, sort, hasHeader, columnTypes])
  const scroll = useRef<HTMLDivElement>(null), input = useRef<HTMLTextAreaElement>(null), search = useRef<HTMLInputElement>(null)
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
  const allCols = Array.from({ length: table.columns }, (_, i) => i), cols = projected?.columns ?? allCols
  const header = (col: number) => hasHeader ? table.rows[0].cells[col]?.value || `第 ${col + 1} 列` : `${columnName(col)} 列`
  const isHead = (row: number) => hasHeader && row === 0
  const dataRows = table.rows.length - (hasHeader ? 1 : 0)
  const filtering = !sqlMode && (!!query || Object.values(filters).some(Boolean))
  const closeSearch = () => { setSearchOpen(false); scroll.current?.focus({ preventScroll: true }) }
  const activeRow = useMemo(() => hasHeader && selected.row === 0 || order.includes(selected.row) ? selected.row : hasHeader ? 0 : order[0] ?? 0, [selected.row, order, hasHeader])
  const activeCol = cols.includes(selected.col) ? selected.col : cols[0]
  const filter = Math.min(filterCol, table.columns - 1)

  function apply(changes: Edit | Edit[]) {
    if (disabled || view.state.readOnly || view.state.doc !== doc) { onBlocked?.('表格版本或编辑权限已变化，请核对当前内容后重试。'); return }
    view.dispatch({ changes, userEvent: 'input.table' })
  }
  function begin(row: number, col: number, slot = cols.indexOf(col)) {
    if (disabled || view.state.readOnly || slot < 0 || run && (!projected || !isHead(row) && !order.includes(row))) return
    if (!(row === draftRow && canAppend || table.rows[row]?.cells[col])) return
    select({ row, col }); setEditing({ row, col, slot, order })
  }
  function finish() {
    if (composing.current) { composing.current = false; onComposition(false, true) }
    setEditing(undefined)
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
    if (sqlMode) return <span className="dt-value" title="SQL 模式：请使用 ORDER BY 排序">{name}</span>
    return <button type="button" className="dt-value dt-sort" title={`按 ${header(col)} 排序`} aria-description={description} onClick={() => {
      if (hasHeader) select({ row: 0, col })
      setSort(sort?.col !== col ? { col, direction: 1 } : sort.direction === 1 ? { col, direction: -1 } : undefined)
    }}><span className="dt-column-name">{name}</span>{type !== 'text' && <span className="dt-column-type" title={description} aria-hidden="true">{type === 'number' ? '123' : typeName}</span>}{sort?.col === col && <span aria-hidden="true">{sort.direction === 1 ? '↑' : '↓'}</span>}</button>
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
    return <button className="dt-value" aria-label={`${label}：${content}`} title={content} disabled={disabled} onClick={() => begin(row, col, slot)}>{text}</button>
  }
  type Kit = { Item: typeof Menu.Item; Separator: typeof Menu.Separator; Label: typeof Menu.Label }
  /** 右键菜单与“更多”下拉共用；row 为 -1 表示无表头时的列名行。 */
  function actions({ row, col }: Position, { Item, Separator, Label }: Kit) {
    const cell = table.rows[row]?.cells[col], record = table.rows[row], dataRow = !!record && !isHead(row)
    const structure = (edits: Edit | Edit[], resetView = false) => { apply(edits); if (resetView) { setSort(undefined); setFilters({}) } }
    const copy = (text: string) => { navigator.clipboard.writeText(text).catch(() => onBlocked?.('无法写入剪贴板，请检查浏览器权限。')) }
    return <>
      <Label className="tree-menu-label">{row >= 0 ? `第 ${row + 1} 行 · ` : ''}{columnName(col)} 列{hasHeader ? ` · ${header(col)}` : ''}</Label>
      {cell && <Item disabled={disabled} onSelect={() => begin(row, col)}>编辑单元格</Item>}
      {cell && <Item onSelect={() => copy(cell.value)}>复制单元格</Item>}
      {record && <Item onSelect={() => copy(doc.sliceString(record.from, record.to))}>复制整行原文</Item>}
      {cell && cell.value && <Item disabled={sqlMode} onSelect={() => { setFilters({ ...filters, [col]: cell.value }); setFilterCol(col); setSearchOpen(true); resetTop() }}>筛选此值</Item>}
      <Separator />
      <Item disabled={sqlMode} onSelect={() => setSort({ col, direction: 1 })}>按此列升序</Item>
      <Item disabled={sqlMode} onSelect={() => setSort({ col, direction: -1 })}>按此列降序</Item>
      {!sqlMode && sort && <Item onSelect={() => setSort(undefined)}>恢复原顺序</Item>}
      {record && <><Separator />
        <Item disabled={structureDisabled || !dataRow} onSelect={() => structure(insertRowAbove(table, row))}>上方插入行</Item>
        <Item disabled={structureDisabled} onSelect={() => structure(insertRow(table, row))}>下方插入行</Item></>}
      <Separator />
      <Item disabled={structureDisabled} onSelect={() => structure(editColumn(table, col, true, true), true)}>左侧插入列</Item>
      <Item disabled={structureDisabled} onSelect={() => structure(editColumn(table, col, true), true)}>右侧插入列</Item>
      <Separator />
      {record && <Item className="destructive" disabled={structureDisabled || !dataRow || table.rows.length < 2} onSelect={() => { structure(deleteRow(table, row, !hasHeader)); select({ row: hasHeader ? 0 : order[0] ?? 0, col }) }}>删除此行</Item>}
      <Item className="destructive" disabled={structureDisabled || table.columns === 1} onSelect={() => structure(editColumn(table, col, false), true)}>删除此列</Item>
    </>
  }
  const toggleHeader = (next: boolean) => { finish(); setHasHeader(next); setSort(undefined); resetTop() }
  const resetTop = () => { if (scroll.current) scroll.current.scrollTop = 0 }
  const structureDisabled = disabled || imeActive || sqlMode
  const noActions = !!run && (!projected || !hasHeader && !order.length)
  const switchMode = (sql: boolean) => {
    finish(); setSqlMode(sql); if (!sql) setRun(undefined); resetTop()
  }
  const submit = () => {
    const { sql } = draftSql
    if (!sql.trim()) { setRun(undefined); resetTop(); return }
    if (queryKey) {
      try { localStorage.setItem(queryKey, sql); setDraftSql({ ...draftSql, unavailable: false }) }
      catch { setDraftSql({ ...draftSql, unavailable: true }) }
    }
    finish(); setRun({ sql }); resetTop()
  }
  const exitSql = () => { switchMode(false); closeSearch() }
  const status = outcome && 'message' in outcome
    ? `第 ${[...(run?.sql.slice(0, outcome.offset) ?? '')].length + 1} 个字符附近：${outcome.message}`
    : outcome && 'result' in outcome
      ? `匹配 ${outcome.result.rows.length} / ${dataRows} 行 · ${outcome.ms} ms${result?.truncated ? ' · 仅显示前 10 万行' : ''}`
      : pending ? '正在查询…' : '按 Enter 执行，Esc 退出 SQL'
  const statusText = status + (draftSql.unavailable ? ' · 无法使用本机查询历史' : '')
  const statusLine = <div className="dt-sql-status" role={outcome && 'message' in outcome ? 'alert' : 'status'} title={statusText}>{statusText}</div>
  const totalCols = derived?.columns.length ?? cols.length
  return <section className="dt-editor" aria-label="表格编辑器" onKeyDown={event => {
    if (event.key === 'Escape' && sqlMode && !editing && !event.nativeEvent.isComposing && event.keyCode !== 229) { event.preventDefault(); exitSql(); return }
    if (event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement || !(event.metaKey || event.ctrlKey) || event.altKey || composing.current || disabled) return
    const key = event.key.toLowerCase()
    if (key === 'f') { event.preventDefault(); if (searchOpen) search.current?.focus(); else setSearchOpen(true); return }
    if ((key === 'z' || key === 'y') && !noActions) { event.preventDefault(); finish(); scroll.current?.focus({ preventScroll: true }); (key === 'y' || event.shiftKey ? redo : undo)(view) }
  }}>
    <div className="dt-tools dt-actions" aria-label="表格工具"><span>{derived ? '只读查询结果' : <>第 {activeRow + 1} 行 · {columnName(activeCol)} 列 · {filtering ? `${order.length} / ${dataRows}` : run ? order.length : dataRows} 行</>}</span>
      <Button size="icon" aria-label="首行为表头" title={hasHeader ? '首行作为表头（点击改为 A、B、C 列名）' : '列名为 A、B、C（点击将首行作为表头）'} aria-pressed={hasHeader} onClick={() => toggleHeader(!hasHeader)}><PanelTop size={15} /></Button>
      <Button size="icon" className="dt-search-toggle" aria-label="搜索与筛选" title="搜索、筛选与 SQL（Ctrl+F）" aria-expanded={searchOpen} data-active={filtering || sqlMode || undefined} onClick={() => searchOpen ? closeSearch() : setSearchOpen(true)}><Search size={15} /></Button>
      {!noActions && <Menu.Root><Menu.Trigger asChild><Button size="icon" aria-label="行列操作" title="当前单元格的行列操作（也可在表格中右键）"><MoreHorizontal size={15} /></Button></Menu.Trigger>
        <Menu.Portal><Menu.Content className="context-menu" align="end" sideOffset={4} onCloseAutoFocus={e => e.preventDefault()}>{actions({ row: activeRow, col: activeCol }, Menu)}</Menu.Content></Menu.Portal></Menu.Root>}
    </div>
    {searchOpen && <div className="dt-search" role="search" aria-label="搜索、筛选与 SQL" onKeyDown={e => {
      if (e.key === 'Escape' && !e.nativeEvent.isComposing && e.keyCode !== 229) { e.preventDefault(); e.stopPropagation(); if (sqlMode) exitSql(); else closeSearch() }
    }}>
      <div className="dt-search-row dt-search-modes"><div role="group" aria-label="查询模式">
        <Button type="button" aria-pressed={!sqlMode} onClick={() => switchMode(false)}>搜索</Button>
        <Button type="button" aria-pressed={sqlMode} onClick={() => switchMode(true)}>SQL</Button>
      </div><Button size="icon" aria-label="关闭搜索" onClick={closeSearch}><X size={14} /></Button></div>
      {sqlMode ? <form className="dt-search-row dt-sql-form" onSubmit={e => { e.preventDefault(); submit() }}>
        <input ref={search} autoFocus className="dt-sql-input" aria-label="SQL 查询" aria-invalid={outcome && 'message' in outcome || undefined} autoCapitalize="off" autoComplete="off" spellCheck={false} placeholder="SELECT * WHERE #1 > 10" value={draftSql.sql} onChange={e => setDraftSql({ ...draftSql, sql: e.target.value })} onKeyDown={e => { if (e.key === 'Enter' && (e.nativeEvent.isComposing || e.keyCode === 229)) e.preventDefault() }} />
        <Button type="submit">执行</Button>
      </form> : <input ref={search} autoFocus type="search" aria-label="搜索表格" placeholder="搜索表格" value={query} onChange={e => { setQuery(e.target.value); resetTop() }} />}
      {sqlMode && statusLine}
      <fieldset className="dt-search-row dt-column-filter" aria-label="列筛选" disabled={sqlMode}><select aria-label="筛选列" value={filter} onChange={e => setFilterCol(Number(e.target.value))}>{allCols.map(c => <option key={c} value={c}>{header(c)}{filters[c] ? '（已筛选）' : ''}</option>)}</select>
        <input aria-label="列筛选：包含" placeholder="列中包含…" value={filters[filter] ?? ''} onChange={e => { setFilters({ ...filters, [filter]: e.target.value }); resetTop() }} /></fieldset>
      {sqlMode ? <div className="dt-sql-hint">已暂停列筛选 · 用 ORDER BY 排序</div> : <div className="dt-search-row"><label><input type="checkbox" checked={hide} onChange={e => { setHide(e.target.checked); resetTop() }} />仅显示命中行</label><span>{order.length} 行</span>
        {filtering && <Button variant="ghost" onClick={() => { setQuery(''); setFilters({}); setHide(false); resetTop() }}>清除</Button>}
      </div>}
    </div>}
    <ContextMenu.Root modal={false}><ContextMenu.Trigger asChild disabled={noActions} onContextMenu={event => {
      if (noActions) return
      const el = (event.target as Element).closest<HTMLElement>('[data-row]')
      const row = Number(el?.dataset.row ?? NaN), col = el?.dataset.col === undefined ? activeCol : Number(el.dataset.col)
      if (!el || Number.isNaN(row)) { event.preventDefault(); return }
      finish(); setTarget({ row, col }); if (row >= 0) select({ row, col })
    }}>
    <div className="dt-scroll" aria-label="表格滚动区域" tabIndex={0} ref={scroll} onScroll={e => setTop(e.currentTarget.scrollTop)}>
      <div role="table" aria-label={derived ? '只读查询结果' : '分隔文本'} aria-busy={pending || undefined} aria-rowcount={visibleCount + 1} aria-colcount={totalCols} style={{ height: (visibleCount + 1) * rowHeight, minWidth: totalCols * 160 + 44 }}>
        <div role="row" className="dt-head"><div className="dt-rownum" aria-hidden="true">{!derived && hasHeader ? 1 : ''}</div>{derived
          ? derived.columns.map((name, slot) => <div role="columnheader" key={slot}><span className="dt-value" title={name}>{name}</span></div>)
          : cols.map((c, slot) => <div role="columnheader" data-row={hasHeader ? 0 : -1} data-col={c} aria-sort={sqlMode ? undefined : sort?.col === c ? sort.direction === 1 ? 'ascending' : 'descending' : 'none'} key={`${c}:${slot}`}>{hasHeader ? renderCell(0, c, slot) : renderSortHeader(c, projected?.labels?.[slot] ?? columnName(c))}</div>)}</div>
        {indexes.map(i => {
          if (derived) return <div className="dt-row" role="row" aria-rowindex={i + 2} key={`result:${i}`} style={{ top: (i + 1) * rowHeight }}><div role="rowheader" className="dt-rownum" title="结果行号">{i + 1}</div>{derived.rows[i].map((value, slot) => <div role="cell" key={slot}><span className="dt-value" title={value}>{value}</span></div>)}</div>
          const row = order[i] ?? draftRow, draft = row === draftRow
          return <div className="dt-row" role="row" aria-rowindex={i + 2} key={row} style={{ top: (i + 1) * rowHeight }}><div role="rowheader" className="dt-rownum" data-row={draft ? undefined : row} title={draft ? '输入以新增一行' : '原文行号'}>{draft ? '+' : row + 1}</div>{cols.map((c, slot) => <div role="cell" key={`${c}:${slot}`} className={columnTypes[c].type === 'number' ? 'dt-number' : undefined} data-row={draft ? undefined : row} data-col={c} data-selected={selected.row === row && activeCol === c || undefined}>{renderCell(row, c, slot)}</div>)}</div>
        })}
      </div>
      {!pending && !(derived?.rows.length ?? order.length) && !(outcome && 'message' in outcome) && <p className="dt-empty">没有可显示的数据行。</p>}
    </div></ContextMenu.Trigger>
    {!noActions && <ContextMenu.Portal><ContextMenu.Content className="context-menu" onCloseAutoFocus={e => e.preventDefault()}>{target && actions(target, ContextMenu)}</ContextMenu.Content></ContextMenu.Portal>}</ContextMenu.Root>
    {sqlMode && !searchOpen && <div className="dt-query-footer">{statusLine}</div>}
  </section>
}
