import { syntaxTree } from '@codemirror/language'
import type { EditorState, Range } from '@codemirror/state'
import { Decoration, EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view'
import type { SyntaxNode } from '@lezer/common'
import { highlightTree, tags, type Highlighter } from '@lezer/highlight'

// 只细分语法树能确定的声明位置，普通引用仍采用语言解析器的标签。
function role(node: SyntaxNode) {
  const parent = node.parent
  if (!parent) return
  if (parent.name === 'Decorator') return 'annotation'
  if (node.name === 'VariableName' || node.name === 'PropertyName') {
    let target = parent
    while (target.name === 'MemberExpression' && target.parent) target = target.parent
    if (target.name === 'CallExpression' && target.parent?.name === 'Decorator') return 'annotation'
  }
  switch (node.name) {
    case 'VariableDefinition':
      if (parent.name === 'ParamList') return 'parameter'
      if (parent.name === 'VariableDeclaration') {
        let next = node.nextSibling
        if (next?.name === 'TypeAnnotation') next = next.nextSibling
        if (next?.name === 'Equals' && ['ArrowFunction', 'FunctionExpression'].includes(next.nextSibling?.name ?? '')) return 'function'
        if (parent.firstChild?.name === 'const') return 'constant'
      }
      break
    case 'VariableName':
      // Python 默认值表达式中的变量不是参数声明。
      if (parent.name === 'ParamList' && ['(', ',', '*', '**'].includes(node.prevSibling?.name ?? '')) return 'parameter'
      break
    case 'DefName':
    case 'BoundIdentifier':
      if (parent.name === 'Parameter') return 'parameter'
      if (parent.name === 'ConstSpec' || parent.name === 'ConstItem') return 'constant'
      break
    case 'PropertyDefinition':
      if (parent.name === 'MethodDeclaration') return 'function'
      break
    case 'PropertyName':
      if (parent.name === 'Declaration') return 'css-property'
      break
  }
}

const candidates: Highlighter = {
  style: tokenTags => {
    for (const tag of tokenTags) {
      if (tag.set.includes(tags.variableName) || tag.set.includes(tags.propertyName)) return 'identifier'
      if (tag.set.includes(tags.meta)) return 'meta'
    }
    return null
  },
}

export function contextualMarks(state: EditorState, visible: readonly { from: number; to: number }[]) {
  const tree = syntaxTree(state)
  const marks: Range<Decoration>[] = []
  // highlightTree 和 resolveInner 都能进入 Markdown 围栏中的嵌套语言。
  for (const { from, to } of visible) {
    highlightTree(tree, candidates, (start, end) => {
      const node = tree.resolveInner(start, 1)
      if (node.from !== start || node.to !== end) return
      const kind = role(node)
      if (kind) marks.push(Decoration.mark({ class: `folio-token-${kind}` }).range(start, end))
    }, from, to)
  }
  return Decoration.set(marks, true)
}

export const contextualHighlighting = [
  EditorView.theme(Object.fromEntries(['parameter', 'constant', 'function', 'annotation', 'css-property'].map(kind =>
    [`.folio-token-${kind}, .folio-token-${kind} span`, { color: `var(--syntax-${kind})` }]))),
  ViewPlugin.fromClass(class {
    decorations
    constructor(view: EditorView) { this.decorations = contextualMarks(view.state, view.visibleRanges) }
    update(update: ViewUpdate) {
      if (update.docChanged || update.viewportChanged || syntaxTree(update.startState) !== syntaxTree(update.state)) {
        this.decorations = contextualMarks(update.state, update.view.visibleRanges)
      }
    }
  }, { decorations: plugin => plugin.decorations }),
]
