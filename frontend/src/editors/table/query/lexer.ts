export type Token = { kind: 'word' | 'identifier' | 'string' | 'number' | 'column' | 'symbol' | 'quoted' | 'end'; text: string; offset: number; end: number }

export const MAX_QUERY_LENGTH = 16_384
const wordPattern = /[\p{ID_Start}_][\p{ID_Continue}_]*/u
export const isWord = (text: string) => wordPattern.exec(text)?.[0] === text

type ErrorCode = 'query-length' | 'unclosed-quote' | 'wrong-quote' | 'full-width' | 'operator-spelling'
  | 'expected' | 'column-expected' | 'alias-expected' | 'table-expected' | 'condition-expected' | 'comparison-expected' | 'pattern-expected' | 'tail'
  | 'missing-value' | 'dangling-connector' | 'unsupported' | 'unsigned' | 'depth' | 'having' | 'aggregate-distinct' | 'aggregate-star'
  | 'unknown-column' | 'bare-value' | 'quoted-value' | 'column-range' | 'ambiguous-column' | 'ambiguous-alias'
  | 'missing-group' | 'ungrouped-column' | 'ungrouped-star' | 'result-columns' | 'order-range'
  | 'aggregate-range' | 'number-range' | 'regex-length' | 'regex-invalid' | 'timeout'

export type QueryIssue = {
  code: ErrorCode; from: number; to: number; token?: Token; expected?: readonly string[]
  groupFix?: { at: number; columns: readonly string[] }
}

export class QueryError extends Error implements QueryIssue {
  readonly code: ErrorCode
  readonly from: number
  readonly to: number
  readonly token?: Token
  readonly expected?: readonly string[]
  readonly groupFix?: QueryIssue['groupFix']
  constructor(code: ErrorCode, token?: Token, expected?: readonly string[], span?: { from: number; to: number }, groupFix?: QueryIssue['groupFix']) {
    super(code)
    this.code = code
    this.token = token
    this.expected = expected
    this.groupFix = groupFix
    this.from = span?.from ?? token?.offset ?? 0
    this.to = span?.to ?? token?.end ?? this.from
  }
}

const quotes: Record<string, string> = { "'": "'", '"': '"', '`': '`', '‘': '’', '’': '’', '“': '”', '”': '”', '「': '」', '『': '』' }
export const fullWidthPunctuation = new Map(Object.entries({ '＝': '=', '，': ',', '（': '(', '）': ')', '＞': '>', '＜': '<', '！': '!', '；': ';' }))
export const operatorReplacements = new Map(Object.entries({ '==': '=', '===': '=', '!==': '!=', '&&': 'AND', '||': 'OR' }))
const compoundSymbols = ['===', '!==', '==', '&&', '||', '!=', '<>', '<=', '>=']

export function lex(sql: string, allowUnclosed = false): Token[] {
  if (sql.length > MAX_QUERY_LENGTH) throw new QueryError('query-length', undefined, undefined, { from: MAX_QUERY_LENGTH, to: sql.length })
  const space = /\s+/uy, word = new RegExp(wordPattern, 'uy')
  const number = /[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?/iy, column = /#\d+/y
  const tokens: Token[] = []
  let offset = 0
  while (offset < sql.length) {
    const first = sql[offset]
    space.lastIndex = offset
    if (space.test(sql)) { offset = space.lastIndex; continue }
    const close = quotes[first]
    if (close) {
      const start = offset++
      const kind = first === '"' ? 'identifier' : first === "'" ? 'string' : 'quoted'
      let closed = false
      for (;;) {
        const quote = sql.indexOf(close, offset)
        if (quote < 0) {
          offset = sql.length; break
        }
        offset = quote + 1
        if (sql[offset] !== close) { closed = true; break }
        offset++
      }
      const token = { kind, text: sql.slice(start + 1, offset - Number(closed)).replaceAll(close + close, close), offset: start, end: offset } as const
      if (!closed && !allowUnclosed && kind !== 'quoted') throw new QueryError('unclosed-quote', token)
      tokens.push(token)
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
    const text = compoundSymbols.find(symbol => sql.startsWith(symbol, offset)) ?? String.fromCodePoint(sql.codePointAt(offset)!)
    tokens.push({ kind: 'symbol', text, offset, end: offset + text.length }); offset += text.length
  }
  tokens.push({ kind: 'end', text: '', offset, end: offset })
  return tokens
}
