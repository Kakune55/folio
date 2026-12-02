import type { ParsedTable } from './delimited'

export type ColumnType = 'number' | 'date' | 'text'
export type ColumnTypeInfo = { type: ColumnType; invalidCount: number }
export const typeNames: Record<ColumnType, string> = { number: '数字', date: '日期', text: '文本' }
type CellValue = string | null | undefined
type ComparableCell = string | number | null

const numberPattern = /^[+-]?(?:(?:[1-9]\d{0,2}(?:,\d{3})+|0|[1-9]\d*)(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i
const leadingZeroCode = /^[+-]?0\d+$/
const datePattern = /^(\d{4})([-/])(\d{2})\2(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/
const collator = new Intl.Collator('zh', { numeric: true })

function parseNumber(value: string): number | null {
  if (!numberPattern.test(value)) return null
  const number = Number(value.includes(',') ? value.replaceAll(',', '') : value)
  return Number.isFinite(number) ? number : null
}

function parseDate(value: string): number | null {
  const match = datePattern.exec(value)
  if (!match) return null
  const [, y, , m, d, h = '0', min = '0', s = '0'] = match
  const month = Number(m) - 1, day = Number(d), hour = Number(h), minute = Number(min), second = Number(s)
  if (hour > 23 || minute > 59 || second > 59) return null
  // 用 UTC 得到与本地时区无关的排序键，同时拒绝自动进位的无效日期。
  const date = new Date(0)
  date.setUTCFullYear(Number(y), month, day)
  if (date.getUTCMonth() !== month || date.getUTCDate() !== day) return null
  return date.getTime() + ((hour * 60 + minute) * 60 + second) * 1000
}

export function parseCellAs(value: CellValue, type: ColumnType): ComparableCell {
  const trimmed = value?.trim()
  if (!trimmed) return null
  if (type === 'number') return parseNumber(trimmed)
  if (type === 'date') return parseDate(trimmed)
  return trimmed
}

export function compareParsedCells(a: ComparableCell, b: ComparableCell, direction: 1 | -1 = 1): number {
  if (a === b) return 0
  if (a === null) return 1
  if (b === null) return -1
  const order = typeof a === 'number' && typeof b === 'number' ? (a < b ? -1 : 1) : collator.compare(String(a), String(b))
  return order ? direction * order : 0
}

export function compareTyped(a: CellValue, b: CellValue, type: ColumnType, direction: 1 | -1 = 1): number {
  return compareParsedCells(parseCellAs(a, type), parseCellAs(b, type), direction)
}

export function inferColumnTypes(table: ParsedTable, header = true): ColumnTypeInfo[] {
  const counts = Array.from({ length: table.columns }, () => ({ nonEmpty: 0, numbers: 0, dates: 0, hasLeadingZeroCode: false }))
  // 一次遍历实际单元格，既判断类型，也得到全列准确的异常值数量。
  for (let row = header ? 1 : 0; row < table.rows.length; row++) {
    const { cells } = table.rows[row]
    for (let col = 0; col < cells.length; col++) {
      const value = cells[col].value.trim()
      if (!value) continue
      const count = counts[col]
      count.nonEmpty++
      if (parseNumber(value) !== null) count.numbers++
      else if (leadingZeroCode.test(value)) count.hasLeadingZeroCode = true
      else if (parseDate(value) !== null) count.dates++
    }
  }
  return counts.map(({ nonEmpty, numbers, dates, hasLeadingZeroCode }) => {
    if (!nonEmpty) return { type: 'text', invalidCount: 0 }
    // 即使只有少量前导零编码，也不将该列作为数字处理。
    if (!hasLeadingZeroCode && numbers * 10 >= nonEmpty * 9) return { type: 'number', invalidCount: nonEmpty - numbers }
    if (dates * 10 >= nonEmpty * 9) return { type: 'date', invalidCount: nonEmpty - dates }
    return { type: 'text', invalidCount: 0 }
  })
}
