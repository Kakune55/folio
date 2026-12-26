import { jsonLanguage } from '@codemirror/lang-json'
import type { SyntaxNode } from '@lezer/common'

export type JsonNode = {
  parent?: JsonNode
  depth: number
  key: string | number
  type: string
  from: number
  to: number
  labelFrom: number
  value?: string
  count: number
  duplicate?: boolean
}
export type SearchScope = 'key' | 'value' | 'both'
type Parsed = { nodes: JsonNode[]; duplicates: number } | { error: string; offset?: number }

// 只从语法树取范围，不把文档转换成 JS 对象再渲染。重复键和数字字面量均保留。
export function parseTree(source: string): Parsed {
  if (source.length > 1_000_000) return { error: '文件超过树形视图的 100 万字符上限，请查看源码。' }
  const start = source.startsWith('\uFEFF') ? 1 : 0
  const input = source.slice(start)
  try {
    JSON.parse(input)
  } catch (problem) {
    const position = /position (\d+)/.exec(String(problem))
    let at = position ? Math.min(input.length, Number(position[1])) : input.length
    if (!position) {
      const cursor = jsonLanguage.parser.parse(input).cursor()
      do {
        if (cursor.type.isError) { at = cursor.from; break }
      } while (cursor.next())
    }
    const offset = start + at
    const lines = source.slice(0, offset).split(/\r\n?|\n/)
    return { error: `JSON 格式错误，请检查第 ${lines.length} 行第 ${lines.at(-1)!.length + 1} 列附近的源码。`, offset }
  }
  const nodes: JsonNode[] = []
  let duplicates = 0
  function visit(syntax: SyntaxNode, key: string | number, parent?: JsonNode, labelFrom = syntax.from) {
    const depth = parent ? parent.depth + 1 : 0
    if (depth > 128 || nodes.length >= 50_000) throw new RangeError()
    const node: JsonNode = {
      parent, depth, key, type: syntax.name, from: syntax.from + start, to: syntax.to + start,
      labelFrom: labelFrom + start, count: 0,
    }
    nodes.push(node)
    if (syntax.name !== 'Object' && syntax.name !== 'Array') {
      const raw = source.slice(node.from, node.to)
      node.value = syntax.name === 'String' ? JSON.parse(raw) : raw
      return node
    }
    const seen = new Map<string, JsonNode>()
    for (let item = syntax.firstChild; item; item = item.nextSibling) {
      if (item.name === 'Property') {
        const label = item.firstChild!
        const name: string = JSON.parse(input.slice(label.from, label.to))
        const child = visit(item.lastChild!, name, node, label.from)
        const previous = seen.get(name)
        if (previous) {
          previous.duplicate = child.duplicate = true
          duplicates++
        }
        seen.set(name, child)
      } else if (['[', ']', '{', '}', ','].includes(item.name)) continue
      else visit(item, node.count, node)
      node.count++
    }
    return node
  }
  try {
    visit(jsonLanguage.parser.parse(input).topNode.firstChild!, '$')
    return { nodes, duplicates }
  } catch (problem) {
    return { error: problem instanceof RangeError ? '超过树形视图的 5 万节点或 128 层嵌套上限，请查看源码。' : '无法解析 JSON，请查看源码。' }
  }
}

export function jsonPath(node: JsonNode): string {
  const parts = []
  for (let item = node; item.parent; item = item.parent) {
    const key = item.key
    parts.push(typeof key === 'number' ? `[${key}]` : /^[a-zA-Z_$][\w$]*$/.test(key) ? `.${key}` : `[${JSON.stringify(key)}]`)
  }
  return '$' + parts.reverse().join('')
}

export function findNodes(nodes: JsonNode[], query: string, scope: SearchScope, exact: boolean) {
  const needle = query.toLowerCase()
  const matches = (text: string) => exact ? text.toLowerCase() === needle : text.toLowerCase().includes(needle)
  const hits: JsonNode[] = []
  const keys = new Set<JsonNode>()
  const values = new Set<JsonNode>()
  const visible = new Set<JsonNode>()
  for (const node of nodes) {
    const keyMatch = scope !== 'value' && node.parent && typeof node.key === 'string' && matches(node.key)
    const valueMatch = scope !== 'key' && node.value !== undefined && matches(node.value)
    if (!keyMatch && !valueMatch) continue
    if (keyMatch) keys.add(node)
    if (valueMatch) values.add(node)
    hits.push(node)
    for (let current: JsonNode | undefined = node; current && !visible.has(current); current = current.parent) visible.add(current)
  }
  return { hits, keys, values, rows: nodes.filter(node => visible.has(node)) }
}
