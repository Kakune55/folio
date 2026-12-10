import { describe, expect, it } from 'vitest'
import { defaultName, kindOfName, renameForKind, renameForSeparator, separatorOfName, stemLength, uniqueName } from './file-kinds'

describe('新建文件类型', () => {
  it('按扩展名识别类型', () => {
    expect(kindOfName('a.MD')).toBe('note')
    expect(kindOfName('a.csv')).toBe('table')
    expect(kindOfName('a.json')).toBe('other')
    expect(kindOfName('.md')).toBe('other')
    expect(kindOfName('README')).toBe('other')
  })
  it('切换类型保留主名并替换扩展名', () => {
    expect(renameForKind('周报.md', 'table')).toBe('周报.tsv')
    expect(renameForKind('数据.csv', 'note')).toBe('数据.md')
    expect(renameForKind('数据.csv', 'other')).toBe('数据.txt')
    expect(renameForKind('a.json', 'table')).toBe('a.tsv')
    expect(renameForKind('README', 'note')).toBe('README.md')
    expect(renameForKind('', 'note')).toBe('未命名.md')
  })
  it('同类型不改名', () => {
    expect(renameForKind('a.csv', 'table')).toBe('a.csv')
    expect(renameForKind('a.json', 'other')).toBe('a.json')
  })
  it('默认名与主名长度', () => {
    expect(defaultName('table')).toBe('未命名.tsv')
    expect(stemLength('周报.md')).toBe(2)
    expect(stemLength('README')).toBe(6)
  })
  it('按扩展名识别分隔符并切换', () => {
    expect(separatorOfName('a.tsv')).toBe('tab')
    expect(separatorOfName('a.CSV')).toBe('comma')
    expect(separatorOfName('a.psv')).toBe('pipe')
    expect(separatorOfName('a.md')).toBeNull()
    expect(renameForSeparator('销售.tsv', 'comma')).toBe('销售.csv')
    expect(renameForSeparator('销售.tsv', 'semicolon')).toBe('销售.ssv')
  })
  it('重名时追加序号', () => {
    expect(uniqueName('未命名.md', new Set())).toBe('未命名.md')
    expect(uniqueName('未命名.md', new Set(['未命名.md']))).toBe('未命名 2.md')
    expect(uniqueName('未命名.md', new Set(['未命名.MD', '未命名 2.md']))).toBe('未命名 3.md')
    expect(uniqueName('新建文件夹', new Set(['新建文件夹']))).toBe('新建文件夹 2')
  })
})
