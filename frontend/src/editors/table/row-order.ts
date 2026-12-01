import type { ParsedTable } from './delimited'

export type Sort = { col: number; direction: 1 | -1 }
export function visibleRows(table: ParsedTable, query: string, hide: boolean, filters: Record<number, string>, sort?: Sort, header = true) {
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
  if (sort) {
    const value = (row: number) => table.rows[row].cells[sort.col]?.value.trim() ?? ''
    const numeric = table.rows.every((_, i) => i < first || !value(i) || Number.isFinite(Number(value(i))))
    const collator = new Intl.Collator('zh-CN')
    result.sort((a, b) => {
      const x = value(a), y = value(b)
      return sort.direction * (numeric && x && y ? Number(x) - Number(y) : collator.compare(x, y))
    })
  }
  return result
}
