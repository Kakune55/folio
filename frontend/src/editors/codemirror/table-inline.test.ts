import { EditorState } from '@codemirror/state'
import { parser, GFM } from '@lezer/markdown'
import { expect, test } from 'vitest'
import { renderTableInline } from './table-inline'

class ElementStub {
  children: (ElementStub | string)[] = []
  dataset: Record<string, string> = {}
  set textContent(text: string) { this.children = [text] }
  ownerDocument = { createElement: (tag: string) => new ElementStub(tag) }
  readonly tag: string
  constructor(tag: string) { this.tag = tag }
  append(value: ElementStub | string) { this.children.push(value) }
}

test('预览只创建允许的行内元素，HTML 与管线作为文本插入', () => {
  const doc = '| 表头 |\n| --- |\n| `a\\|b` **粗** *斜* ~~删~~ [说明](./note.md) <script>alert(1)</script> \\| |'
  const cell = parser.configure(GFM).parse(doc).topNode.getChild('Table')!.getChild('TableRow')!.getChild('TableCell')!
  const host = new ElementStub('td')
  renderTableInline(host as unknown as HTMLElement, EditorState.create({ doc }), cell)
  const shape = (element: ElementStub): unknown => [element.tag, element.children.map(child => typeof child === 'string' ? child : shape(child))]
  expect(shape(host)).toEqual(['td', [
    ['code', ['a|b']], ' ', ['strong', ['粗']], ' ', ['em', ['斜']], ' ', ['del', ['删']],
    ' ', ['span', ['说明']], ' ', '<script>', 'alert(1)', '</script>', ' ', '|',
  ]])
  expect((host.children[8] as ElementStub).dataset.tableLink).toBe('./note.md')
})
