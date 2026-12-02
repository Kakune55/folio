import type { EditorState } from '@codemirror/state'
import type { SyntaxNode } from '@lezer/common'
import { markdownLinkTarget } from './links'
import { emptyTableEdge } from './tables'

const tags = new Map([['StrongEmphasis', 'strong'], ['Emphasis', 'em'], ['Strikethrough', 'del']])

/** 只消费表格语法树；原文一律作为文本插入，不生成可自行跳转的 href。 */
export function renderTableInline(host: HTMLElement, state: EditorState, cell: SyntaxNode, linkTarget = (node: SyntaxNode) => markdownLinkTarget(state, node)) {
  const doc = host.ownerDocument
  const source = (from: number, to: number) => state.sliceDoc(from, to)
  const content = (parent: HTMLElement, node: SyntaxNode, from: number, to: number, depth: number) => {
    for (let child = node.firstChild; child && child.from < to; child = child.nextSibling) {
      if (child.from < from || child.to > to) continue
      if (child.from > from) parent.append(source(from, child.from))
      inline(parent, child, depth + 1)
      from = child.to
    }
    if (from < to) parent.append(source(from, to))
  }
  const inline = (parent: HTMLElement, node: SyntaxNode, depth: number) => {
    const text = () => source(node.from, node.to)
    if (depth > 64) { parent.append(text()); return }
    if (node.name === 'Escape') { parent.append(source(node.from + 1, node.to)); return }
    if (node.name === 'Entity' && text() === emptyTableEdge) { parent.append(' '); return }
    if (node.name === 'InlineCode') {
      const first = node.firstChild, last = node.lastChild
      if (first?.name === 'CodeMark' && last?.name === 'CodeMark' && first.to <= last.from) {
        const code = doc.createElement('code')
        const value = source(first.to, last.from).replace(/\\(?=\|)/g, '')
        code.className = 'folio-md-inline-code'
        code.textContent = /^ .* $/.test(value) && /[^ ]/.test(value) ? value.slice(1, -1) : value
        parent.append(code); return
      }
    }
    const tag = tags.get(node.name)
    if (tag && node.firstChild && node.lastChild) {
      const element = doc.createElement(tag)
      content(element, node, node.firstChild.to, node.lastChild.from, depth)
      parent.append(element); return
    }
    if (node.name === 'Link' || node.name === 'Autolink' || node.name === 'URL') {
      const mark = node.firstChild
      const close = node.getChildren('LinkMark')[1]
      const target = linkTarget(node)
      if (target && (node.name === 'URL' || mark && close)) {
        const element = doc.createElement('span')
        element.className = 'folio-md-link'
        element.dataset.tableLink = target
        element.title = '按住 Ctrl 或 ⌘ 点击打开链接'
        if (node.name === 'Link') content(element, node, mark!.to, close!.from, depth)
        else element.textContent = node.name === 'Autolink' ? source(mark!.to, close!.from) : text()
        parent.append(element); return
      }
    }
    parent.append(text())
  }
  content(host, cell, cell.from, cell.to, 0)
}
