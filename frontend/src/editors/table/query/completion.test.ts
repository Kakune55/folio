import { describe, expect, it } from 'vitest'
import { CompletionContext } from '@codemirror/autocomplete'
import { EditorState } from '@codemirror/state'
import { inferColumnTypes } from '../column-types'
import { parseDelimited } from '../delimited'
import { queryColumns } from './columns'
import { singleLineSql, sqlCompletion } from './completion'
import { quoteLiteral } from './columns'

function source(csv: string, header = true) {
  const table = parseDelimited(csv, ',', false)
  const complete = sqlCompletion(() => ({ columns: queryColumns(table, header), types: inferColumnTypes(table, header), rows: table.rows, header }))
  return async (sql: string, explicit = true) => {
    const pos = sql.includes('|') ? sql.indexOf('|') : sql.length
    return await complete(new CompletionContext(EditorState.create({ doc: sql.replace('|', '') }), pos, explicit))
  }
}

describe('SQL 补全', () => {
  it('按子句、表达式位置和别名调整候选优先级', async () => {
    const complete = source('金额,地区\n100,东北')
    const ranked = async (sql: string) => [...(await complete(sql))!.options].sort((a, b) => (b.boost ?? 0) - (a.boost ?? 0)).map(option => option.label)
    expect(await ranked('')).toEqual(['SELECT'])
    expect((await ranked('SELECT ')).slice(0, 7)).toEqual(['金额', '地区', 'COUNT', 'SUM', 'AVG', 'MIN', 'MAX'])
    expect((await ranked('SELECT * WHERE ')).slice(0, 2)).toEqual(['金额', '地区'])
    expect((await ranked('SELECT * WHERE 金额 ')).slice(0, 2)).toEqual(['=', '!='])
    expect(await ranked('SELECT * WHERE 金额 IS NOT ')).toEqual(['EMPTY'])
    expect(await ranked('SELECT * WHERE 金额 BETWEEN 1 ')).toEqual(['AND'])
    expect((await ranked('SELECT * WHERE 金额 BETWEEN 1 AND 9 ')).slice(0, 2)).toEqual(['AND', 'OR'])
    expect((await ranked('SELECT 地区 GROUP BY ')).slice(0, 2)).toEqual(['金额', '地区'])
    expect(await ranked('SELECT * ORDER ')).toEqual(['BY'])
    expect((await ranked('SELECT 金额 AS 总价, 地区 ORDER BY ')).slice(0, 3)).toEqual(['总价', '金额', '地区'])
    expect((await ranked('SELECT * ORDER BY 地区 ')).slice(0, 2)).toEqual(['ASC', 'DESC'])
    expect((await ranked('SELECT COUNT(*) AS 笔数 HAVING ')).slice(0, 3)).toEqual(['笔数', '金额', '地区'])
    expect(await complete('SELECT ', false)).toBeNull()
    expect(await complete('SELECT 金|额 ORDER BY #1', false)).toMatchObject({ from: 7, to: 9 })
  })

  it('引用带空格、保留字、引号和大小写冲突的列并提供 #n', async () => {
    const complete = source('金额,总 金额,WHERE,"总""额",foo,FOO,重复,重复\n2,3,4,5,6,7,8,9')
    const options = (await complete('SELECT '))!.options
    expect(options.filter(option => option.detail)).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: '金额', apply: '金额', detail: '数字' }),
      expect.objectContaining({ label: '总 金额', apply: '"总 金额"' }),
      expect.objectContaining({ label: '总"额', apply: '"总""额"' }),
      expect.objectContaining({ label: 'WHERE', apply: '"WHERE"' }),
      expect.objectContaining({ label: 'foo', apply: '"foo"' }),
      expect.objectContaining({ label: '#8', detail: '数字' }),
    ]))
    expect(options.some(option => option.label === '重复')).toBe(false)
    expect((await complete('SELECT "总'))!.options.some(option => option.label === '"总 金额"')).toBe(true)
    expect((await source('1,2026-01-01,乙', false)('SELECT '))!.options).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: 'A', detail: '数字' }),
      expect.objectContaining({ label: 'B', detail: '日期' }),
      expect.objectContaining({ label: 'C', detail: '文本' }),
    ]))
  })

  it('在 WHERE 等号和 IN 列表中采样去重、转义且最多 50 项', async () => {
    expect(quoteLiteral("O'Reilly")).toBe("'O''Reilly'")
    expect(singleLineSql('SELECT\r\n*\rWHERE\nA\u2028=\u20291')).toBe('SELECT * WHERE A = 1')
    const small = source('地区,数量\n东北,1\nO\'Reilly,2\n东北,3\n"有\n换行",4')
    for (const sql of ['SELECT * WHERE 地区 = ', 'SELECT * WHERE #1 IN (', "SELECT * WHERE 地区 IN ('东北', ", "SELECT * WHERE 地区 = 'O"]) {
      expect((await small(sql))!.options.filter(option => option.label.startsWith("'")).map(option => option.label)).toEqual(["'东北'", "'O''Reilly'"])
    }
    const large = source(`地区\n${Array.from({ length: 1_000 }, (_, i) => i).join('\n')}`)
    const values = (await large('SELECT * WHERE 地区 = '))!.options.filter(option => option.label.startsWith("'"))
    expect(values).toHaveLength(50)
    expect(values[1].label).toBe("'2'")
  })
})
