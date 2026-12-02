import { columnName, type ParsedTable } from '../delimited'
import { QueryError, type Token } from './lexer'

export function queryColumns(table: ParsedTable, header: boolean): string[] {
  return Array.from({ length: table.columns }, (_, col) => header ? table.rows[0]?.cells[col]?.value || `第 ${col + 1} 列` : columnName(col))
}

export function matchesName(name: string, token: Token) {
  return token.kind === 'identifier' ? name === token.text : name.toLowerCase() === token.text.toLowerCase()
}

export function resolveColumn(columns: readonly string[], token: Token): number {
  if (token.kind === 'column') {
    const col = Number(token.text.slice(1)) - 1
    if (col >= 0 && col < columns.length) return col
    throw new QueryError(token.offset, `列序号 ${token.text} 超出范围。`)
  }
  let match = -1
  columns.forEach((name, col) => {
    if (!matchesName(name, token)) return
    if (match >= 0) throw new QueryError(token.offset, `列名 “${token.text}” 不唯一，请使用 #列序号。`)
    match = col
  })
  if (match < 0) throw new QueryError(token.offset, `未知列 “${token.text}”。`)
  return match
}
