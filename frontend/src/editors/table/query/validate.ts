import { prepareQuery } from './evaluate'
import { lex, MAX_QUERY_LENGTH, QueryError } from './lexer'
import { parse } from './parser'

export function validate(sql: string, columns: readonly string[]): void {
  if (sql.trim()) prepareQuery(parse(sql), columns)
}

export function queryDiagnostic(sql: string, columns: readonly string[]) {
  try { validate(sql, columns) }
  catch (error) {
    if (!(error instanceof QueryError)) throw error
    // EOF 没有可悬停的字符，标记最后一个非空白 token。
    const from = error.offset
    if (sql.length > MAX_QUERY_LENGTH) return { from, to: sql.length, severity: 'error' as const, message: error.message }
    const tokens = lex(sql, true)
    const token = from === sql.length ? tokens.at(-2) : tokens.find(token => token.offset === from)
    return { from: token?.offset ?? from, to: token?.end ?? Math.min(sql.length, from + 1), severity: 'error' as const, message: error.message }
  }
}
