import { expect, it } from 'vitest'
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
