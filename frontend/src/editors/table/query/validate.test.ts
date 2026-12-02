import { describe, expect, it } from 'vitest'
import { inferColumnTypes } from '../column-types'
import { parseDelimited } from '../delimited'
import { queryColumns } from './columns'
import { QueryError, runQuery } from './index'
import { describeQueryIssue } from './hints'
import { queryDiagnostics, validate } from './validate'

const table = parseDelimited('地区,金额\n东北,10', ',', false)
const columns = queryColumns(table, true)

describe('SQL 实时校验', () => {
  it('忽略空白，按 UTF-16 偏移覆盖错误内容或标记语句末尾前的内容', () => {
    expect(queryDiagnostics('   ', columns)).toEqual([])
    expect(queryDiagnostics('SELECT "未闭合', columns)[0]).toMatchObject({ from: 7, to: 11, severity: 'error', message: '引号没有闭合' })
    const sql = 'SELECT "😀" WHERE 地区 => 1'
    expect(queryDiagnostics(sql, columns)[0]).toMatchObject({ from: sql.indexOf('>'), to: sql.indexOf('>') + 1 })
    expect(queryDiagnostics('SELECT * ORDER   ', columns)[0]).toMatchObject({ from: 9, to: 14, message: '请补上 BY' })
  })

  it.each([
    ['SELECT 未知列', '未知列', 'unknown-column', '没有列「未知列」'],
    ['SELECT * WHERE 金额 = 不存在', '不存在', 'bare-value', '文字要加单引号'],
    ['SELECT * ORDER BY #9', '#9', 'column-range', '只有 2 列（#1–#2）'],
    ['SELECT * ORDER BY 9', '9', 'order-range', '排序序号超出结果列数'],
    ['SELECT 金额, COUNT(*)', '金额', 'missing-group', '统计时其他列要写进 GROUP BY'],
  ])('实时校验与执行共用规则：%s', (sql, token, code, message) => {
    const from = sql.indexOf(token)
    const issue = { from, to: from + token.length, code }
    expect(() => validate(sql, columns)).toThrow(expect.objectContaining(issue))
    const run = () => runQuery(table, true, inferColumnTypes(table, true), sql)
    expect(run).toThrow(expect.objectContaining(issue))
    const [hint] = queryDiagnostics(sql, columns)
    expect(hint).toMatchObject({ from, to: from + token.length, severity: 'error', message })
    try { run() } catch (error) {
      if (!(error instanceof QueryError)) throw error
      expect(describeQueryIssue(error, sql, columns)).toEqual(hint)
    }
  })

  it('正确绑定引用、别名和分组', () => {
    expect(queryDiagnostics('SELECT "地区", SUM(金额) AS 合计 GROUP BY #1 HAVING 合计 > 0 ORDER BY 合计 DESC', columns)).toEqual([])
    expect(queryDiagnostics('SELECT A ORDER BY B', queryColumns(table, false))).toEqual([])
    expect(queryDiagnostics('SELECT "地 区"', ['地 区'])).toEqual([])
  })
})
