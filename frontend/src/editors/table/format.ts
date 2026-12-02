import { countLineEndings } from '../codemirror/line-endings'
import { readField, TABLE_LIMITS, type ParsedTable } from './delimited'

const sampleRows = 8, sampleRowNumbers = 5

function looksDelimited(raw: string, delimiter: ';' | '\t') {
  let pos = Number(raw.startsWith('\ufeff')), sampled = 0, columns = 0
  try {
    while (pos < raw.length && sampled < sampleRows) {
      const start = pos
      let fields = 0
      for (;;) {
        if (fields === TABLE_LIMITS.columns) return false
        pos = readField(raw, delimiter, pos, sampled, fields++).to
        if (raw[pos] !== delimiter) break
        pos++
      }
      if (pos > start) {
        if (fields < 2 || columns && fields !== columns) return false
        columns = fields
        sampled++
      }
      if (pos < raw.length) pos += raw.startsWith('\r\n', pos) ? 2 : 1
    }
  } catch { return false } // 候选无法解析，不作猜测；不影响正式解析结果。
  return sampled >= 2
}

// 仅作提示。要求样本中至少两条非空记录的候选列数一致，两个候选都符合时不提示。
export function suggestCsvDelimiter(raw: string): ';' | '\t' | undefined {
  const semicolon = looksDelimited(raw, ';'), tab = looksDelimited(raw, '\t')
  return semicolon === tab ? undefined : semicolon ? ';' : '\t'
}

export const delimiterNames = { ',': '逗号', '\t': '制表符', ';': '分号' } as const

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
    suggestedDelimiter: !empty && table.delimiter === ',' && (firstWidth === 1 || irregularRows > 0) ? suggestCsvDelimiter(raw) : undefined,
  }
}
