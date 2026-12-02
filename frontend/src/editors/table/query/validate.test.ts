import { describe, expect, it } from 'vitest'
import { inferColumnTypes } from '../column-types'
import { parseDelimited } from '../delimited'
import { queryColumns } from './columns'
import { runQuery } from './index'
import { queryDiagnostic, validate } from './validate'

const table = parseDelimited('地区,金额\n东北,10', ',', false)
const columns = queryColumns(table, true)

describe('SQL 实时校验', () => {
  it('忽略空白，按 UTF-16 偏移覆盖错误 token 或标记 EOF 前的 token', () => {
    expect(queryDiagnostic('   ', columns)).toBeUndefined()
    expect(queryDiagnostic('SELECT "未闭合', columns)).toEqual({ from: 7, to: 11, severity: 'error', message: '列名引号未闭合。' })
    const sql = 'SELECT "😀" WHERE 地区 => 1'
    expect(queryDiagnostic(sql, columns)).toMatchObject({ from: sql.indexOf('>'), to: sql.indexOf('>') + 1 })
    expect(queryDiagnostic('SELECT * ORDER   ', columns)).toMatchObject({ from: 9, to: 14, message: '应为 BY。' })
  })

  it.each([
    ['SELECT 未知列', '未知列', '未知列 “未知列”。'],
    ['SELECT * WHERE 金额 = 不存在', '不存在', '未知列 “不存在”。'],
    ['SELECT * ORDER BY #9', '#9', '列序号 #9 超出范围。'],
    ['SELECT * ORDER BY 9', '9', 'ORDER BY 序号超出结果列范围。'],
    ['SELECT 金额, COUNT(*)', '金额', '列 “金额” 必须出现在 GROUP BY 中或用于聚合。'],
  ])('实时校验与执行共用规则：%s', (sql, token, message) => {
    const from = sql.indexOf(token)
    expect(() => validate(sql, columns)).toThrow(expect.objectContaining({ offset: from, message }))
    expect(() => runQuery(table, true, inferColumnTypes(table, true), sql)).toThrow(expect.objectContaining({ offset: from, message }))
    expect(queryDiagnostic(sql, columns)).toEqual({ from, to: from + token.length, severity: 'error', message })
  })

  it('正确绑定引用、别名和分组', () => {
    expect(queryDiagnostic('SELECT "地区", SUM(金额) AS 合计 GROUP BY #1 HAVING 合计 > 0 ORDER BY 合计 DESC', columns)).toBeUndefined()
    expect(queryDiagnostic('SELECT A ORDER BY B', queryColumns(table, false))).toBeUndefined()
    expect(queryDiagnostic('SELECT "地 区"', ['地 区'])).toBeUndefined()
  })
})
