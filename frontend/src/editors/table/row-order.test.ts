import { expect, it } from 'vitest'
import { inferColumnTypes } from './column-types'
import { editCell, parseDelimited } from './delimited'
import { visibleRows } from './row-order'

it('排序和组合筛选返回原文行号，展示位置不参与编辑定位', () => {
  const raw = '品名,数量,备注\r\n甲,10,Blue\r\n乙,3\r\n甲乙,2,blue\r\n丙,2,blue'
  const t = parseDelimited(raw, ',')
  expect(visibleRows(t, '', false, {}, { col: 1, direction: 1 })).toEqual([3, 4, 2, 1])
  expect(visibleRows(t, '', false, {}, { col: 1, direction: -1 })).toEqual([1, 2, 3, 4])
  expect(visibleRows(t, '甲', false, {})).toEqual([1, 2, 3, 4])
  const order = visibleRows(t, 'B', true, { 0: '甲', 2: 'LU' }, { col: 1, direction: 1 })
  expect(order).toEqual([3, 1])
  const cell = t.rows[order[0]].cells[1], edit = editCell(cell, ',', '100', raw.slice(cell.from, cell.to))
  expect(raw.slice(0, edit.from) + edit.insert + raw.slice(edit.to)).toBe(raw.replace('甲乙,2', '甲乙,100'))
})

it('无表头时首行参与筛选与排序', () => {
  const t = parseDelimited('3,x\n1,y\n2,z', ',')
  expect(visibleRows(t, '', false, {}, undefined, false)).toEqual([0, 1, 2])
  expect(visibleRows(t, '', false, {}, { col: 0, direction: 1 }, false)).toEqual([1, 2, 0])
  expect(visibleRows(t, '', false, { 1: 'x' }, undefined, false)).toEqual([0])
})

it('数字和跨格式日期按解析值排序，空值和异常值双向置后', () => {
  const t = parseDelimited([
    '日期\t数值', '2024/01/01 09:00\t 1,000', '2024-01-01 10:00\t1e2', '2023-12-31\t-3', '2024-01-02\t.5',
    '2025-01-01\t1,250', '2024-01-03\t2', '2024-01-04\t10', '2024-01-05\t200', '2024-01-06\t0', '无法解析\t无法解析1', ' ',
  ].join('\n'), '\t')
  const types = inferColumnTypes(t)
  expect(visibleRows(t, '', false, {}, { col: 0, direction: 1 }, true, types)).toEqual([3, 1, 2, 4, 6, 7, 8, 9, 5, 10, 11])
  expect(visibleRows(t, '', false, {}, { col: 0, direction: -1 }, true, types)).toEqual([5, 9, 8, 7, 6, 4, 2, 1, 3, 10, 11])
  expect(visibleRows(t, '', false, {}, { col: 1, direction: 1 }, true, types)).toEqual([3, 9, 4, 6, 7, 2, 8, 1, 5, 10, 11])
  expect(visibleRows(t, '', false, {}, { col: 1, direction: -1 }, true, types)).toEqual([5, 1, 8, 2, 7, 6, 4, 9, 3, 10, 11])
  expect(visibleRows(t, '', false, { 1: '1' }, { col: 1, direction: -1 }, true, types)).toEqual([5, 1, 2, 7, 10])
  expect(t.rows[1].cells[1].value).toBe(' 1,000')
})
