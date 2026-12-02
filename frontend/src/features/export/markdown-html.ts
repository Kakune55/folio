import { GFM, parser } from '@lezer/markdown'
import { classHighlighter, highlightTree } from '@lezer/highlight'
import createDOMPurify from 'dompurify'
import { decodeHTML } from 'entities'
import { Marked, Renderer, type MarkedToken, type Token, type Tokens } from 'marked'
import { codeLanguage } from '../../editors/codemirror/code-languages'
import { alertLabel, githubAlertType } from '../../editors/codemirror/github-alerts'
import { createMathRenderer } from '../../editors/codemirror/math-preview'
import { mathMarkdown } from '../../editors/codemirror/math-syntax'
import { renderMermaidSVG } from '../../editors/mermaid-preview'
import { exportImageEmbedder, loadExportImage, type ImageLoader } from './export-images'
import css from './export.css?raw'

const mathParser = parser.configure([GFM, mathMarkdown])
const escape = (text: string) => text.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!)
const attribute = (key: string, text: string | null | undefined) => text ? ` ${key}="${escape(decodeHTML(text))}"` : ''
const is = <T extends MarkedToken['type']>(token: Token, type: T): token is Extract<MarkedToken, { type: T }> => token.type === type

function safeURL(raw: string, image = false) {
  const href = decodeHTML(raw).trim()
  // 拒绝浏览器在协议解析时会忽略或归一化的控制字符及反斜杠。
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\\]/.test(href)) return
  const scheme = /^[a-z][a-z\d+.-]*:/i.exec(href)?.[0].toLowerCase()
  if (scheme && !['https:', 'http:', ...(image ? [] : ['mailto:', 'tel:'])].includes(scheme)) return
  return href
}

function inlineLabel(tokens: Token[]): string {
  return tokens.map(token => {
    if (token.type === 'html') return ''
    if (token.type === 'br') return ' '
    if ('tokens' in token && token.tokens?.length) return inlineLabel(token.tokens)
    return 'text' in token ? (token.type === 'codespan' || token.type === 'folioMath' ? token.text : decodeHTML(token.text)) : ''
  }).join('')
}

// 公式范围来自实时预览的 Lezer 语法；只在导出的临时副本中使用占位符。
function markMath(source: string) {
  let prefix: string
  do { prefix = `\uE000folio-math-${Math.random().toString(36).slice(2)}-` } while (source.includes(prefix))
  const formulas: { text: string; display: boolean; raw: string; from: number; to: number; html?: string }[] = []
  mathParser.parse(source).iterate({ enter(ref) {
    if (['Table', 'FencedCode', 'CodeBlock', 'InlineCode', 'HTMLBlock', 'HTMLTag'].includes(ref.name)) return false
    if (ref.name !== 'InlineMath' && ref.name !== 'MathBlock') return
    const [open, close] = ref.node.getChildren('MathMark')
    if (open && close) formulas.push({ text: source.slice(open.to, close.from).trim(), display: ref.name === 'MathBlock', raw: source.slice(ref.from, ref.to), from: ref.from, to: ref.to })
    return false
  } })
  let from = 0
  const parts = formulas.map(({ from: start, to, display }, i) => {
    const marker = `${prefix}${i}\uE001`, part = source.slice(from, start) + (display ? `\n\n${marker}\n\n` : marker)
    from = to
    return part
  })
  return { prefix, formulas, markdown: parts.join('') + source.slice(from) }
}

async function highlight(code: Tokens.Code) {
  const { description } = codeLanguage(code.lang ?? '')
  if (!description || code.text.length > 50000) return
  try {
    const { language } = await description.load()
    const parts: string[] = []
    let pos = 0
    highlightTree(language.parser.parse(code.text), classHighlighter, (from, to, classes) => {
      parts.push(escape(code.text.slice(pos, from)), `<span class="${escape(classes)}">${escape(code.text.slice(from, to))}</span>`)
      pos = to
    })
    return parts.join('') + escape(code.text.slice(pos))
  } catch { /* 高亮失败仍输出完整代码。 */ }
}

const renderExportMermaid = (source: string) => renderMermaidSVG(`folio-export-${crypto.randomUUID()}`, source, 'default')

