import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Braces, ChevronDown, ChevronRight, ChevronUp, ChevronsDownUp, ChevronsUpDown, Copy, ListTree, Search } from 'lucide-react'
import { Button } from '../../components/ui/button'
import { notify } from '../../stores/notifications'
import { findNodes, jsonPath, parseTree, type JsonNode, type SearchScope } from './tree'
import './tree.css'

type Props = { source: string; locate?: (from: number, to: number) => void }
const rowHeight = 32

export default function JsonTree({ source, locate }: Props) {
  const parsed = useMemo(() => parseTree(source), [source])
  if ('error' in parsed) return <div className="json-error" role="alert">
    <p>{parsed.error}</p>
    {locate && <Button variant="outline" onClick={() => locate(parsed.offset ?? 0, parsed.offset ?? 0)}>{parsed.offset == null ? '查看源码' : '定位错误'}</Button>}
  </div>
  return <Tree key={source} source={source} locate={locate} {...parsed} />
}

function Tree({ source, nodes, duplicates, locate }: Props & { nodes: JsonNode[]; duplicates: number }) {
  const id = useId()
  const input = useRef<HTMLInputElement>(null)
  const viewport = useRef<HTMLDivElement>(null)
  const [query, setQuery] = useState('')
  const [scope, setScope] = useState<SearchScope>('key')
  const [exact, setExact] = useState(false)
  const [selected, setSelected] = useState<JsonNode>()
  const [expanded, setExpanded] = useState(() => new Set(nodes.filter(n => n.depth < 2 && n.count)))
  const [scroll, setScroll] = useState(0)
  const [height, setHeight] = useState(600)
  const focusOnOpen = !!locate
  const results = useMemo(() => query ? findNodes(nodes, query, scope, exact) : undefined, [nodes, query, scope, exact])
  const rows = useMemo(() => {
    if (results) return results.rows
    let hiddenBelow = Infinity
    return nodes.filter(node => {
      if (node.depth > hiddenBelow) return false
      hiddenBelow = node.count && !expanded.has(node) ? node.depth : Infinity
      return true
    })
  }, [nodes, expanded, results])
  const active = selected && rows.includes(selected) ? selected : results?.hits[0] ?? rows[0]
  const index = rows.indexOf(active)
  const hit = results?.hits.indexOf(active) ?? -1
  const path = active ? jsonPath(active) : ''
  const first = Math.max(0, Math.floor(scroll / rowHeight) - 6)
  const last = first + Math.ceil(height / rowHeight) + 12
  useLayoutEffect(() => {
    const element = viewport.current!
    if (focusOnOpen) element.focus({ preventScroll: true })
    const observer = new ResizeObserver(() => setHeight(element.clientHeight))
    observer.observe(element)
    return () => observer.disconnect()
  }, [focusOnOpen])
  useLayoutEffect(() => {
    const element = viewport.current!
    const top = Math.max(index, 0) * rowHeight
    if (top < element.scrollTop || top + rowHeight > element.scrollTop + element.clientHeight) {
      element.scrollTop = Math.max(0, top - element.clientHeight / 2)
    }
  }, [index, active])

  const moveHit = (direction: number) => {
    if (!results?.hits.length) return
    const count = results.hits.length
    setSelected(results.hits[((hit < 0 && direction < 0 ? 0 : hit) + direction + count) % count])
  }
  const toggle = (node: JsonNode) => {
    if (!node.count || results) return
    const next = new Set(expanded)
    if (next.has(node)) next.delete(node)
    else next.add(node)
    setExpanded(next)
  }
  const reveal = () => {
    const next = new Set(expanded)
    for (let node: JsonNode | undefined = active; node; node = node.parent) {
      if (node.count) next.add(node)
    }
    setExpanded(next)
    setSelected(active)
    setQuery('')
    viewport.current?.focus({ preventScroll: true })
  }
  const copy = async (text: string, label: string) => {
    try { await navigator.clipboard.writeText(text); notify.success(`已复制${label}`) }
    catch { notify.error('无法写入剪贴板，请检查浏览器权限。') }
  }
  return <section className="json-browser" aria-label="JSON 树形视图" onKeyDown={event => {
    if (event.nativeEvent.isComposing) return
    if ((event.metaKey || event.ctrlKey) && !event.shiftKey && event.key.toLowerCase() === 'f') {
      event.preventDefault(); input.current?.focus(); input.current?.select()
    } else if (event.key === 'Escape' && query) {
      event.preventDefault(); reveal()
    }
  }}>
    <div className="json-tools">
      <div className="json-search">
        <select aria-label="搜索范围" value={scope} onChange={event => { setScope(event.target.value as SearchScope); setSelected(undefined) }}>
          <option value="key">键名</option><option value="value">值</option><option value="both">键和值</option>
        </select>
        <Search size={14} aria-hidden />
        <input type="search" ref={input} aria-label="搜索 JSON" placeholder={scope === 'key' ? '搜索键名…' : scope === 'value' ? '搜索值…' : '搜索键名或值…'} value={query}
          onChange={event => { setQuery(event.target.value); setSelected(undefined) }}
          onKeyDown={event => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); moveHit(event.shiftKey ? -1 : 1) }
          }} />
        <Button aria-pressed={exact} title="完整匹配，不区分大小写" onClick={() => { setExact(!exact); setSelected(undefined) }}>完整匹配</Button>
      </div>
      {results ? <div className="json-actions">
        <span role="status">{hit < 0 && results.hits.length ? '–' : hit + 1} / {results.hits.length}</span>
        <Button size="icon" aria-label="在树中查看" title="在树中查看（Esc）" disabled={!active} onClick={reveal}><ListTree size={16} /></Button>
        <Button size="icon" aria-label="上一个匹配" title="上一个匹配（Shift+Enter）" disabled={!results.hits.length} onClick={() => moveHit(-1)}><ChevronUp size={16} /></Button>
        <Button size="icon" aria-label="下一个匹配" title="下一个匹配（Enter）" disabled={!results.hits.length} onClick={() => moveHit(1)}><ChevronDown size={16} /></Button>
      </div> : <div className="json-actions">
        <span>{nodes.length} 个节点</span>
        <Button size="icon" title="全部展开" aria-label="全部展开" onClick={() => setExpanded(new Set(nodes.filter(n => n.count)))}><ChevronsUpDown size={16} /></Button>
        <Button size="icon" title="全部折叠" aria-label="全部折叠" onClick={() => { setExpanded(new Set()); setSelected(nodes[0]) }}><ChevronsDownUp size={16} /></Button>
      </div>}
    </div>
    {duplicates > 0 && <div className="json-warning" role="status">发现 {duplicates} 处重复键，已按原文保留。重复键的路径相同。</div>}
    <div className="json-rows" role="tree" aria-label="JSON 节点" tabIndex={0} ref={viewport}
      aria-activedescendant={index >= first && index < last ? `${id}-${index}` : undefined}
      onScroll={event => setScroll(event.currentTarget.scrollTop)}
      onKeyDown={event => {
        if (!active || event.nativeEvent.isComposing) return
        switch (event.key) {
          case 'ArrowDown': setSelected(rows[index + 1] ?? active); break
          case 'ArrowUp': setSelected(rows[index - 1] ?? active); break
          case 'Home': setSelected(rows[0]); break
          case 'End': setSelected(rows.at(-1)); break
          case 'ArrowLeft':
            if (!results && expanded.has(active)) toggle(active)
            else setSelected(active.parent ?? active)
            break
          case 'ArrowRight':
            if (!results && !expanded.has(active)) toggle(active)
            else if (rows[index + 1]?.parent === active) setSelected(rows[index + 1])
            break
          case 'Enter': if (locate) locate(active.labelFrom, active.to); else toggle(active); break
          case ' ': toggle(active); break
          default: return
        }
        event.preventDefault()
      }}>
      {!rows.length && <p className="json-empty">没有匹配的节点，试试其他关键词或搜索范围。</p>}
      <div style={{ height: rows.length * rowHeight, position: 'relative' }}>
        {rows.slice(first, last).map((node, i) => {
          const position = first + i
          const open = results ? rows[position + 1]?.parent === node : expanded.has(node)
          const label = node.parent ? typeof node.key === 'number' ? `[${node.key}]` : JSON.stringify(node.key) : '$'
          return <div key={node.from} role="treeitem" id={`${id}-${position}`} aria-level={node.depth + 1}
            aria-selected={node === active} aria-expanded={node.count && !results ? open : undefined}
            className="json-row" style={{ top: position * rowHeight, height: rowHeight, paddingLeft: 8 + Math.min(node.depth, 12) * 16 }}
            onClick={() => { viewport.current?.focus({ preventScroll: true }); setSelected(node); toggle(node) }}>
            <span className="json-chevron">{node.count > 0 && !results && (open ? <ChevronDown size={14} /> : <ChevronRight size={14} />)}</span>
            <span className="json-key" title={label} data-match={results?.keys.has(node)}>{label}</span>
            {node.duplicate && <span className="json-duplicate" title="重复键">重复</span>}
            <span>:</span>
            {node.value === undefined ? <span className="json-size">{node.type === 'Object' ? `{${node.count}}` : `[${node.count}]`}</span>
              : <span className={`json-value json-${node.type}`} title={node.value} data-match={results?.values.has(node)}>{node.type === 'String' ? JSON.stringify(node.value) : node.value}</span>}
          </div>
        })}
      </div>
    </div>
    {active?.type === 'String' && active.value && (active.value.length > 24 || /[\r\n]/.test(active.value)) &&
      <details className="json-detail"><summary>查看完整字符串</summary><pre>{active.value}</pre></details>}
    {active && <footer className="json-footer">
      <code title={path}>{path}</code>
      <Button size="icon" aria-label="复制路径" title="复制 JSON 路径" onClick={() => void copy(path, '路径')}><Copy size={14} /></Button>
      <Button title="复制原始 JSON 值，包括字符串引号" onClick={() => void copy(source.slice(active.from, active.to), 'JSON 值')}>复制值</Button>
      {locate && <Button title="定位到源码（Enter）" onClick={() => locate(active.labelFrom, active.to)}><Braces size={14} />定位源码</Button>}
    </footer>}
  </section>
}
