import type { ParsedTable } from './delimited'
import { compareParsedCells, inferColumnTypes, parseCellAs, type ColumnTypeInfo } from './column-types'

export type Sort = { col: number; direction: 1 | -1 }
export function visibleRows(table: ParsedTable, query: string, hide: boolean, filters: Record<number, string>, sort?: Sort, header = true, columnTypes?: readonly ColumnTypeInfo[]) {
  const first = header ? 1 : 0
  const needle = query.toLowerCase()
  const terms = Object.entries(filters).filter(([, text]) => text).map(([col, text]) => [Number(col), text.toLowerCase()] as const)
  const result: number[] = []
  for (let i = first; i < table.rows.length; i++) {
    const cells = table.rows[i].cells
    if (terms.some(([col, term]) => !cells[col]?.value.toLowerCase().includes(term))) continue
    if (hide && needle && !cells.some(cell => cell.value.toLowerCase().includes(needle))) continue
    result.push(i)
  }
  if (sort && result.length > 1) {
    const type = (columnTypes ?? inferColumnTypes(table, header))[sort.col]?.type ?? 'text'
    return result.map(row => ({ row, value: parseCellAs(table.rows[row].cells[sort.col]?.value, type) }))
      .sort((a, b) => compareParsedCells(a.value, b.value, sort.direction))
      .map(({ row }) => row)
  }
  return result
}