function cleanDiagram(svg: string | undefined) {
  if (!svg || svg.length > 512 * 1024) return
  // 实时预览以图片隔离；导出内联前额外按 SVG 白名单清理，引用仅允许同文档 ID。
  const sanitizer = createDOMPurify(window)
  sanitizer.addHook('uponSanitizeAttribute', (_node, attribute) => {
    if (['href', 'xlink:href'].includes(attribute.attrName) && !/^#[\w:.-]+$/.test(attribute.attrValue)) attribute.keepAttr = false
  })
  const cleaned = sanitizer.sanitize(svg, {
    USE_PROFILES: { svg: true, svgFilters: true }, ADD_TAGS: ['style'],
    FORBID_TAGS: ['a', 'image', 'foreignObject', 'feImage'], FORBID_ATTR: ['src'],
  })
  if (/^<svg\b/.test(cleaned)) return cleaned
}

type Options = { loadImage?: ImageLoader; renderMermaid?: (source: string) => Promise<string | undefined> }

export async function markdownHTML(path: string, source: string, options: Options = {}) {
  const { prefix, formulas, markdown } = markMath(source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n'))
  const renderMath = createMathRenderer('mathml')
  const image = exportImageEmbedder(path, options.loadImage ?? loadExportImage)
  const embedded = new WeakMap<Token, string>(), blocks = new WeakMap<Token, string>(), diagrams = new WeakMap<Token, string>()
  const alerts = new WeakMap<Tokens.Blockquote, string>(), warnings = new Set<string>()
  const marked = new Marked({ gfm: true, extensions: [{
    name: 'folioMath', level: 'inline',
    start: src => src.indexOf(prefix),
    tokenizer(src) {
      if (!src.startsWith(prefix)) return
      const match = /^(\d+)\uE001/.exec(src.slice(prefix.length))
      const formula = match && formulas[Number(match[1])]
      if (formula) return { type: 'folioMath', raw: prefix + match[0], text: formula.text, formula }
    },
    renderer({ formula }) { return formula.html ?? escape(formula.raw) },
  }], renderer: {
    // 原始 HTML 不进入输出；其他内容只经固定标签及对应的文本、属性编码写入。
    html: () => '',
    text(token) { return 'tokens' in token && token.tokens ? this.parser.parseInline(token.tokens) : escape(decodeHTML(token.text)) },
    link({ href, title, tokens }) {
      const label = this.parser.parseInline(tokens), url = safeURL(href)
      return url === undefined ? label : `<a href="${escape(url)}"${attribute('title', title)}>${label}</a>`
    },
    image(token) {
      const label = inlineLabel(token.tokens ?? []), url = embedded.get(token) ?? safeURL(token.href, true)
      return !url ? escape(label) : `<img src="${escape(url)}" alt="${escape(label)}"${attribute('title', token.title)}>`
    },
    listitem({ task, checked, tokens, loose }) {
      const body = this.parser.parse(tokens, loose)
      if (!task) return `<li>${body}</li>\n`
      const checkbox = `<input type="checkbox" disabled${checked ? ' checked' : ''}> `
      return `<li class="task">${body.startsWith('<p>') ? '<p>' + checkbox + body.slice(3) : checkbox + body}</li>\n`
    },
    blockquote(token) {
      const type = alerts.get(token), body = this.parser.parse(token.tokens)
      return type ? `<blockquote class="alert alert-${type.toLowerCase()}"><p class="alert-title">${alertLabel(type as Parameters<typeof alertLabel>[0])}</p>${body}</blockquote>\n` : `<blockquote>${body}</blockquote>\n`
    },
    table(token) { return `<div class="table-scroll">${Renderer.prototype.table.call(this, token)}</div>\n` },
    code(token) {
      const diagram = diagrams.get(token)
      if (diagram) return `<figure class="diagram" aria-label="Mermaid 图表">${diagram}</figure>\n`
      const lang = (token.lang ?? '').trim().split(/\s+/, 1)[0]
      return `<pre><code${lang ? ` class="language-${escape(lang)}"` : ''}>${blocks.get(token) ?? escape(token.text)}\n</code></pre>\n`
    },
  } })
  const tokens = marked.lexer(markdown)
  const top = new Set(tokens), pending: Token[] = []
  for (const token of tokens) {
    if (!is(token, 'blockquote')) continue
    const type = githubAlertType(token.raw.split('\n', 1)[0].replace(/^ {0,3}>/, ''))
    const first = token.tokens[0], inline = first && 'tokens' in first ? first.tokens : undefined, marker = inline?.[0]
    if (!type || !inline || !marker?.raw.startsWith(`[!${type}]`)) continue
    if (marker.type === 'text') {
      marker.text = marker.text.slice(type.length + 3).replace(/^[ \t]*(?:\n|$)/, '')
      if (!marker.text) inline.shift()
    } else if (marker.raw === `[!${type}]`) inline.shift()
    else continue
    if (!inline.length && first.type === 'paragraph') token.tokens.shift()
    alerts.set(token, type)
  }
  let h1: Tokens.Heading | undefined
  marked.walkTokens(tokens, token => {
    if (['image', 'code'].includes(token.type)) pending.push(token)
    if (!h1 && is(token, 'heading') && token.depth === 1) h1 = token
  })
  for (const [i, formula] of formulas.entries()) {
    try {
      if (i >= 256) throw new Error('公式过多')
      const html = await renderMath.render(formula.text, formula.display)
      formula.html = formula.display ? `<span class="math-display">${html}</span>` : html
    } catch { warnings.add('部分公式未渲染，已保留源码。') }
  }
  let chartCount = 0
  for (const token of pending) {
    if (is(token, 'image')) {
      const url = safeURL(token.href, true)
      if (!url || /^(?:https?:|\/\/)/i.test(url)) continue
      const data = await image(url)
      if (data) embedded.set(token, data)
      else warnings.add('部分图片未嵌入，已保留原链接。')
    } else if (is(token, 'code')) {
      if (top.has(token) && token.lang?.trim().toLowerCase() === 'mermaid') {
        let svg: string | undefined
        try {
          if (++chartCount <= 16) svg = cleanDiagram(await (options.renderMermaid ?? renderExportMermaid)(token.text))
        } catch { /* 单个图表失败不阻断导出。 */ }
        if (svg) diagrams.set(token, svg)
        else warnings.add('部分 Mermaid 图表未渲染，已保留代码。')
      } else {
        const html = await highlight(token)
        if (html) blocks.set(token, html)
      }
    }
  }
  const title = (h1 && inlineLabel(h1.tokens).trim()) || path.split('/').at(-1) || path
  const warning = warnings.size ? `<p class="export-warning">${[...warnings].join('')}</p>` : ''
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: http: https:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>${escape(title)}</title><style>${css}</style></head>
<body><main>${marked.parser(tokens)}</main>${warning}</body></html>`
}
