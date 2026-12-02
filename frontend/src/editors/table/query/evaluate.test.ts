import { describe, expect, it, vi } from 'vitest'
import { inferColumnTypes } from '../column-types'
import { parseDelimited, type ParsedTable } from '../delimited'
import { runQuery, QueryError } from './index'

const execute = (csv: string, sql: string, header = true) => {
  const table = parseDelimited(csv, ',')
  return runQuery(table, header, inferColumnTypes(table, header), sql)
}
const people = '人名,金额,日期,标签\n甲,9,2025-12-31,A.e\n乙,10,2026-01-01,a.e\n丙,20,2026-02-01,北京\n丁,40,2026-02-03,\n戊,50,2026-02-04\n'

describe('原行查询', () => {
  it.each([
    ['=', [2]], ['!=', [1, 3, 4, 5]], ['<>', [1, 3, 4, 5]], ['<', [1]], ['<=', [1, 2]], ['>', [3, 4, 5]], ['>=', [2, 3, 4, 5]],
  ])('按推断数字类型比较 %s', (op, rows) => {
    expect(execute(people, `select 人名 where 金额 ${op} '10'`)).toEqual({ kind: 'rows', rows, columns: [0] })
  })

  it('字符串和日期按推断日期类型比较，也支持左侧是字面量', () => {
    expect(execute(people, `SELECT #1 FROM " 任意" WHERE '2026-02-01' <= 日期`)).toEqual({ kind: 'rows', rows: [3, 4, 5], columns: [0] })
    expect(execute(people, `SELECT #1 WHERE 日期 = '2026-02-31'`).rows).toEqual([])
  })

  it('无法解析的数字不匹配，即使是不等于或对比较取反', () => {
    const csv = '金额\n坏值\n' + Array.from({ length: 9 }, (_, i) => String(i + 1)).join('\n')
    expect(execute(csv, `SELECT * WHERE NOT 金额 = 2`).rows).toEqual([2, 4, 5, 6, 7, 8, 9, 10])
    expect(execute(csv, `SELECT * WHERE 金额 != '坏值'`).rows).toEqual([])
  })

  it('NOT 优先于 AND，AND 优先于 OR；括号可覆盖顺序', () => {
    expect(execute(people, `SELECT #1 WHERE 金额 = 9 OR NOT 金额 < 20 AND 金额 < 40`).rows).toEqual([1, 3])
    expect(execute(people, `SELECT #1 WHERE (金额 = 9 OR NOT 金额 < 20) AND 金额 >= 20`).rows).toEqual([3, 4, 5])
  })

  it.each([
    ["标签 = 'A.e'", [1]], ["标签 LIKE 'A.%'", [1]], ["标签 ILIKE 'a._'", [1, 2]],
    ["标签 LIKE '北_'", [3]], ["标签 ~ '^\\p{Script=Han}+$'", [3]],
    ["金额 IN (9, '20', 50)", [1, 3, 5]], ["金额 BETWEEN '10' AND 40", [2, 3, 4]],
    ['标签 IS EMPTY', [4, 5]], ['标签 IS NOT EMPTY', [1, 2, 3]],
  ])('执行条件 %s', (condition, rows) => expect(execute(people, `SELECT #1 WHERE ${condition}`).rows).toEqual(rows))

  it('无表头时用字母列名；排序支持投影别名、列序号和多列分页', () => {
    expect(execute('2,c\n10,b\n2,a\n9,d', `select b AS 名, #1 ORDER BY 2 ASC, 名 DESC LIMIT 2 OFFSET 1;`, false))
      .toEqual({ kind: 'rows', columns: [1, 0], rows: [2, 3], labels: ['名', 'A'] })
    expect(execute(people, `SELECT * ORDER BY #2 DESC OFFSET 1`).rows).toEqual([4, 3, 2, 1])
    expect(execute(people, `SELECT * LIMIT 0`).rows).toEqual([])
  })

  it('可执行省略 SELECT 的筛选、排序和分页，也能比较两个列名', () => {
    const csv = '城市,目的地\n上海,上海\n南京,北京'
    expect(execute(csv, "WHERE 城市 = '上海'").rows).toEqual([1])
    expect(execute(csv, "城市 = '上海'").rows).toEqual([1])
    expect(execute(csv, '城市 = 目的地').rows).toEqual([1])
    expect(execute(csv, 'ORDER BY #1 ASC').rows).toEqual([2, 1])
    expect(execute(csv, 'LIMIT 1').rows).toEqual([1])
  })

  it('精确比较文本；零行时统计不同近似值，只返回一个示例', () => {
    const csv = '城市\n"上海 "\n"上海 "\n" 上海"\n" 上海 "\nSHANGHAI'
    expect(execute(csv, "城市 = '上海'")).toMatchObject({ rows: [], nearMatch: { count: 3, example: '上海 ', value: '上海', difference: 'space' } })
    expect(execute(csv, "城市 = 'shanghai'")).toMatchObject({ rows: [], nearMatch: { count: 1, example: 'SHANGHAI', difference: 'case' } })
    expect(execute(csv, "城市 = '上海 '")).toMatchObject({ rows: [1, 2] })
    expect(execute(csv, "城市 = '上海 '").nearMatch).toBeUndefined()
    expect(execute(csv, "城市 = '上海 ' LIMIT 0").nearMatch).toBeUndefined()
    expect(execute(csv, "城市 LIKE '上海'").rows).toEqual([])
    expect(execute(csv, "城市 ILIKE 'shanghai'").rows).toEqual([5])
    expect(execute(csv, "城市 LIKE '%上海%'").rows).toEqual([1, 2, 3, 4])
    const table = parseDelimited(csv, ',')
    const now = vi.fn().mockReturnValueOnce(0).mockReturnValue(1490)
    expect(runQuery(table, true, inferColumnTypes(table), "城市 = '上海'", now)).toEqual({ kind: 'rows', columns: [0], rows: [] })
  })
})

