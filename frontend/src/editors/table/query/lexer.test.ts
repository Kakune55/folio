import { describe, expect, it } from 'vitest'
import { lex } from './lexer'

describe('查询词法', () => {
  it('读取双引号列名、转义字符串、中文标识符、列序号与科学记数法', () => {
    expect(lex(`SELECT "总 ""金额""", 地区_1, #12 WHERE 地区_1 <> '西''南' AND #2 >= -.5e+2`).map(({ kind, text }) => [kind, text])).toEqual([
      ['word', 'SELECT'], ['identifier', '总 "金额"'], ['symbol', ','], ['word', '地区_1'], ['symbol', ','], ['column', '#12'],
      ['word', 'WHERE'], ['word', '地区_1'], ['symbol', '<>'], ['string', "西'南"],
      ['word', 'AND'], ['column', '#2'], ['symbol', '>='], ['number', '-.5e+2'], ['end', ''],
    ])
  })

  it.each([['"月度 金额', '列名'], ["'未闭合", '字符串']])('为未闭合引号保留起始偏移：%s', (input, label) => {
    expect(() => lex(`SELECT ${input}`)).toThrow(expect.objectContaining({ offset: 7, message: `${label}引号未闭合。` }))
  })
})
