import { expect, it } from 'vitest'
import { compareTyped, inferColumnTypes, parseCellAs } from './column-types'
import { parseDelimited } from './delimited'

it('只统计非空数据，达到 90% 即采用该类型，并报告无法解析的数量', () => {
  const rows = Array.from({ length: 10 }, (_, i) => [i < 9 ? '12' : '坏值', i < 8 ? '12' : '坏值', i < 9 ? '2024-02-29' : '坏值', ' '].join('\t'))
  const table = parseDelimited(['数量\t混合\t日期\t空列', ...rows, '\t \t\t'].join('\n'), '\t')
  expect(inferColumnTypes(table)).toEqual([
    { type: 'number', invalidCount: 1 },
    { type: 'text', invalidCount: 0 },
    { type: 'date', invalidCount: 1 },
    { type: 'text', invalidCount: 0 },
  ])
  expect(inferColumnTypes(parseDelimited('1\n\n ', ','), false)).toEqual([{ type: 'number', invalidCount: 0 }])
  expect(inferColumnTypes(parseDelimited('仅表头', ','))).toEqual([{ type: 'text', invalidCount: 0 }])
})

it('即使数字比例达到阈值，也将含前导零编码的列保留为文本', () => {
  const table = parseDelimited(`编号\n${'123\n'.repeat(9)}00123`, ',')
  expect(inferColumnTypes(table)).toEqual([{ type: 'text', invalidCount: 0 }])
  expect(parseCellAs(' 00123 ', 'text')).toBe('00123')
  expect(parseCellAs('00123', 'number')).toBeNull()
  expect(parseCellAs('0.25', 'number')).toBe(0.25)
})

it('解析带空白、符号、科学计数和合法千分位的数字，不按 JS 宽松规则转换', () => {
  const table = parseDelimited('金额\n" -1,234.5 "', ',')
  expect(inferColumnTypes(table)).toEqual([{ type: 'number', invalidCount: 0 }])
  expect(parseCellAs(table.rows[1].cells[0].value, 'number')).toBe(-1234.5)
  expect(parseCellAs('+2.5e-3', 'number')).toBe(0.0025)
  expect(parseCellAs('.5', 'number')).toBe(0.5)
  expect(parseCellAs('1,234,567', 'number')).toBe(1234567)
  for (const value of ['1,23', '1234,567', '1,234,', '0xFF', '1e309', 'Infinity']) {
    expect(parseCellAs(value, 'number')).toBeNull()
  }
})

it('只识别明确的年月日与可选时间，拒绝无效日历日期及时间', () => {
  expect(parseCellAs(' 2024-02-29 ', 'date')).toBe(Date.UTC(2024, 1, 29))
  expect(parseCellAs('2024/02/29 15:20', 'date')).toBe(Date.UTC(2024, 1, 29, 15, 20))
  expect(parseCellAs('2024-02-29T15:20:10', 'date')).toBe(Date.UTC(2024, 1, 29, 15, 20, 10))
  expect(parseCellAs('0099-01-01', 'date')).toBeLessThan(Date.UTC(1900, 0, 1))
  for (const value of ['2023-02-29', '2024-02-30', '2024/00/01', '2024/12/00', '2024-01/02', '2024-1-02', '01/02/2024', '2024-01-01 24:00', '2024-01-01 11:60', '2024-01-01 11:59:60', '2024-01-01T00:00Z']) {
    expect(parseCellAs(value, 'date')).toBeNull()
  }
})

it.each([1, -1] as const)('比较方向 %i：空值和无法解析值始终在末尾', direction => {
  expect(compareTyped(' ', '3', 'number', direction)).toBeGreaterThan(0)
  expect(compareTyped('3', '坏值', 'number', direction)).toBeLessThan(0)
  expect(compareTyped(undefined, '坏值', 'number', direction)).toBe(0)
  expect(compareTyped('无效', '2024-02-29', 'date', direction)).toBeGreaterThan(0)
  expect(compareTyped(null, '第 2 项', 'text', direction)).toBeGreaterThan(0)
  expect(Math.sign(compareTyped('1,200', '1e2', 'number', direction))).toBe(direction)
  expect(Math.sign(compareTyped('2024-02-29 15:20:01', '2024/02/29 15:20', 'date', direction))).toBe(direction)
  expect(Math.sign(compareTyped('第 12 项', '第 2 项', 'text', direction))).toBe(direction)
})