describe('衍生查询', () => {
  const sales = '地区,金额,日期\n南,0.1,2026-01-02\n南,0.2,2026-01-01\n南,0.20,2026-02-04\n南,,2026-01-03\n北,9,2026-01-01\n西,5,2026-01-01\n西,5,2026-02-01'

  it('分组聚合、HAVING 及按别名和输出序号排序，舍去浮点尾巴', () => {
    expect(execute(sales, `SELECT 地区, COUNT(*) AS 笔数, COUNT(金额) AS 非空, COUNT(DISTINCT 金额) AS 去重, SUM(金额) AS 合计, AVG(金额) AS 均值, MIN(日期) AS 最早, MAX(金额) AS 峰值
      GROUP BY 地区 HAVING 笔数 > 1 AND MAX(金额) >= 0.2 ORDER BY 合计 DESC, 1`)).toEqual({
      kind: 'derived', columns: ['地区', '笔数', '非空', '去重', '合计', '均值', '最早', '峰值'],
      rows: [['西', '2', '2', '1', '10', '5', '2026-01-01', '5'], ['南', '4', '3', '2', '0.5', '0.166666666666667', '2026-01-01', '0.2']],
    })
    expect(execute(sales, `SELECT SUM(金额) WHERE 金额 IN (0.1, 0.2) LIMIT 1`).rows).toEqual([['0.5']])
    expect(execute('金额\n0.1\n0.2', 'SELECT SUM(金额)').rows).toEqual([['0.3']])
  })

  it('DISTINCT 保留文本大小写，数字按解析值去重', () => {
    expect(execute('标签,价格\nA,2.0\nA,2\na,2\nA,10', `SELECT DISTINCT 标签, 价格 ORDER BY 2 DESC`)).toEqual({ kind: 'derived', columns: ['标签', '价格'], rows: [['A', '10'], ['A', '2.0'], ['a', '2']] })
    expect(execute(sales, `SELECT DISTINCT COUNT(*) AS n GROUP BY 地区 ORDER BY 1`).rows).toEqual([['1'], ['2'], ['4']])
  })

  it('无匹配的全表聚合仍返回一行，普通分组无行', () => {
    expect(execute(sales, `SELECT COUNT(*), SUM(金额), MIN(日期) WHERE 金额 > 10`).rows).toEqual([['0', '', '']])
    expect(execute(sales, `SELECT 地区 WHERE 金额 > 10 GROUP BY 地区`).rows).toEqual([])
  })
})

describe('定位错误和执行预算', () => {
  it.each([
    ['SELECT 金额x', '金额x', 'unknown-column'], ['SELECT #9', '#9', 'column-range'],
    ['SELECT 金额 WHERE 金额 ~ \'[\'', "'['", 'regex-invalid'], [`SELECT 金额 WHERE 金额 ~ '${'x'.repeat(201)}'`, "'", 'regex-length'],
    ['SELECT 金额 ORDER BY 2', '2', 'order-range'], ['SELECT 人名, COUNT(*)', '人名', 'missing-group'],
    ['SELECT 金额 LIMIT -2', '-2', 'unsigned'], ['SELECT 金额 WHERE', 'WHERE', 'condition-expected'],
  ])('错误带偏移：%s', (sql, at, code) => {
    const run = () => execute(people, sql)
    expect(run).toThrow(QueryError)
    expect(run).toThrow(expect.objectContaining({ from: sql.indexOf(at), code }))
  })

  it.each([
    ['SELECT * FROM a LEFT JOIN b ON a.id = b.id', 'JOIN', 'JOIN'], ['SELECT * FROM a, b', ',', 'MULTI_TABLE'],
    ['SELECT * FROM (SELECT * FROM a)', 'SELECT * FROM a)', 'SUBQUERY'], ['SELECT * WHERE 人名 IN (SELECT 人名)', 'SELECT 人名', 'SUBQUERY'],
    ['SELECT COUNT(*) OVER (PARTITION BY 人名)', 'OVER', 'WINDOW'], ['DELETE FROM a', 'DELETE', 'DELETE'],
    ['SELECT LOWER(人名)', 'LOWER', 'SCALAR_FUNCTION'],
  ])('明确拒绝不支持的语法：%s', (sql, at, feature) => {
    expect(() => execute(people, sql)).toThrow(expect.objectContaining({ from: sql.indexOf(at), code: 'unsupported', expected: [feature] }))
  })

  it('用注入时钟核对逐批超时，并在截断后报告预算状态', () => {
    const row = parseDelimited('x', ',').rows[0]
    const table: ParsedTable = { rows: Array(100_001).fill(row), columns: 1, delimiter: ',', newline: '\n' }
    const types = [{ type: 'text', invalidCount: 0 }] as const
    const now = vi.fn().mockReturnValueOnce(0).mockReturnValue(1501)
    expect(() => runQuery(table, false, types, 'SELECT *', now)).toThrow(expect.objectContaining({ code: 'timeout' }))
    expect(now).toHaveBeenCalledTimes(2)
    const result = runQuery(table, false, types, 'SELECT *', () => 0)
    expect(result.truncated).toBe(true)
    expect(result.rows).toHaveLength(100_000)
    expect(runQuery(table, false, types, 'SELECT * OFFSET 2', () => 0).truncated).toBeUndefined()
  })
})
