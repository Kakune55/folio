import { syntaxTree } from '@codemirror/language'
import { Prec, type Range } from '@codemirror/state'
import { Decoration, EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view'
import { headingAnchor } from '../navigation/headings'
import { markdownLinkAt, markdownLinkTarget, markdownReferences } from './links'

const linkMark = Decoration.mark({ class: 'folio-link-gesture' })

function linkMarks(view: EditorView) {
  const { state } = view
  const tree = syntaxTree(state)
  const marks: Range<Decoration>[] = []
  let references: ReturnType<typeof markdownReferences> | undefined
  for (const { from, to } of view.visibleRanges) {
    tree.iterate({ from, to, enter(ref) {
      if (['InlineCode', 'CodeBlock', 'FencedCode', 'LinkReference', 'InlineMath', 'MathBlock'].includes(ref.name)) return false
      if (!['Link', 'Image', 'Autolink', 'URL'].includes(ref.name)) return
      const node = ref.node
      if (node.from < from || node.to > to) {
        // 预览隐藏标记时，同一链接可能横跨多个可见范围。
        if (node.from >= to || node.to <= from) return false
      }
      if (['Link', 'Image'].includes(node.name) && node.getChildren('LinkMark').length === 2) references ??= markdownReferences(state)
      if (markdownLinkTarget(state, node, references)) marks.push(linkMark.range(Math.max(node.from, from), Math.min(node.to, to)))
      return false
    } })
  }
  return Decoration.set(marks, true)
}

export function followMarkdownLink(view: EditorView, href: string, openLink: (href: string) => void) {
  if (!href.startsWith('#')) { openLink(href); return }
  const from = headingAnchor(view.state.doc.toString(), href.slice(1))
  if (from !== undefined) view.dispatch({ effects: EditorView.scrollIntoView(from, { y: 'start' }) })
}

export function markdownLinkGestures(openLink: (href: string) => void) {
  return [Prec.high(EditorView.domEventHandlers({
    mousedown(event, view) {
      if (event.button !== 0 || !(event.ctrlKey || event.metaKey)) return false
      const position = view.posAtCoords({ x: event.clientX, y: event.clientY })
      const href = position === null ? undefined : markdownLinkAt(view.state.doc.toString(), position)
      if (!href) return false
      event.preventDefault()
      followMarkdownLink(view, href, openLink)
      return true
    },
  })), ViewPlugin.fromClass(class {
    decorations
    readonly document
    readonly view: EditorView
    constructor(view: EditorView) {
      this.view = view
      this.decorations = linkMarks(view)
      this.document = view.dom.ownerDocument
      this.document.addEventListener('keydown', this.modifier, true)
      this.document.addEventListener('keyup', this.modifier, true)
      this.document.defaultView?.addEventListener('blur', this.clear)
      view.scrollDOM.addEventListener('pointermove', this.modifier)
    }
    modifier = (event: KeyboardEvent | PointerEvent) => { this.view.scrollDOM.classList.toggle('folio-link-modifier', event.ctrlKey || event.metaKey) }
    clear = () => { this.view.scrollDOM.classList.remove('folio-link-modifier') }
    update(update: ViewUpdate) {
      if (update.docChanged || update.viewportChanged || syntaxTree(update.state) !== syntaxTree(update.startState)) this.decorations = linkMarks(update.view)
    }
    destroy() {
      this.clear()
      this.document.removeEventListener('keydown', this.modifier, true)
      this.document.removeEventListener('keyup', this.modifier, true)
      this.document.defaultView?.removeEventListener('blur', this.clear)
      this.view.scrollDOM.removeEventListener('pointermove', this.modifier)
    }
  }, { decorations: plugin => plugin.decorations })]
}
