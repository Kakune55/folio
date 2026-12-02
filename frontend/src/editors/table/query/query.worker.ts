import { parseDelimited, type Delimiter } from '../delimited'
import type { ColumnTypeInfo } from '../column-types'
import { queryColumns } from './columns'
import { describeQueryIssue } from './hints'
import { QueryError, runQuery, type QueryResult } from './index'

export type QueryRequest = { source: string; delimiter: Delimiter; header: boolean; columnTypes: readonly ColumnTypeInfo[]; sql: string }
export type QueryOutcome = { result: QueryResult; ms: number } | { from?: number; message: string; detail?: string }
export type WorkerMessage = { started: true } | QueryOutcome

self.onmessage = ({ data }: MessageEvent<QueryRequest>) => {
  const post = (message: WorkerMessage) => self.postMessage(message)
  const workerStarted = performance.now()
  post({ started: true })
  let table: ReturnType<typeof parseDelimited> | undefined
  try {
    table = parseDelimited(data.source, data.delimiter, false)
    const start = performance.now()
    const result = runQuery(table, data.header, data.columnTypes, data.sql, undefined, workerStarted)
    post({ result, ms: Math.round(performance.now() - start) })
  } catch (error) {
    if (!(error instanceof QueryError) || !table) return post({ message: '无法执行查询，请重试' })
    const { from, message, detail } = describeQueryIssue(error, data.sql, queryColumns(table, data.header))
    post({ from: error.code === 'timeout' ? undefined : from, message, detail })
  }
}
