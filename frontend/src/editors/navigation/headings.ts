import { markdownLanguage } from '@codemirror/lang-markdown'

export function sourceHeadings(source: string) {
  const headings: { from: number; level: number; text: string }[] = []
  markdownLanguage.parser.parse(source).iterate({ enter(node) {
    const match = /^(?:ATX|Setext)Heading([1-6])$/.exec(node.name)
    if (!match) return
    const text = source.slice(node.from, node.to).replace(/^#{1,6}\s+/, '').replace(/\s+#+\s*$/, '').replace(/\n[=-]+\s*$/, '').trim()
    headings.push({ from: node.from, level: Number(match[1]), text })
  } })
  return headings
}

export function headingAnchor(source: string, fragment: string) {
  let target: string
  try { target = decodeURIComponent(fragment).normalize('NFC').toLowerCase() }
  catch { return undefined }
  const used = new Set<string>()
  for (const { from, text } of sourceHeadings(source)) {
    const base = text.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}_\s-]/gu, '').replace(/\s/g, '-')
    if (!base) continue
    let slug = base, n = 0
    while (used.has(slug)) slug = `${base}-${++n}`
    if (target === slug) return from
    used.add(slug)
  }
}
