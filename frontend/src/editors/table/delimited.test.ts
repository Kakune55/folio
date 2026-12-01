import { describe, expect, it } from 'vitest'
import { EditorState } from '@codemirror/state'
import { history, undo } from '@codemirror/commands'
import { preserveLineEndings } from '../codemirror/line-endings'
import { deleteRow, editCell, editColumn, insertRow, parseDelimited, TABLE_LIMITS } from './delimited'
import type { Delimiter, Edit } from './delimited'

function apply(raw: string, edits: Edit | Edit[]) {
  for (const e of (Array.isArray(edits) ? edits.slice().reverse() : [edits])) raw = raw.slice(0, e.from) + e.insert + raw.slice(e.to)
  return raw
}

describe('分隔文本原文映射', () => {
  const fixtures: [Delimiter, string][] = [
    [',', '\ufeff名称,备注,数量\r\n😀,"分隔,\r\n换行和""引号""",0\n末行'],
    ['\t', '\ufeff\ufeff首格\t列\n甲\t"含\t制表符"\r\n'],
    [',', ''], [',', '\ufeff'], [',', '表头\n\n'], [',', ',,,'], [',', '""\r\n"a\nb"'],
  ]
  it.each(fixtures)('原样往返 %j %j', (delimiter, raw) => {
    const { rows } = parseDelimited(raw, delimiter)
    const rebuilt = raw.slice(0, rows[0].from) + rows.map(row => row.cells.map(cell => {
      const lexeme = raw.slice(cell.from, cell.to)
      expect(apply(raw, editCell(cell, delimiter, cell.value, lexeme))).toBe(raw)
      return cell.quoted ? `"${cell.value.replace(/"/g, '""')}"` : cell.value
    }).join(delimiter) + raw.slice(row.to, row.end)).join('')
    expect(new TextEncoder().encode(rebuilt)).toEqual(new TextEncoder().encode(raw))
  })
  it('同一 CM 事务保留 BOM、格内／格间混合换行、末尾状态，可精确撤销', () => {
    const original = '\ufeff名称,备注\r\n甲,"保留\n中行\r\n尾"\r\n参差'
    const mapping = preserveLineEndings(original)
    let state = EditorState.create({ doc: mapping.doc, extensions: [mapping.extension, history()] })
    const { rows } = parseDelimited(state.doc.toString(), ',', false)
    expect(rows.map(r => r.cells.length)).toEqual([2, 2, 1])
    const cell = rows[1].cells[1]
    const change = editCell(cell, ',', cell.value.replace('中行', '"新,行"'), state.doc.sliceString(cell.from, cell.to))
    state = state.update({ changes: change }).state
    expect(mapping.serialize(state)).toBe(original.replace('中行', '""新,行""'))
    expect(undo({ state, dispatch: tr => { state = tr.state } })).toBe(true)
    expect(mapping.serialize(state)).toBe(original)
  })
  it.each([['x', '普通', '普通'], ['"x"', '普通', '"普通"'], ['x', 'a,b', '"a,b"'], ['x', 'a"b', '"a""b"'], ['x', 'a\nb', '"a\nb"']])('按需引用 %j → %j', (before, value, expected) => {
    const raw = `甲\r\n${before},"未变"`, cell = parseDelimited(raw, ',').rows[1].cells[0]
    expect(apply(raw, editCell(cell, ',', value, before))).toBe(`甲\r\n${expected},"未变"`)
  })
  it.each(['\n', '\r\n', ''])('局部插删行列保持参差和文件结尾 %j', ending => {
    const raw = `\ufeffh,i\r\na\nb,"x,y"${ending}`, t = parseDelimited(raw, ',')
    const inserted = apply(raw, insertRow(t, 2))
    expect(parseDelimited(inserted, ',').rows).toHaveLength(4)
    expect(apply(inserted, deleteRow(parseDelimited(inserted, ','), 3))).toBe(raw)
    expect(apply(raw, insertRow(t, 0))).toBe(`\ufeffh,i\r\n,\r\na\nb,"x,y"${ending}`)
    expect(apply(raw, deleteRow(t, 1))).toBe(`\ufeffh,i\r\nb,"x,y"${ending}`)
    const column = apply(raw, editColumn(t, 1, true))
    expect(column).toBe(`\ufeffh,i,\r\na\nb,"x,y",${ending}`)
    expect(apply(column, editColumn(parseDelimited(column, ','), 2, false))).toBe(raw)
  })
  it('无末尾换行也可以新增末尾的单列空记录', () => {
    const raw = '名称\n甲', text = apply(raw, insertRow(parseDelimited(raw, ','), 1))
    expect(text).toBe('名称\n甲\n""')
    expect(apply(text, deleteRow(parseDelimited(text, ','), 2))).toBe(raw)
  })
  it('删除行或列不吞掉无末尾换行的空记录', () => {
    const raw = 'h,i\n\nx', t = parseDelimited(raw, ',')
    expect(apply(raw, deleteRow(t, 2))).toBe('h,i\n""')
    expect(apply(raw, editColumn(t, 0, false))).toBe('i\n\n""')
    const r = 'h,i\n,x'
    expect(apply(r, editColumn(parseDelimited(r, ','), 1, false))).toBe('h\n""')
  })
  it.each(['"未闭合', 'a"b', '"a"b'])('拒绝损坏的引号 %j', raw => { expect(() => parseDelimited(raw, ',')).toThrow(/引号/) })
  it('解析受原始字节、行和列预算约束', () => {
    expect(() => parseDelimited('甲'.repeat(Math.ceil(TABLE_LIMITS.bytes / 3)), ',')).toThrow(/MiB/)
    expect(() => parseDelimited('\n'.repeat(TABLE_LIMITS.rows + 1), ',')).toThrow(/行/)
    expect(() => parseDelimited(','.repeat(TABLE_LIMITS.columns), ',')).toThrow(/列/)
  })
})

describe('上方插行、首行删除与左侧插列', () => {
  it('均为局部改写', async () => {
    const { insertRowAbove } = await import('./delimited')
    const raw = 'a,b\r\n1,2\r\n', t = parseDelimited(raw, ',')
    expect(apply(raw, insertRowAbove(t, 1))).toBe('a,b\r\n,\r\n1,2\r\n')
    expect(apply(raw, deleteRow(t, 0))).toBe(raw)
    expect(apply(raw, deleteRow(t, 0, true))).toBe('1,2\r\n')
    expect(apply(raw, editColumn(t, 0, true, true))).toBe(',a,b\r\n,1,2\r\n')
  })
})
