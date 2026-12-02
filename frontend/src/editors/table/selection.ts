import { parseCellAs, type ColumnType } from './column-types'
import { checkTableSize, editCell, readField, type Edit, type ParsedTable } from './delimited'

export type Position = { row: number; col: number }
export type Rectangle = { top: number; bottom: number; left: number; right: number }
type Order = { rows: readonly number[]; columns: readonly number[] }

export function rectangle(a: Position, b: Position): Rectangle {
  return { top: Math.min(a.row, b.row), bottom: Math.max(a.row, b.row), left: Math.min(a.col, b.col), right: Math.max(a.col, b.col) }
}

export function includesCell({ top, bottom, left, right }: Rectangle, row: number, col: number) {
  return row >= top && row <= bottom && col >= left && col <= right
}

export function originalCell({ rows, columns }: Order, row: number, col: number): Position | undefined {
  return rows[row] === undefined || columns[col] === undefined ? undefined : { row: rows[row], col: columns[col] }
}

export function* rangeRows({ top, bottom, left, right }: Rectangle, value: (row: number, col: number) => string) {
  for (let row = top; row <= bottom; row++) yield Array.from({ length: right - left + 1 }, (_, col) => value(row, left + col))
}

export function serializeTsv(rows: Iterable<readonly string[]>) {
  const lines: string[] = []
  for (const row of rows) lines.push(row.length === 1 && row[0] === '' ? '""' : row.map(value => /["\t\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value).join('\t'))
  return lines.join('\n')
}

/** 逐格读取，剪贴板的尺寸不用等于目标表格；末尾记录分隔符不另算一行。 */
export function* parseTsv(text: string): Generator<Position & { value: string }> {
  try { checkTableSize(text) }
  catch { throw new Error('剪贴板文本超过 4 MiB 上限。') }
  let pos = 0, row = 0, col = 0
  do {
    let field
    try { field = readField(text, '\t', pos, row, col) }
    catch (error) {
      if (pos > 0 || /[\t\r\n]/.test(text)) throw error
      // 单个普通文本值也可能包含字面引号。
      yield { row: 0, col: 0, value: text }; return
    }
    yield { row, col, value: field.value }
    pos = field.to
    if (text[pos] === '\t') { pos++; col++; continue }
    if (pos === text.length) return
    pos += text.startsWith('\r\n', pos) ? 2 : 1
    if (pos === text.length) return
    row++; col = 0
  } while (pos <= text.length)
}

type Source = { table: ParsedTable; slice: (from: number, to: number) => string; order: Order }

function replaceCell({ table, slice }: Source, { row, col }: Position, value: string): Edit | undefined {
  const record = table.rows[row], cell = record?.cells[col]
  if (!cell) return
  // 末尾单列记录清空时仍需保留记录，不把上一行的分隔符误当成文件末尾换行。
  if (!value && row > 0 && record.cells.length === 1 && record.to === record.end && !cell.quoted) return { from: cell.from, to: cell.to, insert: '""' }
  const change = editCell(cell, table.delimiter, value.replace(/\r\n|\r/g, '\n'), slice(cell.from, cell.to))
  if (change.from !== change.to || change.insert) return change
}

export function planPaste(source: Source, active: Position, text: string) {
  const changes: Edit[] = []
  let pasted = 0, ignored = 0
  const { columns } = source.order, duplicates = new Set(columns).size !== columns.length
  const seen = new Map<number, string>()
  let lastRow = -1
  for (const { row, col, value } of parseTsv(text)) {
    const target = originalCell(source.order, active.row + row, active.col + col)
    if (!target || !source.table.rows[target.row]?.cells[target.col]) { ignored++; continue }
    pasted++
    if (duplicates) {
      if (row !== lastRow) { seen.clear(); lastRow = row }
      if (seen.has(target.col)) {
        if (seen.get(target.col) !== value) throw new Error('SQL 投影的重复列指向同一原始单元格，不能粘贴不同的值。')
        continue
      }
      seen.set(target.col, value)
    }
    const change = replaceCell(source, target, value)
    if (change) changes.push(change)
  }
  return { changes, pasted, ignored }
}

export function planClear(source: Source, { top, bottom, left, right }: Rectangle) {
  const changes: Edit[] = []
  const columns = [...new Set(source.order.columns.slice(left, right + 1))]
  for (let i = top; i <= bottom; i++) {
    const row = source.order.rows[i]
    for (const col of columns) {
      const change = replaceCell(source, { row, col }, '')
      if (change) changes.push(change)
    }
  }
  return changes
}

const formatNumber = new Intl.NumberFormat('zh-CN', { maximumSignificantDigits: 12 })
export function selectionSummary({ top, bottom, left, right }: Rectangle, value: (row: number, col: number) => string | undefined, type: (col: number) => ColumnType) {
  const count = (bottom - top + 1) * (right - left + 1)
  const countText = `计数 ${formatNumber.format(count)}`
  let numbers = 0, sum = 0, scale = 0
  for (let col = left; col <= right; col++) {
    if (type(col) !== 'number') continue
    for (let row = top; row <= bottom; row++) {
      const number = parseCellAs(value(row, col), 'number')
      if (typeof number !== 'number') continue
      numbers++
      // 缩放求和，使平均值在总和超过浮点范围时仍可计算。
      const magnitude = Math.abs(number)
      if (magnitude > scale) { sum *= scale / magnitude; scale = magnitude }
      if (scale) sum += number / scale
    }
  }
  return numbers ? `${countText} · 求和 ${formatNumber.format(sum * scale || 0)} · 平均 ${formatNumber.format(sum / numbers * scale || 0)}` : countText
}
