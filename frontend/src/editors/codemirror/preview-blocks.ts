import { ensureSyntaxTree, syntaxTree } from '@codemirror/language'
import { EditorState, StateEffect, StateField, type Extension, type Range } from '@codemirror/state'
import { Decoration, EditorView, WidgetType, type DecorationSet } from '@codemirror/view'
import type { SyntaxNode } from '@lezer/common'
import type { EditorBridge } from '../bridge'
import { createMermaidCache, createMermaidPreview, type MermaidCache } from '../mermaid-preview'
import { tableAlignments, tableContext, tableSourceRows } from './tables'
import { TableWidget, type TableCell, type TableWidgetOptions } from './table-widget'
import { decodeMarkdownTarget } from './links'
import { externalImageURL } from '../../stores/image-trust'
import './preview-blocks.css'

type Options = TableWidgetOptions & { bridge?: EditorBridge; revealTables?: () => boolean; mermaidCache?: MermaidCache }
const composition = StateEffect.define<boolean>()
const MAX_PARSE = 100000, MAX_NODES = 4000, MAX_TABLE = 20000
const widgetLives = new WeakMap<HTMLElement, { destroy: () => void; render?: (source: string) => void }>()

function externalImagePlaceholder(url: URL, loads: NonNullable<EditorBridge['externalImages']>) {
  const row = document.createElement('div'), label = document.createElement('span')
  row.className = 'folio-external-image'
  label.className = 'folio-preview-status'
  // Lucide Image，预览 widget 内不挂载 React 树。
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  for (const [key, value] of Object.entries({ width: '16', height: '16', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) svg.setAttribute(key, value)
  for (const [tag, attrs] of [['rect', { width: '18', height: '18', x: '3', y: '3', rx: '2' }], ['circle', { cx: '9', cy: '9', r: '2' }], ['path', { d: 'm21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21' }]] as const) {
    const node = document.createElementNS(ns, tag)
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value)
    svg.append(node)
  }
  label.append(svg, url.host)
  row.append(label)
  for (const [text, click] of [['加载', () => loads.load(url)], ['始终信任此域名', () => loads.trust(url)]] as const) {
    const button = document.createElement('button')
    button.type = 'button'; button.className = 'button button-outline'; button.textContent = text
    button.addEventListener('mousedown', event => event.preventDefault())
    button.addEventListener('click', click)
    row.append(button)
  }
  return row
}

class ResourceWidget extends WidgetType {
  readonly kind: 'image' | 'mermaid'
  readonly source: string
  readonly label: string
  readonly options: Options
  constructor(kind: 'image' | 'mermaid', source: string, label: string, options: Options) {
    super(); this.kind = kind; this.source = source; this.label = label; this.options = options
  }
  eq(other: ResourceWidget) { return this.kind === other.kind && this.source === other.source && this.label === other.label && this.options === other.options }
  get estimatedHeight() { return this.kind === 'mermaid' ? 180 : 160 }
  toDOM(view: EditorView) {
    const root = document.createElement('div')
    root.className = `folio-preview-${this.kind}`
    let active = true
    const measure = () => { if (active) view.requestMeasure() }
    const observer = new MutationObserver(measure)
    observer.observe(root, { childList: true, subtree: true, attributes: true, characterData: true })
    const resize = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure)
    resize?.observe(root)
    if (this.kind === 'mermaid') {
      const preview = createMermaidPreview(root, this.options.mermaidCache)
      const render = (source: string) => {
        const oldImage = root.querySelector('img')
        const host = preview.render('mermaid', source)!
        if (oldImage && host.dataset.state !== 'ready') {
          const status = document.createElement('span')
          status.className = 'mermaid-status'; status.textContent = '图表待更新（显示上次结果）'
          host.replaceChildren(oldImage, status)
          host.dataset.state = 'pending'; host.setAttribute('aria-busy', 'true')
        }
        root.replaceChildren(host)
      }
      render(this.source)
      widgetLives.set(root, { render, destroy: () => { active = false; observer.disconnect(); resize?.disconnect(); preview.destroy() } })
    } else {
      const status = document.createElement('span')
      status.className = 'folio-preview-status'
      const bridge = this.options.bridge, external = externalImageURL(this.source), loads = bridge?.externalImages
      let unsubscribe: (() => void) | undefined, disposeImage: (() => void) | undefined
      const urlForImage = () => {
        if (!bridge) throw new Error('图片预览需要资源桥接，源码已保留。')
        if (external && loads?.allowed(external)) return external.href
        if (/^[a-z][a-z\d+.-]*:|^\/\//i.test(this.source.trim())) throw new Error('不支持外部图片地址，源码已保留。')
        // URL 的授权与工作区边界由 bridge 处理，绝不回退到 Markdown href。
        const url = bridge.imageURL(this.source)
        if (!url) throw new Error('图片地址不可用，源码已保留。')
        return url
      }
      const renderImage = () => {
        const url = urlForImage()
        const image = document.createElement('img'), trigger = document.createElement('button'), retry = document.createElement('button')
        trigger.type = 'button'; trigger.className = 'image-open'; trigger.disabled = true
        trigger.setAttribute('aria-label', `放大图片：${this.label || '图片'}`)
        retry.type = 'button'; retry.className = 'button button-outline'; retry.textContent = '重试图片'; retry.hidden = true
        image.alt = this.label
        if (external) { image.referrerPolicy = 'no-referrer'; image.loading = 'lazy'; image.decoding = 'async' }
        status.setAttribute('role', 'status'); status.textContent = '正在加载图片…'
        image.onload = () => {
          if (!active) return
          image.hidden = false; trigger.disabled = !this.options.bridge?.previewImage; retry.hidden = true
          status.setAttribute('role', 'status'); status.textContent = `${image.naturalWidth} × ${image.naturalHeight} 像素`
          measure()
        }
        const fail = (message: string) => {
          if (!active) return
          image.hidden = true; trigger.disabled = true; retry.hidden = false
          status.setAttribute('role', 'alert'); status.textContent = message; measure()
        }
        image.onerror = () => fail('图片加载失败，源码已保留；可重试或检查文件地址。')
        const load = () => {
          if (!active) return
          retry.hidden = true; trigger.disabled = true
          status.setAttribute('role', 'status'); status.textContent = '正在加载图片…'
          try {
            image.hidden = false
            image.src = urlForImage()
          } catch (error) { fail(error instanceof Error ? error.message : '图片预览失败，请检查源码。') }
        }
        trigger.addEventListener('mousedown', event => event.preventDefault())
        retry.addEventListener('mousedown', event => event.preventDefault())
        retry.addEventListener('click', load)
        trigger.addEventListener('click', event => {
          event.preventDefault()
          if (!active) return
          if (view.composing || view.compositionStarted) { this.options.onBlocked?.('请先确认或取消输入法候选，再放大图片。'); return }
          if (event.ctrlKey || event.metaKey) bridge?.openLink(external?.href ?? this.source)
          else bridge?.previewImage?.(this.source, this.label, external)
        })
        trigger.append(image); root.replaceChildren(trigger, retry, status); image.src = url
        disposeImage = () => { image.onload = null; image.onerror = null; image.removeAttribute('src') }
      }
      if (external && loads) {
        let allowed: boolean | undefined
        const refresh = () => {
          const next = loads.allowed(external)
          if (allowed === next) return
          allowed = next
          disposeImage?.(); disposeImage = undefined
          if (next) renderImage()
          else root.replaceChildren(externalImagePlaceholder(external, loads))
        }
        unsubscribe = loads.subscribe(refresh)
        refresh()
      } else {
        try { renderImage() }
        catch (error) {
          status.textContent = error instanceof Error ? error.message : '图片预览失败，源码已保留。'
          root.append(status)
        }
      }
      widgetLives.set(root, { destroy: () => { active = false; unsubscribe?.(); disposeImage?.(); observer.disconnect(); resize?.disconnect() } })
    }
    return root
  }
  updateDOM(dom: HTMLElement, _view: EditorView, previous: ResourceWidget) {
    if (this.kind !== 'mermaid' || previous.kind !== 'mermaid' || this.options !== previous.options) return false
    const life = widgetLives.get(dom)
    if (!life?.render) return false
    life.render(this.source)
    return true
  }
  destroy(dom: HTMLElement) { widgetLives.get(dom)?.destroy(); widgetLives.delete(dom) }
}

function tableRows(state: EditorState, node: SyntaxNode): TableCell[][] | undefined {
  if (node.to - node.from > MAX_TABLE) return
  const rows = tableSourceRows(state, node.from)
  const syntaxRows = node.getChildren('TableHeader').concat(node.getChildren('TableRow'))
  return rows?.map((row, i) => {
    const syntax = new Map(syntaxRows[i].getChildren('TableCell').map(cell => [cell.from, cell]))
    return row.map(cell => ({ ...cell, node: cell.text ? syntax.get(cell.from) : undefined }))
  })
}

function blocks(state: EditorState, options: Options): DecorationSet {
  const upto = Math.min(state.doc.length, MAX_PARSE)
  const tree = ensureSyntaxTree(state, upto, 5) ?? syntaxTree(state)
  const ranges: Range<Decoration>[] = []
  const tableSpacers = new Set<number>()
  const takeTableSpacer = (number: number) => {
    if (number < 1 || number > state.doc.lines || tableSpacers.has(number)) return
    const line = state.doc.line(number)
    if (!/^[\t ]*$/.test(line.text) || state.selection.ranges.some(range => range.from <= line.to && range.to >= line.from)) return
    tableSpacers.add(number)
    return line
  }
  let count = 0
  tree.iterate({ to: upto, enter(ref) {
    if (++count > MAX_NODES || (ref.name !== 'Document' && ref.to > upto)) return false
    const node = ref.node
    if (node.name === 'Table') {
      if (node.parent?.name !== 'Document') return false
      if (options.revealTables?.()) return false
      const rows = tableRows(state, node)
      const selected = state.selection.ranges.some(range => !range.empty && range.from <= node.to && range.to >= node.from && !(state.selection.ranges.length === 1 && tableContext(state)))
      if (rows && !selected) {
        // 表格控件占用段落间隔。将非活动空行纳入块替换，让 CM 同时更新正文和行号；相邻表格共用的空行只替换一次。
        const before = takeTableSpacer(state.doc.lineAt(node.from).number - 1)
        const after = takeTableSpacer(state.doc.lineAt(node.to).number + 1)
        ranges.push(Decoration.replace({ block: true, widget: new TableWidget(rows, state.sliceDoc(node.from, node.to), options, tableAlignments(state, node.from) ?? [], state.doc) }).range(before?.from ?? node.from, after?.to ?? node.to))
      }
      return false
    }
    if (node.name === 'FencedCode') {
      if (node.parent?.name !== 'Document') return false
      const language = node.getChild('CodeInfo'), code = node.getChild('CodeText')
      if (language && state.sliceDoc(language.from, language.to).trim().toLowerCase() === 'mermaid') {
        ranges.push(Decoration.widget({ block: true, side: 1, widget: new ResourceWidget('mermaid', code ? state.sliceDoc(code.from, code.to) : '', '', options) }).range(state.doc.lineAt(node.to).to))
      }
      return false
    }
    if (node.name === 'Image') {
      const url = node.getChild('URL')
      if (url) {
        const closing = node.getChildren('LinkMark').find(mark => state.sliceDoc(mark.from, mark.to) === ']')
        const alt = state.sliceDoc(node.from + 2, closing?.from ?? node.from + 2).replace(/\\([\\[\]])/g, '$1')
        ranges.push(Decoration.widget({ block: true, side: 1, widget: new ResourceWidget('image', decodeMarkdownTarget(state.sliceDoc(url.from, url.to)), alt, options) }).range(state.doc.lineAt(node.to).to))
      }
      return false
    }
  } })
  return Decoration.set(ranges, true)
}

export function markdownPreviewBlocks(options: Options): Extension {
  const previewOptions = { ...options, mermaidCache: options.mermaidCache ?? createMermaidCache() }
  const field = StateField.define<{ decorations: DecorationSet; composing: boolean }>({
    create: state => ({ decorations: blocks(state, previewOptions), composing: false }),
    update(value, transaction) {
      let composing = value.composing
      for (const effect of transaction.effects) if (effect.is(composition)) composing = effect.value
      if (composing) return { composing, decorations: value.decorations.map(transaction.changes) }
      if (transaction.docChanged || transaction.selection || transaction.effects.length || composing !== value.composing || syntaxTree(transaction.state) !== syntaxTree(transaction.startState)) return { composing, decorations: blocks(transaction.state, previewOptions) }
      return value
    },
    provide: field => EditorView.decorations.from(field, value => value.decorations),
  })
  return [field, EditorView.domEventHandlers({
    compositionstart: (_event, view) => { view.dispatch({ effects: composition.of(true) }) },
    compositionend: (_event, view) => { view.dispatch({ effects: composition.of(false) }) },
  })]
}
