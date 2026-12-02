import type { ColumnTypeInfo } from '../column-types'
import { prepareQuery } from './evaluate'
import { describeQueryIssue, queryWarnings, type QueryHint } from './hints'
import { QueryError } from './lexer'
import { parse } from './parser'

export function validate(sql: string, columns: readonly string[], types: readonly ColumnTypeInfo[] = []): QueryHint[] {
  if (!sql.trim()) return []
  const query = parse(sql)
  prepareQuery(query, columns, types)
  return queryWarnings(query, columns, types)
}

export function queryDiagnostics(sql: string, columns: readonly string[], types?: readonly ColumnTypeInfo[]): QueryHint[] {
  try { return validate(sql, columns, types) }
  catch (error) {
    if (!(error instanceof QueryError)) throw error
    return [describeQueryIssue(error, sql, columns)]
  }
}
