import { describe, expect, it } from 'vitest'
import type { ColumnTypeInfo } from '../column-types'
import type { QueryHint } from './hints'
import { queryDiagnostics } from './validate'

const columns = ['城市', '金额', '日期', '地区', '数量']
const types: ColumnTypeInfo[] = (['text', 'number', 'date', 'text', 'number'] as const).map(type => ({ type, invalidCount: 0 }))
type Case = [sql: string, severity: QueryHint['severity'], message: string, underlined: string, fixed?: string, searchFrom?: number]

const cases: Case[] = [
  ["SELECT * WHERE #4 = 上海", 'error', '文字要加单引号', '上海', "SELECT * WHERE #4 = '上海'"],
  ["SELECT * WHERE 城市 = Shanghai", 'error', '文字要加单引号', 'Shanghai', "SELECT * WHERE 城市 = 'Shanghai'"],
  ["城市 IN (上海)", 'error', '文字要加单引号', '上海', "城市 IN ('上海')"],
  ...["`上海`", '‘上海’', '“上海”', '「上海」', '『上海』'].map((value): Case =>
    [`SELECT * WHERE 城市 = ${value}`, 'error', '请用英文单引号', value, "SELECT * WHERE 城市 = '上海'"]),
  ["SELECT * WHERE 城市 = `O'Reilly`", 'error', '请用英文单引号', "`O'Reilly`", "SELECT * WHERE 城市 = 'O''Reilly'"],
  ['SELECT * WHERE 城市 = "上海"', 'error', '双引号表示列名，文字请用单引号', '"上海"', "SELECT * WHERE 城市 = '上海'"],
  ["SELECT * WHERE 城市 == '上海'", 'error', '比较只需一个 =', '==', "SELECT * WHERE 城市 = '上海'"],
  ["SELECT * WHERE 城市 === '上海'", 'error', '比较只需一个 =', '===', "SELECT * WHERE 城市 = '上海'"],
  ["SELECT * WHERE 城市 !== '上海'", 'error', '不等于请写 !=', '!==', "SELECT * WHERE 城市 != '上海'"],
  ["SELECT * WHERE 数量>1&&城市='上海'", 'error', '请用 AND 连接条件', '&&', "SELECT * WHERE 数量>1 AND 城市='上海'"],
  ["SELECT * WHERE 城市='上海' || 城市='北京'", 'error', '请用 OR 连接条件', '||', "SELECT * WHERE 城市='上海' OR 城市='北京'"],
  ["SELECT 城市，数量 WHERE （城市 ＝ '上海，＝（）' AND 数量 ＞ 0 AND 数量 ＜ 3 AND 数量 ！＝ 2）；", 'error', '请用英文标点', '，', "SELECT 城市,数量 WHERE (城市 = '上海，＝（）' AND 数量 > 0 AND 数量 < 3 AND 数量 != 2);"],
  ['SELET *', 'error', '是不是 SELECT？', 'SELET', 'SELECT *'],
  ["SELECT * WHER 城市 = '上海'", 'error', '是不是 WHERE？', 'WHER', "SELECT * WHERE 城市 = '上海'"],
  ["SELECT * WERE 城市 = '上海'", 'error', '是不是 WHERE？', 'WERE', "SELECT * WHERE 城市 = '上海'"],
  ["WHER 城市 = '上海'", 'error', '是不是 WHERE？', 'WHER', "WHERE 城市 = '上海'"],
  ['SELECT * ODER BY 城市', 'error', '是不是 ORDER？', 'ODER', 'SELECT * ORDER BY 城市'],
  ['ODER BY 城市', 'error', '是不是 ORDER？', 'ODER', 'ORDER BY 城市'],
  ['SELECT 城市 GRUOP BY 城市', 'error', '是不是 GROUP？', 'GRUOP', 'SELECT 城市 GROUP BY 城市'],
  ['SELECT * LIMT 2', 'error', '是不是 LIMIT？', 'LIMT', 'SELECT * LIMIT 2'],
  ['SELECT * ORDER BY 城市 DESK', 'error', '是不是 DESC？', 'DESK', 'SELECT * ORDER BY 城市 DESC'],
  ["SELECT * WHERE 城市 LKE '%上海%'", 'error', '是不是 LIKE？', 'LKE', "SELECT * WHERE 城市 LIKE '%上海%'"],
  ['SELECT 金x', 'error', '没有列「金x」，是不是「金额」？', '金x', 'SELECT 金额'],
  ['SELECT 城市全称备注', 'error', '没有列「城市全称备注」，是不是「城市」？', '城市全称备注', 'SELECT 城市'],
  ['SELECT 不存在', 'error', '没有列「不存在」', '不存在'],
  ['SELECT #9', 'error', '只有 5 列（#1–#5）', '#9'],
  ["SELECT * WHERE 城市 = '上海", 'error', '引号没有闭合', "'上海", "SELECT * WHERE 城市 = '上海'"],
  ['SELECT "城市', 'error', '引号没有闭合', '"城市', 'SELECT "城市"'],
  ['SELECT * WHERE 城市 = ', 'error', '= 后面缺少要比较的值', '='],
  ['SELECT * WHERE 数量 BETWEEN 1 AND', 'error', 'AND 后面缺少要比较的值', 'AND'],
  ["SELECT * WHERE 城市 = '上海' AND", 'error', 'AND 后面缺少条件', 'AND', "SELECT * WHERE 城市 = '上海'"],
  ["SELECT * WHERE 城市 = '上海' OR;", 'error', 'OR 后面缺少条件', 'OR', "SELECT * WHERE 城市 = '上海';"],
  ['SELECT 城市, COUNT(*);', 'error', '统计时其他列要写进 GROUP BY', '城市', 'SELECT 城市, COUNT(*) GROUP BY 城市;'],
  ['SELECT 城市, 地区, COUNT(*) ORDER BY 城市 LIMIT 5', 'error', '统计时其他列要写进 GROUP BY', '城市', 'SELECT 城市, 地区, COUNT(*) GROUP BY 城市, 地区 ORDER BY 城市 LIMIT 5'],
  ['SELECT 城市, COUNT(*) HAVING COUNT(*) > 1', 'error', '统计时其他列要写进 GROUP BY', '城市', 'SELECT 城市, COUNT(*) GROUP BY 城市 HAVING COUNT(*) > 1'],
  ['SELECT * FROM a LEFT JOIN b', 'error', '暂不支持 JOIN', 'JOIN'],
  ['SELECT * WHERE 城市 IN (SELECT 城市)', 'error', '暂不支持子查询', 'SELECT', undefined, 'SELECT * WHERE 城市 IN ('.length],
  ['SELECT * WHERE EXISTS (SELECT 城市)', 'error', '暂不支持子查询', 'SELECT', undefined, 'SELECT * WHERE EXISTS ('.length],
  ['UPDATE a SET 城市 = 1', 'error', '暂不支持 UPDATE', 'UPDATE'],
  ['DELETE FROM a', 'error', '暂不支持 DELETE', 'DELETE'],
  ["WHERE 城市 = '上海'", 'info', '已按 SELECT * WHERE … 理解', 'WHERE', "SELECT * WHERE 城市 = '上海'"],
  ["  城市 = '上海'", 'info', '已按 SELECT * WHERE … 理解', '城市', "  SELECT * WHERE 城市 = '上海'"],
  ["#4 LIKE '%上%'", 'info', '已按 SELECT * WHERE … 理解', '#4', "SELECT * WHERE #4 LIKE '%上%'"],
  ['ORDER BY 城市', 'info', '已按 SELECT * … 理解', 'ORDER', 'SELECT * ORDER BY 城市'],
  ['LIMIT 3', 'info', '已按 SELECT * … 理解', 'LIMIT', 'SELECT * LIMIT 3'],
  ["SELECT * WHERE 城市 LIKE '上海'", 'warning', "包含请写 '%上海%'", "'上海'", "SELECT * WHERE 城市 LIKE '%上海%'"],
  ["SELECT * WHERE 城市 ILIKE 'Shanghai'", 'warning', "包含请写 '%Shanghai%'", "'Shanghai'", "SELECT * WHERE 城市 ILIKE '%Shanghai%'"],
  ["SELECT * WHERE 数量 = '十'", 'warning', "数量是数字列，'十' 无法比较", "'十'"],
  ["SELECT * WHERE 日期 = '2024/1/1'", 'warning', '日期请写成 2024-01-01', "'2024/1/1'", "SELECT * WHERE 日期 = '2024-01-01'"],
  ["SELECT * WHERE 日期 = '2024/2/31'", 'warning', '日期请写成 2024-01-01', "'2024/2/31'"],
]

