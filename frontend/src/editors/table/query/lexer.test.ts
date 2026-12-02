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

  it.each(['"月度 金额', "'未闭合"])('为未闭合引号保留完整范围：%s', input => {
    expect(() => lex(`SELECT ${input}`)).toThrow(expect.objectContaining({ from: 7, to: 7 + input.length, code: 'unclosed-quote' }))
  })
})
