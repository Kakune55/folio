import { EditorState } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import { preserveLineEndings } from '../codemirror/line-endings'
import { parseDelimited } from './delimited'
import { originalCell, parseTsv, planClear, planPaste, rectangle, selectionSummary, serializeTsv } from './selection'

function values(text: string) { return [...parseTsv(text)].map(cell => cell.value) }

function document(raw: string, rows: number[], columns: number[]) {
  const mapping = preserveLineEndings(raw)
  const state = EditorState.create({ doc: mapping.doc, extensions: mapping.extension })
  const table = parseDelimited(mapping.doc, ',', false)
  return { state, source: { table, slice: (from: number, to: number) => state.doc.sliceString(from, to), order: { rows, columns } }, serialize: mapping.serialize }
}

describe('TSV 剪贴板', () => {
  it('序列化并还原引号、制表符、换行及末尾空单元格', () => {
    const rows = [['甲"乙', '甲\t乙', '甲\n乙'], ['甲\r\n乙', '', '尾']]
    const text = serializeTsv(rows)
    expect(text).toBe('"甲""乙"\t"甲\t乙"\t"甲\n乙"\n"甲\r\n乙"\t\t尾')
    expect(values(text)).toEqual(rows.flat())
    expect(values(serializeTsv([['值'], ['']]))).toEqual(['值', ''])
  })

  it('兼容 CRLF、CR、末尾换行及无分隔符的普通文本', () => {
    expect([...parseTsv('a\tb\r\nc\t\r\nd\t')]).toEqual([
      { row: 0, col: 0, value: 'a' }, { row: 0, col: 1, value: 'b' },
      { row: 1, col: 0, value: 'c' }, { row: 1, col: 1, value: '' },
      { row: 2, col: 0, value: 'd' }, { row: 2, col: 1, value: '' },
    ])
    expect(values('a\r\r\nb\n')).toEqual(['a', '', 'b'])
    expect(values('普通"文本')).toEqual(['普通"文本'])
    expect(() => values('a\t"坏\n')).toThrow('引号未闭合')
  })
})

describe('按显示顺序局部写回', () => {
  it('映射筛选／排序行和 SQL 投影列；未命中的原文字节不变', () => {
    const { state, source, serialize } = document('\ufeffa,b,c\r\n左,"旧",保留\n过滤,行,字节\r末,待换,"混\n行"', [0, 3, 1], [1, 0])
    expect(originalCell(source.order, 1, 0)).toEqual({ row: 3, col: 1 })
    expect(originalCell(source.order, 2, 1)).toEqual({ row: 1, col: 0 })
    expect(originalCell(source.order, 0, 2)).toBeUndefined()
    const paste = planPaste(source, { row: 1, col: 0 }, '新\t"含,分隔符"\n换\t右')
    const targets = [[3, 1], [3, 0], [1, 1], [1, 0]]
    expect(paste.changes).toHaveLength(targets.length)
    paste.changes.forEach((change, i) => {
      const [row, col] = targets[i], { from, to } = source.table.rows[row].cells[col]
      expect(change.from).toBeGreaterThanOrEqual(from)
      expect(change.to).toBeLessThanOrEqual(to)
    })
    expect(serialize(state.update({ changes: paste.changes }).state)).toBe('\ufeffa,b,c\r\n右,"换",保留\n过滤,行,字节\r"含,分隔符",新,"混\n行"')
  })

  it('超出范围及参差行缺失格均不扩展，仅计入忽略数', () => {
    const { source } = document('a,b\na', [0, 1], [0, 1])
    expect(planPaste(source, { row: 0, col: 1 }, 'c\tx\ny\tz\nq')).toMatchObject({ pasted: 1, ignored: 4 })
    expect(planPaste(source, { row: 0, col: 1 }, 'b' + '\t'.repeat(300))).toEqual({ pasted: 1, ignored: 300, changes: [] })
  })

  it('重复投影拒绝冲突值，清空末尾单列记录时保留记录', () => {
    const { source, state, serialize } = document('a\r\nb', [0, 1], [0, 0])
    const active = { row: 1, col: 0 }
    expect(() => planPaste(source, active, 'c\td')).toThrow('不能粘贴不同的值')
    expect(planPaste(source, active, 'c\tc').changes).toHaveLength(1)
    const changes = planClear(source, rectangle(active, { row: 1, col: 1 }))
    expect(serialize(state.update({ changes }).state)).toBe('a\r\n""')
  })
})

describe('选区统计', () => {
  it('计算矩形格数，仅对数字列中可解析的值求和及平均', () => {
    const range = rectangle({ row: 2, col: 1 }, { row: 0, col: 0 })
    const data = [['0.1', '100'], ['无效', '2024-01-01'], ['0.2', '']]
    expect(selectionSummary(range, (row, col) => data[row][col], col => col ? 'text' : 'number')).toBe('计数 6 · 求和 0.3 · 平均 0.15')
    expect(selectionSummary(range, (row, col) => data[row][col], () => 'date')).toBe('计数 6')
  })
})
