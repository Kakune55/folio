import { lineDiff, type DiffLine } from './line-diff'

export type DiffSource = { before: string; after: string; beforeStart?: number; afterStart?: number } | { rows: DiffLine[] }
type Ending = 'CRLF' | 'CR' | 'LF' | 'EOF'
export type DisplayLine = DiffLine & { ending?: Ending; highlight?: [number, number] }
export type DiffPart = { kind: 'lines' | 'fold'; start: number; end: number }

export function diffParts(rows: DiffLine[], context: number): DiffPart[] {
  const parts: DiffPart[] = []
  const add = (kind: DiffPart['kind'], start: number, end: number) => {
    if (start >= end) return
    const previous = parts.at(-1)
    if (previous?.kind === kind && previous.end === start) previous.end = end
    else parts.push({ kind, start, end })
  }
  for (let start = 0; start < rows.length;) {
    if (rows[start].kind !== 'equal') { add('lines', start, ++start); continue }
    let end = start + 1
    while (end < rows.length && rows[end].kind === 'equal') end++
    if (context > 0) {
      const left = start === 0 ? start : Math.min(start + context, end)
      const right = end === rows.length ? end : Math.max(left, end - context)
      add('lines', start, left)
      add('fold', left, right)
      add('lines', right, end)
    }
    start = end
  }
  return parts
}

export function inlineRanges(before: string, after: string) {
  if (before === after || before.length + after.length > 4000) return
  const a = Array.from(before), b = Array.from(after)
  let left = 0, rightA = a.length, rightB = b.length, offset = 0
  while (left < rightA && left < rightB && a[left] === b[left]) offset += a[left++].length
  let suffix = 0
  while (rightA > left && rightB > left && a[rightA - 1] === b[rightB - 1]) {
    suffix += a[--rightA].length
    rightB--
  }
  return { before: [offset, before.length - suffix], after: [offset, after.length - suffix] } as const
}

function ending(text: string): Ending {
  return text.endsWith('\r\n') ? 'CRLF' : text.endsWith('\r') ? 'CR' : text.endsWith('\n') ? 'LF' : 'EOF'
}

function overTextBudget(before: string, after: string) {
  if (before.length + after.length > 2_000_000) return true
  let lines = 0
  for (const text of [before, after]) for (const _ of text.matchAll(/\r\n|\r|\n/g)) if (++lines > 50_000) return true
  return false
}

function newlineStyle(text: string) {
  let style: string | undefined
  for (const [separator] of text.matchAll(/\r\n|\r|\n/g)) {
    if (style !== undefined && style !== separator) return
    style = separator
  }
  return style
}

export function prepareDiff(source: DiffSource, context: number) {
  const text = 'before' in source ? source : undefined
  const original = 'rows' in source ? source.rows : undefined
  const omitted = !!text && text.before !== text.after && overTextBudget(text.before, text.after)
  const diff = text && !omitted && text.before !== text.after ? lineDiff(text.before, text.after) : undefined
  const input = original ?? diff?.rows ?? []
  const inserted = diff?.inserted ?? input.filter(row => row.kind === 'insert').length
  const deleted = diff?.deleted ?? input.filter(row => row.kind === 'delete').length
  const parts = diffParts(input, context)
  const oldStyle = diff && newlineStyle(text!.before), newStyle = diff && newlineStyle(text!.after)
  const styleChanged = !!oldStyle && !!newStyle && oldStyle !== newStyle
  // 上下文按需进入 DOM；整个视图仍限制可展开的行数与字符数。
  let remaining = 2000, characters = 200_000, limited = omitted || !!diff?.limited
  const rows: DisplayLine[] = [], visible: DiffPart[] = []
  const append = (part: DiffPart) => {
    const start = rows.length
    for (let i = part.start; i < part.end; i++) {
      if (!remaining || !characters) { limited = true; break }
      const row = input[i], code = row.text.replace(/(?:\r\n|\r|\n)$/, '')
      // 先用完整行的换行符，截断的字符不会被误判为无换行。
      const item: DisplayLine = { ...row, text: code.slice(0, characters) }
      if (styleChanged && row.kind !== 'equal' && code.length !== row.text.length) item.ending = ending(row.text)
      if (text) {
        if (item.before !== undefined) item.before += (text.beforeStart ?? 1) - 1
        if (item.after !== undefined) item.after += (text.afterStart ?? 1) - 1
      }
      rows.push(item)
      remaining--
      characters -= item.text.length
      if (item.text.length < code.length) limited = true
    }
    if (rows.length > start) visible.push({ kind: part.kind, start, end: rows.length })
  }
  // 先保留可见改动和上下文，避免文件开头的大段折叠行挤掉后面的改动。
  const positions = new Map<DiffPart, DiffPart>()
  for (const kind of ['lines', 'fold']) {
    for (const part of parts) {
      if (part.kind !== kind) continue
      const count = visible.length
      append(part)
      if (visible.length > count) positions.set(part, visible.at(-1)!)
    }
  }
  const ordered = parts.flatMap(part => {
    const shown = positions.get(part)
    return shown ? [shown] : []
  })
  if (text && text.before && text.after && (ending(text.before) === 'EOF') !== (ending(text.after) === 'EOF')) {
    const lastBefore = input.findLast(row => row.before !== undefined)?.before
    const lastAfter = input.findLast(row => row.after !== undefined)?.after
    for (const [part, shown] of positions) for (let index = shown.start; index < shown.end; index++) {
      const row = input[part.start + index - shown.start]
      if (row.kind !== 'equal' && (row.before === lastBefore && row.before !== undefined || row.after === lastAfter && row.after !== undefined)) rows[index].ending = ending(row.text)
    }
  }
  let inlineBudget = 100_000
  for (const [part, shown] of positions) {
    if (part.kind === 'fold') continue
    let removes: number[] = [], adds: number[] = []
    const flush = () => {
      for (let i = 0; i < Math.min(removes.length, adds.length); i++) {
        const a = removes[i], b = adds[i]
        if (text) {
          const before = ending(input[part.start + a - shown.start].text), after = ending(input[part.start + b - shown.start].text)
          if (before !== after) { rows[a].ending = before; rows[b].ending = after }
        }
        const cost = rows[a].text.length + rows[b].text.length
        if (cost > inlineBudget || cost > 4000) continue
        inlineBudget -= cost
        const ranges = inlineRanges(rows[a].text, rows[b].text)
        if (ranges) { rows[a].highlight = [...ranges.before]; rows[b].highlight = [...ranges.after] }
      }
      removes = []; adds = []
    }
    for (let i = shown.start; i < shown.end; i++) {
      if (rows[i].kind === 'delete') removes.push(i)
      else if (rows[i].kind === 'insert') adds.push(i)
      else flush()
    }
    flush()
  }
  return { rows, parts: ordered, inserted, deleted, limited }
}
