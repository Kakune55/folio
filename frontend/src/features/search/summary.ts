const lineBreak = /\r\n|\r|\n/
const markdownPrefix = /^(?:#{1,6}(?:[ \t]+|$)|>|\[![a-z][\w-]*\]|(?:[-+*]|\d{1,9}[.)])[ \t]+)/i
const tableDivider = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?\s*$/

export function searchSummary(excerpt: string, query: string, markdown: boolean) {
  const match = query && new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu')
  const lines = excerpt.split(lineBreak)
  const clean = (value: string) => {
    let line = value.trim()
    if (!markdown) return line
    while (markdownPrefix.test(line)) line = line.replace(markdownPrefix, '').trimStart()
    if (tableDivider.test(line)) return ''
    line = line.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/(\*\*|__|`)/g, '')
    return line.replace(/(?<!\\)\|/g, ' ').replace(/[ \t]+/g, ' ').trim()
  }
  const hit = match && match.exec(excerpt)
  const text = hit ? clean(lines[excerpt.slice(0, hit.index).split(lineBreak).length - 1]) : lines.map(clean).find(Boolean) ?? ''
  const matches = match ? [...text.matchAll(new RegExp(match.source, match.flags))].map((hit) => ({ from: hit.index, to: hit.index + hit[0].length })) : []
  return { text, matches }
}
