import { describe, expect, it } from 'vitest'
import { diffParts, inlineRanges, prepareDiff } from './diff-display'
import { lineDiff } from './line-diff'

describe('差异展示', () => {
  it('折叠首尾和相距较远的相同行；零上下文只保留改动', () => {
    const common = (name: string) => Array.from({ length: 8 }, (_, i) => `${name}${i}\n`).join('')
    const head = common('首'), middle = common('中'), tail = common('尾')
    const { rows } = lineDiff(`${head}甲\n${middle}乙\n${tail}`, `${head}丙\n${middle}丁\n${tail}`)
    expect(diffParts(rows, 3)).toEqual([
      { kind: 'fold', start: 0, end: 5 }, { kind: 'lines', start: 5, end: 13 },
      { kind: 'fold', start: 13, end: 15 }, { kind: 'lines', start: 15, end: 23 },
      { kind: 'fold', start: 23, end: 28 },
    ])
    expect(diffParts(rows, 0)).toEqual([{ kind: 'lines', start: 8, end: 10 }, { kind: 'lines', start: 18, end: 20 }])
  })

  it('相邻改动只标出不同片段，不标记共同前后缀，也不切开代理对', () => {
    const before = './交接 记录.md?view=1#事项', after = './开发 交接.md?view=1#事项'
    const ranges = inlineRanges(before, after)!
    expect(before.slice(...ranges.before)).toBe('交接 记录')
    expect(after.slice(...ranges.after)).toBe('开发 交接')
    expect(inlineRanges('甲🐱乙', '甲🐶乙')).toEqual({ before: [1, 3], after: [1, 3] })
    expect(inlineRanges('甲'.repeat(4000), '乙')).toBeUndefined()
    const diff = prepareDiff({ before: '共同\n甲\n新增前\n', after: '共同\n乙\n新增前\n全新\n' }, 0)
    expect(diff.rows.map(row => row.highlight)).toEqual([[0, 1], [0, 1], undefined])
  })

  it('仅在换行符发生变化时显示标记', () => {
    const endings = (before: string, after: string) => prepareDiff({ before, after }, 3).rows.map(row => row.ending)
    expect(endings('甲\n旧\n末', '甲\n新\n末')).toEqual([undefined, undefined, undefined, undefined])
    expect(endings('甲\r\n乙\r', '甲\n乙')).toEqual(['CRLF', 'CR', 'LF', 'EOF'])
    expect(endings('甲\r\n', '甲\n乙\n')).toEqual(['CRLF', 'LF', 'LF'])
    expect(endings('甲\n尾\n', '甲\n尾')).toEqual([undefined, 'LF', 'EOF'])
    expect(endings('甲\n', '甲\n尾')).toEqual([undefined, 'EOF'])
    expect(endings('旧', '新')).toEqual([undefined, undefined])
  })

  it('限制比较计算、展开行数和字符，并优先保留改动', () => {
    const common = '共同\n'.repeat(3000)
    const diff = prepareDiff({ before: `${common}旧`, after: `${common}新` }, 1)
    expect(diff).toMatchObject({ limited: true, inserted: 1, deleted: 1 })
    expect(diff.rows).toHaveLength(2000)
    expect(diff.rows.find(row => row.kind === 'insert')).toMatchObject({ text: '新', after: 3001 })
    expect(prepareDiff({ before: '甲\n'.repeat(1000), after: '乙\n'.repeat(1000) }, 0).limited).toBe(true)
    expect(prepareDiff({ before: '', after: '字'.repeat(200_001) }, 3).rows[0].text).toHaveLength(200_000)
    expect(prepareDiff({ before: '', after: '字'.repeat(2_000_001) }, 3)).toMatchObject({ limited: true, rows: [] })
    expect(prepareDiff({ before: '\n'.repeat(50_001), after: '', }, 3)).toMatchObject({ limited: true, rows: [] })
  })
})
