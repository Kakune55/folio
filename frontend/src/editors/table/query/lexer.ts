export type Token = { kind: 'word' | 'identifier' | 'string' | 'number' | 'column' | 'symbol' | 'end'; text: string; offset: number; end: number }

export const MAX_QUERY_LENGTH = 16_384
const wordPattern = /[\p{ID_Start}_][\p{ID_Continue}_]*/u
export const isWord = (text: string) => wordPattern.exec(text)?.[0] === text

export class QueryError extends Error {
  readonly offset: number
  constructor(offset: number, message: string) { super(message); this.offset = offset }
}

export function lex(sql: string, allowUnclosed = false): Token[] {
  if (sql.length > MAX_QUERY_LENGTH) throw new QueryError(MAX_QUERY_LENGTH, '查询长度不能超过 16384 个字符。')
  const space = /\s+/uy, word = new RegExp(wordPattern, 'uy')
  const number = /[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?/iy, column = /#\d+/y
  const tokens: Token[] = []
  let offset = 0
  while (offset < sql.length) {
    const first = sql[offset]
    space.lastIndex = offset
    if (space.test(sql)) { offset = space.lastIndex; continue }
    if (first === '"' || first === "'") {
      const start = offset++
      let closed = false
      for (;;) {
        const quote = sql.indexOf(first, offset)
        if (quote < 0) {
          if (!allowUnclosed) throw new QueryError(start, first === '"' ? '列名引号未闭合。' : '字符串引号未闭合。')
          offset = sql.length; break
        }
        offset = quote + 1
        if (sql[offset] !== first) { closed = true; break }
        offset++
      }
      tokens.push({ kind: first === '"' ? 'identifier' : 'string', text: sql.slice(start + 1, offset - Number(closed)).replaceAll(first + first, first), offset: start, end: offset })
      continue
    }
    let found = false
    for (const [kind, re] of [['word', word], ['number', number], ['column', column]] as const) {
      re.lastIndex = offset
      const match = re.exec(sql)
      if (!match) continue
      tokens.push({ kind, text: match[0], offset, end: re.lastIndex }); offset = re.lastIndex; found = true; break
    }
    if (found) continue
    const pair = sql.slice(offset, offset + 2), text = ['!=', '<>', '<=', '>='].includes(pair) ? pair : String.fromCodePoint(sql.codePointAt(offset)!)
    tokens.push({ kind: 'symbol', text, offset, end: offset + text.length }); offset += text.length
  }
  tokens.push({ kind: 'end', text: '', offset, end: offset })
  return tokens
}