describe('SQL 友好提示', () => {
  it.each(cases)('%s', (sql, severity, message, underlined, fixed, searchFrom) => {
    const start = sql.indexOf(underlined, searchFrom)
    const end = start + underlined.length
    const [hint] = queryDiagnostics(sql, columns, types)
    expect(hint).toMatchObject({ severity, message, from: start, to: end })
    if (fixed === undefined) { expect(hint.fix).toBeUndefined(); return }
    expect(hint.fix?.label).toBeTruthy()
    const { from, to, insert } = hint.fix!
    const repaired = sql.slice(0, from) + insert + sql.slice(to)
    expect(repaired).toBe(fixed)
    expect(queryDiagnostics(repaired, columns, types).filter(item => item.severity !== 'info')).toEqual([])
  })

  it('识别实际列名，且不在值或列名位置猜关键字', () => {
    expect(queryDiagnostics('SELECT * WHERE 城市 = 地区 AND 城市 = "地区"', columns, types)).toEqual([])
    expect(queryDiagnostics('SELECT WHER WHERE 城市 = LIMT', [...columns, 'WHER', 'LIMT'], types)).toEqual([])
    expect(queryDiagnostics('WHER = 2', [...columns, 'WHER'], types).map(item => item.severity)).toEqual(['info'])
    expect(queryDiagnostics('SELECT * WHERE 城市 = WHER', columns, types)[0].message).toBe('文字要加单引号')
  })

  it('不修改单双引号内的全角标点，只列出前五个可用列名', () => {
    expect(queryDiagnostics(`SELECT "城市，名称" WHERE "城市，名称" = '上＝海；'`, [...columns, '城市，名称'], types)).toEqual([])
    expect(queryDiagnostics('SELECT 不存在', [...columns, '备注'], types)[0].detail).toBe('可用列：「城市」、「金额」、「日期」、「地区」、「数量」…')
  })
})
