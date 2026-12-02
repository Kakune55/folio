import { describe, expect, it, vi } from 'vitest'
import { imageLimit, totalImageLimit } from './export-images'
import { markdownHTML } from './markdown-html'

describe('Markdown 导出 HTML', () => {
  it('渲染正文、表格对齐和行内格式、提示块、公式与代码高亮', async () => {
    const source = [
      '# 第一篇 **笔记** &amp; `HTML`', '### 小标题', '一行  \n另一行',
      '- [x] 完成\n- [ ] 待办', '3. 第三项\n4. 第四项', '> 普通引用',
      '> [!NOTE]\n> 继续 **阅读**', '> > [!TIP]\n> > 嵌套引用',
      '| 左 | 中 | 右 |\n| :--- | :---: | ---: |\n| **粗** | *斜* | ~~删~~ `码` |',
      '[下一页](./next.md#标题)', '金额 $20$；公式 $x^2$；`$y$`', '$$\n\\frac{1}{2}\n$$',
      '```js\nconst answer = 42;\n```',
    ].join('\n\n')
    const html = await markdownHTML('docs/原名.md', source)
    for (const fragment of [
      '<title>第一篇 笔记 &amp; HTML</title>', '<h1>第一篇 <strong>笔记</strong> &amp; <code>HTML</code></h1>',
      '<h3>小标题</h3>', '一行<br>另一行', '<ol start="3">', '<li class="task"><input type="checkbox" disabled checked>',
      '<blockquote><p>普通引用</p>', '<blockquote class="alert alert-note"><p class="alert-title">NOTE</p>', '<strong>阅读</strong>',
      '[!TIP]', '<table>', '<th align="left">左</th>', '<th align="center">中</th>', '<th align="right">右</th>',
      '<td align="left"><strong>粗</strong></td>', '<em>斜</em>', '<del>删</del> <code>码</code>',
      'href="./next.md#标题"', '金额 $20$', '<math xmlns=', 'display="block"', '<code>$y$</code>', 'tok-keyword">const',
    ]) expect(html).toContain(fragment)
    expect(html).not.toContain('部分公式未渲染')
    expect(html).not.toContain('folio-math-')
  })

  it('不输出原始 HTML 或活动 URL，普通文本与属性按上下文编码', async () => {
    const html = await markdownHTML('docs/<原名>.md', [
      '<script>alert(1)</script>', '<img src=x onerror="alert(2)">', '<iframe src="https://example.test"></iframe>',
      '[有效](https://example.test/?a=1&amp;b=2 "&quot;标题") [禁用](javascript:alert%281%29)',
      '[编码](java&#x09;script:alert%281%29) [编码二](javascript&colon;alert%281%29)',
      '![禁用图片](data:image/png;base64,AA==) ![外链](https://example.test/example.png)',
      '<https://example.test/> ` 标签 <script> `',
    ].join('\n\n'))
    expect(html).toContain('<title>&lt;原名&gt;.md</title>')
    expect(html).toContain('href="https://example.test/?a=1&amp;b=2" title="&quot;标题"')
    expect(html).toContain('src="https://example.test/example.png"')
    expect(html).toContain('&lt;script&gt;</code>')
    expect(html).not.toMatch(/<script|<iframe|onerror=|javascript:|src="data:image\/png;base64,AA==/i)
  })

  it('嵌入已授权的相对位图，超单张或合计限额时保留原链接并提示一次', async () => {
    const five = new Blob([new Uint8Array(imageLimit)], { type: 'image/png' })
    const loadImage = vi.fn(async (path: string) => path.endsWith('large.png')
      ? new Blob([five, '1'], { type: 'image/png' })
      : path.endsWith('tiny.png') ? new Blob(['ok'], { type: 'image/png' }) : five)
    const source = [
      '![大](../assets/large.png)', '![小](../assets/tiny.png)', '![一](./a.png)', '![二](./b.png)',
      '![重复](./a.png)', '![超总额](./c.png)', '![越界](../../private.png)', '![外链](https://example.test/x.png)',
    ].join('\n\n')
    const html = await markdownHTML('docs/笔记.md', source, { loadImage })
    expect(loadImage.mock.calls.map(call => call[0])).toEqual(['assets/large.png', 'assets/tiny.png', 'docs/a.png', 'docs/b.png', 'docs/c.png'])
    expect(loadImage).toHaveBeenLastCalledWith('docs/c.png', totalImageLimit - 3 * imageLimit - 2)
    expect(html).toContain('src="data:image/png;base64,b2s="')
    expect(html.match(/src="data:image\/png;base64,/g)).toHaveLength(4)
    expect(html).toContain('src="../assets/large.png"'); expect(html).toContain('src="./c.png"')
    expect(html.match(/部分图片未嵌入/g)).toHaveLength(1)
  })

  it('Mermaid 失败时保留代码，嵌套图保持代码块', async () => {
    const renderMermaid = vi.fn(async () => { throw new Error('无效图表') })
    const html = await markdownHTML('图表.md', '```mermaid\n错误 <text>\n```\n\n> ```mermaid\n> flowchart LR\n> ```', { renderMermaid })
    expect(renderMermaid).toHaveBeenCalledExactlyOnceWith('错误 <text>')
    expect(html).toContain('<pre><code class="language-mermaid">错误 &lt;text&gt;\n</code></pre>')
    expect(html).toContain('部分 Mermaid 图表未渲染，已保留代码。')
  })
})
