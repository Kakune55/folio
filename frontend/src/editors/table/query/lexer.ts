export type Token = { kind: 'word' | 'identifier' | 'string' | 'number' | 'column' | 'symbol' | 'end'; text: string; offset: number }

export class QueryError extends Error {
  readonly offset: number
  constructor(offset: number, message: string) { super(message); this.offset = offset }
}

export function lex(sql: string): Token[] {
  if (sql.length > 16_384) throw new QueryError(16_384, '查询长度不能超过 16384 个字符。')
  const space = /\s+/uy, word = /[\p{ID_Start}_][\p{ID_Continue}_]*/uy
  const number = /[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?/iy, column = /#\d+/y
  const tokens: Token[] = []
  let offset = 0
  while (offset < sql.length) {
    const first = sql[offset]
    space.lastIndex = offset
    if (space.test(sql)) { offset = space.lastIndex; continue }
    if (first === '"' || first === "'") {
      const start = offset++
      for (;;) {
        const quote = sql.indexOf(first, offset)
        if (quote < 0) throw new QueryError(start, first === '"' ? '列名引号未闭合。' : '字符串引号未闭合。')
        offset = quote + 1
        if (sql[offset] !== first) break
        offset++
      }
      tokens.push({ kind: first === '"' ? 'identifier' : 'string', text: sql.slice(start + 1, offset - 1).replaceAll(first + first, first), offset: start })
      continue
    }
    let found = false
    for (const [kind, re] of [['word', word], ['number', number], ['column', column]] as const) {
      re.lastIndex = offset
      const match = re.exec(sql)
      if (!match) continue
      tokens.push({ kind, text: match[0], offset }); offset = re.lastIndex; found = true; break
    }
    if (found) continue
    const pair = sql.slice(offset, offset + 2), text = ['!=', '<>', '<=', '>='].includes(pair) ? pair : first
    tokens.push({ kind: 'symbol', text, offset }); offset += text.length
  }
  tokens.push({ kind: 'end', text: '', offset })
  return tokens
}
