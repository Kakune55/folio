import { countLineEndings } from '../codemirror/line-endings'
import type { Delimiter, ParsedTable } from './delimited'

const sampleRowNumbers = 5

export const delimiterNames = { ',': '逗号', '\t': '制表符', ';': '分号', '|': '竖线', ':': '冒号', '^': '^' } satisfies Record<Delimiter, string>

export function inspectTableFormat(raw: string, table: ParsedTable, hasHeader = true) {
  const bom = raw.startsWith('\ufeff'), empty = raw.length === Number(bom)
  const { counts } = countLineEndings(raw)
  const endings = { LF: counts['\n'], CRLF: counts['\r\n'], CR: counts['\r'] }
  const kinds = (['LF', 'CRLF', 'CR'] as const).filter(kind => endings[kind] > 0)
  let quotedFields = 0, styleQuotedFields = 0, irregularRows = 0
  const irregularRowNumbers: number[] = []
  const firstWidth = table.rows[0].cells.length
  for (const [i, row] of table.rows.entries()) {
    if (row.cells.length !== firstWidth) {
      irregularRows++
      if (irregularRowNumbers.length < sampleRowNumbers) irregularRowNumbers.push(i + 1)
    }
    for (const cell of row.cells) {
      if (!cell.quoted) continue
      quotedFields++
      if (!cell.value.includes(table.delimiter) && !/["\r\n]/.test(cell.value)) styleQuotedFields++
    }
  }
  return {
    delimiter: table.delimiter, encoding: 'UTF-8', bom,
    newline: kinds.length > 1 ? '混合' : kinds[0] ?? '无', endings, trailingNewline: /[\r\n]$/.test(raw),
    quotedFields, styleQuotedFields, dataRows: empty ? 0 : table.rows.length - Number(hasHeader), columns: empty ? 0 : table.columns,
    irregularRows, irregularRowNumbers,
  }
}
