import { columnName, type ParsedTable } from '../delimited'
import { QueryError, type Token } from './lexer'

export const quoteName = (name: string) => `"${name.replaceAll('"', '""')}"`
export const quoteLiteral = (value: string) => `'${value.replaceAll("'", "''")}'`

export function queryColumns(table: ParsedTable, header: boolean): string[] {
  return Array.from({ length: table.columns }, (_, col) => header ? table.rows[0]?.cells[col]?.value || `第 ${col + 1} 列` : columnName(col))
}

export function matchesName(name: string, token: Token) {
  return token.kind === 'identifier' ? name === token.text : name.toLowerCase() === token.text.toLowerCase()
}

export function resolveColumn(columns: readonly string[], token: Token, valuePosition = false): number {
  if (token.kind === 'column') {
    const col = Number(token.text.slice(1)) - 1
    if (col >= 0 && col < columns.length) return col
    throw new QueryError('column-range', token)
  }
  let match = -1
  columns.forEach((name, col) => {
    if (!matchesName(name, token)) return
    if (match >= 0) throw new QueryError('ambiguous-column', token)
    match = col
  })
  if (match < 0) throw new QueryError(!valuePosition ? 'unknown-column' : token.kind === 'identifier' ? 'quoted-value' : 'bare-value', token)
  return match
}
