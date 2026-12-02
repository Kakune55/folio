import { describe, expect, it } from 'vitest'
import { EditorState } from '@codemirror/state'
import { history, undo } from '@codemirror/commands'
import { countLineEndings, preserveLineEndings } from '../codemirror/line-endings'
import { deleteRow, delimiters, editCell, editColumn, insertRow, insertRowAbove, parseDelimited, TABLE_LIMITS } from './delimited'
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
  it.each(['\r\n', '\n'])('编辑、插行、删列只改变指定字节，新增行沿用主导 CRLF（首个为 %j）', first => {
    const original = `\ufeff"名称",备注,去掉${first}甲,"风格",1\r\n"乙","格内\r\n换行",2`
    const mapping = preserveLineEndings(original, countLineEndings(original).dominant)
    let state = EditorState.create({ doc: mapping.doc, extensions: mapping.extension })
    const parse = () => parseDelimited(state.doc.toString(), ',', false)
    const applyEdits = (changes: Edit | Edit[], expected: string) => {
      state = state.update({ changes }).state
      const encoder = new TextEncoder()
      expect(encoder.encode(mapping.serialize(state, true))).toEqual(encoder.encode(expected))
    }
    const cell = parse().rows[1].cells[0]
    const edited = original.replace('甲,', '丙,')
    applyEdits(editCell(cell, ',', '丙', state.doc.sliceString(cell.from, cell.to)), edited)
    const inserted = `\ufeff"名称",备注,去掉${first},,\r\n丙,"风格",1\r\n"乙","格内\r\n换行",2`
    applyEdits(insertRowAbove(parse(), 1), inserted)
    applyEdits(editColumn(parse(), 2, false), `\ufeff"名称",备注${first},\r\n丙,"风格"\r\n"乙","格内\r\n换行"`)
  })
  it.each(['甲\r乙\n丙', '甲\r乙\n丙\n丁'])('拒绝会让独立 CR 和 LF 合并的清空 %j', original => {
    const mapping = preserveLineEndings(original, countLineEndings(original).dominant)
    const state = EditorState.create({ doc: mapping.doc, extensions: mapping.extension })
    const cell = parseDelimited(mapping.doc, ',', false).rows[1].cells[0]
    expect(() => mapping.serialize(state.update({ changes: editCell(cell, ',', '', '乙') }).state, true)).toThrow('合并相邻的 CR 和 LF')
    expect(mapping.serialize(state, true)).toBe(original)
  })
  it('拒绝删除列后将未编辑字段首字符误写为 BOM', () => {
    const original = '首列,\ufeff保留'
    const mapping = preserveLineEndings(original)
    const state = EditorState.create({ doc: mapping.doc, extensions: mapping.extension })
    expect(() => mapping.serialize(state.update({ changes: editColumn(parseDelimited(mapping.doc, ',', false), 0, false) }).state, true)).toThrow('把首字符误写为 BOM')
    expect(mapping.serialize(state, true)).toBe(original)
  })
  it.each([['x', '普通', '普通'], ['"x"', '普通', '"普通"'], ['x', 'a,b', '"a,b"'], ['x', 'a"b', '"a""b"'], ['x', 'a\nb', '"a\nb"']])('按需引用 %j → %j', (before, value, expected) => {
    const raw = `甲\r\n${before},"未变"`, cell = parseDelimited(raw, ',').rows[1].cells[0]
    expect(apply(raw, editCell(cell, ',', value, before))).toBe(`甲\r\n${expected},"未变"`)
  })
  it.each(delimiters)('使用 %j 解析并仅按生效分隔符引用目标字段', delimiter => {
    const raw = `\ufeffa${delimiter}b\r\nx${delimiter}"保留"`, cell = parseDelimited(raw, delimiter).rows[1].cells[0]
    const other = delimiter === ',' ? ';' : ','
    for (const [value, literal] of [[`a${delimiter}b`, `"a${delimiter}b"`], [`a${other}b`, `a${other}b`], ['a"b', '"a""b"'], ['a\r\nb', '"a\r\nb"']]) {
      const edited = apply(raw, editCell(cell, delimiter, value, 'x'))
      expect(edited).toBe(`\ufeffa${delimiter}b\r\n${literal}${delimiter}"保留"`)
      expect(parseDelimited(edited, delimiter).rows[1].cells[0].value).toBe(value)
    }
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
  it('删除行或列不吞掉无末尾换行的空记录，也不替未编辑字段补引号', () => {
    const raw = 'h,i\n\nx', t = parseDelimited(raw, ',')
    expect(() => deleteRow(t, 2)).toThrow('会改变上一条空记录的引号')
    expect(apply(raw, editColumn(t, 0, false))).toBe('i\n\n""')
    const r = 'h,i\n,x'
    expect(() => editColumn(parseDelimited(r, ','), 1, false)).toThrow('会改变末行未编辑字段的引号')
  })
  it.each(['"未闭合', 'a"b', '"a"b'])('拒绝损坏的引号 %j', raw => { expect(() => parseDelimited(raw, ',')).toThrow(/引号/) })
  it('解析受原始字节、行和列预算约束', () => {
    expect(() => parseDelimited('甲'.repeat(Math.ceil(TABLE_LIMITS.bytes / 3)), ',')).toThrow(/MiB/)
    expect(() => parseDelimited('\n'.repeat(TABLE_LIMITS.rows + 1), ',')).toThrow(/行/)
    expect(() => parseDelimited(','.repeat(TABLE_LIMITS.columns), ',')).toThrow(/列/)
  })
})

describe('上方插行、首行删除与左侧插列', () => {
  it('均为局部改写', () => {
    const raw = 'a,b\r\n1,2\r\n', t = parseDelimited(raw, ',')
    expect(apply(raw, insertRowAbove(t, 1))).toBe('a,b\r\n,\r\n1,2\r\n')
    expect(apply(raw, deleteRow(t, 0))).toBe(raw)
    expect(apply(raw, deleteRow(t, 0, true))).toBe('1,2\r\n')
    expect(apply(raw, editColumn(t, 0, true, true))).toBe(',a,b\r\n,1,2\r\n')
  })
})
