import { markdown } from '@codemirror/lang-markdown'
import { EditorState, StateEffect } from '@codemirror/state'
import { Decoration, EditorView, type DecorationSet } from '@codemirror/view'
import { GFM } from '@lezer/markdown'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { EditorBridge } from '../bridge'
import { markdownPreviewBlocks } from './preview-blocks'

const options = {}
function state(doc: string, anchor = 0) {
  return EditorState.create({ doc, selection: { anchor }, extensions: [markdown({ extensions: [GFM] }), markdownPreviewBlocks(options)] })
}
function decorations(state: EditorState) {
  const result: { from: number; to: number; value: Decoration }[] = []
  for (const provider of state.facet(EditorView.decorations)) {
    if (typeof provider === 'function') continue
    ;(provider as DecorationSet).between(0, state.doc.length, (from, to, value) => { result.push({ from, to, value }) })
  }
  return result
}
const widgets = (state: EditorState) => decorations(state).filter(item => item.value.spec.widget)

afterEach(() => vi.unstubAllGlobals())
describe('CM6 块预览', () => {
  const table = '前言\n\n| 名称 | 数量 |\n| --- | --- |\n| 苹果 | 2 |\n\n末尾'
  it('单元格内选区保持表格，跨格或全文选区恢复源码', () => {
    let current = state(table)
    const [item] = widgets(current)
    expect(item.value.spec.block).toBe(true)
    expect(current.sliceDoc(item.from, item.to)).toContain('| 苹果 |')
    current = current.update({ selection: { anchor: table.indexOf('苹果') } }).state
    expect(widgets(current)).toHaveLength(1)
    current = current.update({ selection: { anchor: 0, head: table.indexOf('末尾') } }).state
    expect(decorations(current)).toHaveLength(0)
    current = current.update({ selection: { anchor: 0 } }).state
    expect(widgets(current)).toHaveLength(1)
    expect(current.doc.toString()).toBe(table)
  })
  it('只折叠表格直接相邻的非活动空行，保留原文和活动行', () => {
    const source = table.replace('前言\n\n', '前言\n\n \n')
    let current = state(source)
    const range = () => decorations(current).map(item => [item.from, item.to])
    const before = current.doc.line(3).from, after = current.doc.line(7).to
    const start = current.doc.line(4).from, end = current.doc.line(6).to
    expect(range()).toEqual([[before, after]])
    current = current.update({ selection: { anchor: before } }).state
    expect(range()).toEqual([[start, after]])
    current = current.update({ selection: { anchor: after } }).state
    expect(range()).toEqual([[before, end]])
    expect(current.selection.main.head).toBe(after)
    expect(current.doc.toString()).toBe(source)
  })
  it('相邻表格共用的空行只纳入一处块替换', () => {
    const grid = table.split('\n').slice(2, 5).join('\n')
    const current = state(`${grid}\n\n${grid}`)
    expect(decorations(current).map(item => [item.from, item.to])).toEqual([
      [0, grid.length + 1], [grid.length + 2, current.doc.length],
    ])
  })
  it('相同尺寸、不同内容或位置的表格不能错误复用', () => {
    const current = state(table), first = widgets(current)[0].value.spec.widget
    const second = widgets(state(table.replace('苹果', '香蕉')))[0].value.spec.widget
    expect(first.eq(second)).toBe(false)
    const moved = widgets(state(`增加\n\n${table}`))[0].value.spec.widget
    expect(first.eq(moved)).toBe(false)
    expect(first.eq(widgets(current.update({ selection: { anchor: 1 } }).state)[0].value.spec.widget)).toBe(true)
    const after = current.update({ changes: { from: current.doc.length, insert: '!' } }).state
    expect(first.eq(widgets(after)[0].value.spec.widget)).toBe(false)
  })
  it('行内 Markdown 与 HTML 显示为字面源码，列数不齐和嵌套表格保留源码', () => {
    for (const text of [table.replace('苹果', '**苹果**'), table.replace('苹果', '<img src=x>')]) expect(widgets(state(text))).toHaveLength(1)
    for (const text of [table.replace('| 苹果 | 2 |', '| 苹果 |'), table.split('\n').map(line => `> ${line}`).join('\n')]) expect(decorations(state(text))).toHaveLength(0)
  })
  it('图片及 Mermaid 附加在原文之后，不替换可编辑源码', () => {
    for (const doc of ['![说明](./a.png)', '```mermaid\nflowchart LR\nA-->B\n```']) {
      const current = state(doc), [item] = decorations(current)
      expect(item.from).toBe(doc.length)
      expect(item.to).toBe(doc.length)
      expect(item.value.spec.block).toBe(true)
      expect(item.value.spec.side).toBe(1)
      expect(current.doc.toString()).toBe(doc)
    }
    expect(decorations(state('```js\nhello\n```'))).toHaveLength(0)
    const inline = '文字 ![a\\]b](./a.png)'
    const [item] = decorations(state(inline))
    expect(item.from).toBe(inline.length)
    expect(item.value.spec.widget.label).toBe('a]b')
  })
  it('图片地址解码 Markdown 转义与实体后仍交给资源桥接', () => {
    for (const [source, target] of [['![图](./a\\(b\\).png)', './a(b).png'], ['![图](./a&amp;b.png)', './a&b.png']]) {
      const [item] = decorations(state(source))
      expect(item.value.spec.widget.source).toBe(target)
    }
  })
  it('远程差异待确认时表格保留源码行，清理效果不触碰正文', () => {
    let reveal = false
    const refresh = StateEffect.define<void>()
    let current = EditorState.create({ doc: table, extensions: [markdown({ extensions: [GFM] }), markdownPreviewBlocks({ revealTables: () => reveal })] })
    expect(widgets(current)).toHaveLength(1)
    reveal = true; current = current.update({ effects: refresh.of() }).state
    expect(decorations(current)).toHaveLength(0)
    reveal = false; current = current.update({ effects: refresh.of() }).state
    expect(widgets(current)).toHaveLength(1)
    expect(current.doc.toString()).toBe(table)
  })
  it('解析预算外的资源保持源码', () => {
    expect(decorations(state(`${'正文\n\n'.repeat(26000)}![说明](./a.png)`))).toHaveLength(0)
  })
  it('空表头和空正文单元格仍有可定位的源码范围及列对齐', () => {
    const source = '前言\n\n|  | B |\n| :--- | ---: |\n|  | x |\n\n尾部'
    const current = state(source), widget = widgets(current)[0].value.spec.widget
    expect(widget.rows.map((row: { text: string }[]) => row.map(cell => cell.text))).toEqual([['', 'B'], ['', 'x']])
    expect(widget.alignments).toEqual(['left', 'right'])
    expect(current.doc.toString()).toBe(source)
  })
  it('只读表格仍保留预览且不改变正文', () => {
    const current = EditorState.create({ doc: table, extensions: [EditorState.readOnly.of(true), markdown({ extensions: [GFM] }), markdownPreviewBlocks({ canEdit: () => false })] })
    expect(widgets(current)).toHaveLength(1)
    expect(current.doc.toString()).toBe(table)
  })
  it('工作区图片只使用 bridge 授权 URL；未提供外部授权时不发起请求', () => {
    const elements: { tagName: string; children: unknown[]; textContent: string; src?: string; onerror?: () => void; listeners: Record<string, () => void> }[] = []
    vi.stubGlobal('MutationObserver', class { observe() {} disconnect() {} })
    vi.stubGlobal('ResizeObserver', undefined)
    vi.stubGlobal('document', { createElement: (tagName: string) => {
      const node = { tagName, children: [] as unknown[], textContent: '', listeners: {} as Record<string, () => void>, append(...children: unknown[]) { this.children.push(...children) }, replaceChildren(...children: unknown[]) { this.children = children }, addEventListener(name: string, listener: () => void) { this.listeners[name] = listener }, setAttribute() {}, removeAttribute() {} }
      elements.push(node)
      return node
    } })
    const imageURL = vi.fn(() => '/api/authorized-image'), bridge = { imageURL } as unknown as EditorBridge
    const make = (href: string) => {
      const current = EditorState.create({ doc: `![说明](${href})`, extensions: [markdown(), markdownPreviewBlocks({ bridge })] })
      return decorations(current)[0].value.spec.widget
    }
    const widget = make('./image.png'), view = { requestMeasure: vi.fn() } as unknown as EditorView
    const root = widget.toDOM(view)
    expect(imageURL).toHaveBeenCalledWith('./image.png')
    const image = elements.find(element => element.tagName === 'img')!
    expect(image.src).toBe('/api/authorized-image')
    image.onerror!()
    expect(elements.some(element => element.textContent.includes('图片加载失败'))).toBe(true)
    const retry = elements.find(element => element.tagName === 'button' && element.textContent === '重试图片')!
    retry.listeners.click()
    expect(imageURL).toHaveBeenCalledTimes(2)
    // CM 可把 eq 相等的新 widget 绑定到旧 DOM，销毁仍须取消旧回调。
    make('./image.png').destroy(root)
    expect(image.onerror).toBeNull()
    retry.listeners.click()
    expect(imageURL).toHaveBeenCalledTimes(2)
    imageURL.mockClear()
    make('https://evil.test/image.png').toDOM(view)
    expect(imageURL).not.toHaveBeenCalled()
    expect(elements.some(element => element.textContent.includes('不支持外部图片地址'))).toBe(true)
  })
})
