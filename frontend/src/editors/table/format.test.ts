import { describe, expect, it } from 'vitest'
import { preserveLineEndings } from '../codemirror/line-endings'
import { parseDelimited, type Delimiter } from './delimited'
import { inspectTableFormat, suggestCsvDelimiter } from './format'

function inspect(raw: string, delimiter: Delimiter = ',', hasHeader = true) {
  return inspectTableFormat(raw, parseDelimited(preserveLineEndings(raw).doc, delimiter, false), hasHeader)
}

describe('分隔文本格式检测', () => {
  it('复用 LF 解析结果，但换行统计来自原文，含多行字段', () => {
    const raw = '\ufeff"名称",备注,其他\r\n"甲","保留\n换行"\r"带,逗号","有""引号",普通\r\n末行,,""'
    expect(inspect(raw)).toEqual({
      delimiter: ',', encoding: 'UTF-8', bom: true,
      newline: '混合', endings: { LF: 1, CRLF: 2, CR: 1 }, trailingNewline: false,
      quotedFields: 6, styleQuotedFields: 3, dataRows: 3, columns: 3,
      irregularRows: 1, irregularRowNumbers: [2], suggestedDelimiter: undefined,
    })
    expect(inspect(raw, ',', false).dataRows).toBe(4)
  })

  it.each([['\n', 'LF'], ['\r\n', 'CRLF'], ['\r', 'CR']])('识别 TSV 换行 %j', (eol, newline) => {
    expect(inspect(`a\tb${eol}"带\t分隔符"\t"带,逗号"${eol}`, '\t')).toMatchObject({
      delimiter: '\t', newline, bom: false, trailingNewline: true, dataRows: 1, columns: 2,
      quotedFields: 2, styleQuotedFields: 1,
    })
  })

  it('无换行不误判为 LF；列数异常只保存前五个原文记录号', () => {
    expect(inspect('\ufeff', ',', false)).toMatchObject({ bom: true, newline: '无', trailingNewline: false, dataRows: 0, columns: 0, quotedFields: 0 })
    expect(inspect('首格\n,,' + '\n,'.repeat(6))).toMatchObject({ columns: 3, irregularRows: 7, irregularRowNumbers: [2, 3, 4, 5, 6] })
  })

  it('仅提示可能的分号或制表符，不切换正式解析分隔符', () => {
    expect(inspect('a;b\r\nx;y')).toMatchObject({ delimiter: ',', columns: 1, suggestedDelimiter: ';' })
    expect(inspect('a\tb\n\nx\ty')).toMatchObject({ delimiter: ',', columns: 1, suggestedDelimiter: '\t' })
    expect(suggestCsvDelimiter('\ufeff"列; 名";尾\r\n"含\n换行";值')).toBe(';')
    expect(suggestCsvDelimiter('a;b\tx\nc;d\ty')).toBeUndefined()
    expect(inspect('a,b\nx;y,u;v')).toMatchObject({ suggestedDelimiter: undefined })
    expect(inspect('"a;b"\n"x;y"')).toMatchObject({ suggestedDelimiter: undefined })
  })
})
