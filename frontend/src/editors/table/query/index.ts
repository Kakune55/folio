import type { ColumnTypeInfo } from '../column-types'
import type { ParsedTable } from '../delimited'
import { evaluate } from './evaluate'
import { parse } from './parser'

export type { QueryResult } from './evaluate'
export { QueryError } from './lexer'

export function runQuery(table: ParsedTable, header: boolean, columnTypes: readonly ColumnTypeInfo[], sql: string, now = () => performance.now(), workerStarted?: number) {
  const started = now()
  return evaluate(table, header, columnTypes, parse(sql), now, started, workerStarted)
}
