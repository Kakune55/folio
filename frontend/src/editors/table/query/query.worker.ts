import { parseDelimited, type Delimiter } from '../delimited'
import type { ColumnTypeInfo } from '../column-types'
import { QueryError, runQuery, type QueryResult } from './index'

export type QueryRequest = { source: string; delimiter: Delimiter; header: boolean; columnTypes: readonly ColumnTypeInfo[]; sql: string }
export type QueryOutcome = { result: QueryResult; ms: number } | { offset: number; message: string }
export type WorkerMessage = { started: true } | QueryOutcome

self.onmessage = ({ data }: MessageEvent<QueryRequest>) => {
  const post = (message: WorkerMessage) => self.postMessage(message)
  post({ started: true })
  try {
    const table = parseDelimited(data.source, data.delimiter, false)
    const start = performance.now()
    const result = runQuery(table, data.header, data.columnTypes, data.sql)
    post({ result, ms: Math.round(performance.now() - start) })
  } catch (error) {
    post(error instanceof QueryError ? { offset: error.offset, message: error.message } : { offset: 0, message: '无法执行查询，请重试。' })
  }
}
