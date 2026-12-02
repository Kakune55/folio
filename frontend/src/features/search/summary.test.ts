import { describe, expect, it } from 'vitest'
import { searchSummary } from './summary'

describe('搜索摘要', () => {
  it('只取首次命中所在行，忽略大小写并标记该行的所有命中', () => {
    expect(searchSummary('…前一行\r\n# Request_ID 和 request_id\r下一行也有 request_id', 'request_id', true)).toEqual({
      text: 'Request_ID 和 request_id', matches: [{ from: 0, to: 10 }, { from: 13, to: 23 }],
    })
  })

  it.each([
    ['> > [!NOTE] 说明 命中', '说明 命中'],
    ['  - 命中', '命中'],
    ['  2) 命中', '命中'],
    ['| 命中 | 结果 |', '命中 结果'],
  ])('去掉 Markdown 标记：%s', (line, text) => {
    expect(searchSummary(`前一行\n${line}\n后一行`, '命中', true).text).toBe(text)
  })

  it('跳过无字面命中时的分隔行，保留非 Markdown 原文', () => {
    expect(searchSummary('| :--- | ---: |\n| 原文 |', '文件名', true)).toEqual({ text: '原文', matches: [] })
    expect(searchSummary('---', '---', true)).toEqual({ text: '', matches: [] })
    expect(searchSummary('# | a.b |', 'a.b', false)).toEqual({ text: '# | a.b |', matches: [{ from: 4, to: 7 }] })
  })
})
