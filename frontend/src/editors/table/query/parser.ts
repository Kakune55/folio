import { fullWidthPunctuation, isWord, lex, operatorReplacements, QueryError, type QueryIssue, type Token } from './lexer'

export type ColumnRef = { kind: 'ref'; token: Token }
type Literal = { kind: 'literal'; token: Token }
type AggregateName = 'COUNT' | 'SUM' | 'AVG' | 'MIN' | 'MAX'
export type Aggregate = { kind: 'aggregate'; token: Token; name: AggregateName; distinct: boolean; column?: ColumnRef }
export type Value = ColumnRef | Literal | Aggregate
type Operator = '=' | '!=' | '<>' | '<' | '<=' | '>' | '>='
export type Condition =
  | { kind: 'and'; terms: Condition[] }
  | { kind: 'or'; terms: Condition[] }
  | { kind: 'not'; term: Condition }
  | { kind: 'compare'; left: Value; op: Operator; right: Value }
  | { kind: 'pattern'; left: Value; op: 'LIKE' | 'ILIKE' | '~'; pattern: Token }
  | { kind: 'in'; left: Value; values: Value[] }
  | { kind: 'between'; left: Value; low: Value; high: Value }
  | { kind: 'empty'; left: Value; negate: boolean }
export type Projection = { value: ColumnRef | Aggregate | { kind: 'star'; token: Token }; alias?: Token }
export type Order = { by: ColumnRef | { kind: 'ordinal'; token: Token }; direction: 1 | -1 }
export type Query = {
  distinct: boolean; select: Projection[]; where?: Condition; group: ColumnRef[]; having?: Condition
  order: Order[]; limit?: number; offset: number; aggregates: boolean
  groupAt: number
  implicit?: { token: Token; prefix: 'SELECT * ' | 'SELECT * WHERE ' }
}

export const aggregateNames = new Set(['COUNT', 'SUM', 'AVG', 'MIN', 'MAX'])
export const operators = new Set(['=', '!=', '<>', '<', '<=', '>', '>='])
const writes = new Set('INSERT UPDATE DELETE MERGE UPSERT REPLACE CREATE DROP ALTER TRUNCATE REINDEX VACUUM GRANT REVOKE COPY'.split(' '))
const joins = new Set('JOIN INNER LEFT RIGHT FULL OUTER CROSS NATURAL'.split(' '))
const commands = new Set('PRAGMA ATTACH DETACH BEGIN COMMIT ROLLBACK'.split(' '))
const sets = new Set(['UNION', 'INTERSECT', 'EXCEPT'])
const clauseKeywords = ['FROM', 'WHERE', 'GROUP', 'HAVING', 'ORDER', 'LIMIT', 'OFFSET']
const conditionKeywords = ['LIKE', 'ILIKE', 'IN', 'BETWEEN', 'IS']
export const keywords = new Set('SELECT DISTINCT AS FROM WHERE GROUP BY HAVING ORDER ASC DESC LIMIT OFFSET AND OR NOT LIKE ILIKE IN BETWEEN IS EMPTY'.split(' '))
const blockedNames = new Set([...keywords, ...joins, ...writes, 'OVER', 'WINDOW', 'WITH', 'UNION', 'INTERSECT', 'EXCEPT', 'ON'])
export const isBareIdentifier = (text: string) => isWord(text) && !blockedNames.has(text.toUpperCase())

class Parser {
  private i = 0
  private depth = 0
  private aggregates = false
  private readonly tokens: Token[]
  conditionStarted = false
  constructor(tokens: Token[]) { this.tokens = tokens }
  private get next() { return this.tokens[this.i] }
  private get previous() { return this.tokens[this.i - 1] }
  private keyword(token = this.next) { return token.kind === 'word' ? token.text.toUpperCase() : '' }
  private at(text: string) { return this.keyword() === text || this.next.kind === 'symbol' && this.next.text === text }
  private take(text: string) { if (!this.at(text)) return false; this.i++; return true }
  private expect(text: string) { if (!this.take(text)) this.fail('expected', this.next, [text]) }
  private fail(code: QueryIssue['code'], token = this.next, expected?: readonly string[]): never {
    const word = this.keyword(token)
    const nested = token === this.next && this.at('(') && this.keyword(this.tokens[this.i + 1]) === 'SELECT'
    const feature = writes.has(word) || commands.has(word) || sets.has(word) || word === 'WITH' ? word
      : joins.has(word) || word === 'ON' ? 'JOIN'
        : word === 'OVER' || word === 'WINDOW' ? 'WINDOW'
          : word === 'SELECT' || nested ? 'SUBQUERY' : undefined
    if (feature) {
      const join = feature === 'JOIN' && token === this.next && this.tokens.slice(this.i, this.i + 3).find(item => this.keyword(item) === 'JOIN')
      throw new QueryError('unsupported', join || (nested ? this.tokens[this.i + 1] : token), [feature])
    }
    const span = token.kind === 'end' && this.previous ? { from: this.previous.offset, to: this.previous.end } : undefined
    throw new QueryError(code, token, expected, span)
  }
  private identifier(code: QueryIssue['code']) {
    const token = this.next
    if (token.kind !== 'identifier' && (token.kind !== 'word' || blockedNames.has(this.keyword()))) this.fail(code)
    this.i++
    return token
  }
  private column(): ColumnRef {
    const token = this.next.kind === 'column' ? this.tokens[this.i++] : this.identifier('column-expected')
    if (this.at('(')) this.fail('unsupported', token, ['SCALAR_FUNCTION'])
    if (this.at('.')) this.fail('unsupported', this.next, ['QUALIFIED_COLUMN'])
    return { kind: 'ref', token }
  }
  private field(allowAggregate: boolean): ColumnRef | Aggregate {
    const token = this.next, name = this.keyword() as AggregateName, following = this.tokens[this.i + 1]
    if (following?.kind !== 'symbol' || following.text !== '(' || !['word', 'identifier'].includes(token.kind)) return this.column()
    const argument = this.tokens[this.i + 2]
    if (this.keyword(argument) === 'SELECT') this.fail('unsupported', argument)
    if (!aggregateNames.has(name)) this.fail('unsupported', token, ['SCALAR_FUNCTION'])
    if (!allowAggregate) this.fail('unsupported', token, ['AGGREGATE_HERE'])
    this.i += 2
    this.aggregates = true
    const distinct = this.take('DISTINCT')
    if (distinct && name !== 'COUNT') this.fail('aggregate-distinct', token)
    if (this.take('*')) {
      if (distinct || name !== 'COUNT') this.fail('aggregate-star', token)
      this.expect(')'); return { kind: 'aggregate', token, name, distinct }
    }
    const column = this.column()
    this.expect(')')
    return { kind: 'aggregate', token, name, distinct, column }
  }
  private boundary() {
    return this.next.kind === 'end' || this.at(')') || this.at(';') || this.at(',') || clauseKeywords.includes(this.keyword())
  }
  private value(allowAggregate: boolean, after?: Token): Value {
    const token = this.next
    if (after && (this.boundary() || this.at('AND') || this.at('OR'))) this.fail('missing-value', after)
    if (token.kind === 'string' || token.kind === 'number') { this.i++; return { kind: 'literal', token } }
    return this.field(allowAggregate)
  }
  private list<T>(read: () => T) {
    const items = [read()]
    while (this.take(',')) items.push(read())
    return items
  }
  private nested(read: () => Condition): Condition {
    if (++this.depth > 64) this.fail('depth')
    const condition = read(); this.depth--; return condition
  }
  private condition(allowAggregate: boolean): Condition {
    const unary = (): Condition => {
      if (this.take('NOT')) { this.conditionStarted = true; return { kind: 'not', term: this.nested(unary) } }
      if (this.at('(')) {
        this.conditionStarted = true
        if (this.keyword(this.tokens[this.i + 1]) === 'SELECT') this.fail('unsupported')
        this.i++
        const condition = this.nested(() => this.condition(allowAggregate)); this.expect(')'); return condition
      }
      if (this.boundary()) this.fail('condition-expected')
      const left = this.value(allowAggregate), op = this.next
      this.conditionStarted ||= op.kind === 'symbol' && (operators.has(op.text) || op.text === '~') || conditionKeywords.includes(this.keyword())
      if (op.kind === 'symbol' && operators.has(op.text)) { this.i++; return { kind: 'compare', left, op: op.text as Operator, right: this.value(allowAggregate, op) } }
      if (this.take('IS')) { const negate = this.take('NOT'); this.expect('EMPTY'); return { kind: 'empty', left, negate } }
      if (this.take('BETWEEN')) { const low = this.value(allowAggregate, op); this.expect('AND'); return { kind: 'between', left, low, high: this.value(allowAggregate, this.previous) } }
      if (this.take('IN')) { this.expect('('); const values = this.list(() => this.value(allowAggregate, this.previous)); this.expect(')'); return { kind: 'in', left, values } }
      if (this.take('LIKE') || this.take('ILIKE') || this.take('~')) {
        const pattern = this.next
        if (this.boundary()) this.fail('missing-value', op)
        if (pattern.kind === 'identifier') this.fail('quoted-value', pattern)
        if (pattern.kind === 'word' && isBareIdentifier(pattern.text)) this.fail('bare-value', pattern)
        if (pattern.kind !== 'string') this.fail('pattern-expected')
        this.i++
        return { kind: 'pattern', left, op: (op.kind === 'word' ? this.keyword(op) : '~') as 'LIKE' | 'ILIKE' | '~', pattern }
      }
      return this.fail('comparison-expected', op, conditionKeywords)
    }
    const chain = (separator: 'AND' | 'OR', read: () => Condition): Condition => {
      const terms = [read()]
      while (this.take(separator)) {
        if (this.boundary()) this.fail('dangling-connector', this.previous, [separator])
        terms.push(read())
      }
      return terms.length === 1 ? terms[0] : { kind: separator === 'AND' ? 'and' : 'or', terms }
    }
    return chain('OR', () => chain('AND', unary))
  }
  private unsigned(label: string) {
    const token = this.next, value = Number(token.text)
    if (token.kind !== 'number' || !/^\d+$/.test(token.text) || !Number.isSafeInteger(value)) this.fail('unsigned', token, [label])
    this.i++
    return value
  }
  parse(mode: 'select' | 'clause' | 'condition'): Query {
    const start = this.next
    if (mode === 'select' && !this.take('SELECT')) this.fail('expected', start, ['SELECT', 'WHERE', 'ORDER', 'LIMIT'])
    const distinct = mode === 'select' && this.take('DISTINCT')
    let candidates: readonly string[] = clauseKeywords
    const select = mode === 'select' ? this.list<Projection>(() => {
      const token = this.next
      if (this.take('*')) return { value: { kind: 'star', token } }
      const value = this.field(true)
      return { value, alias: this.take('AS') ? this.identifier('alias-expected') : undefined }
    }) : [{ value: { kind: 'star' as const, token: start } }]
    if (mode === 'select' && this.take('FROM')) {
      this.identifier('table-expected')
      if (this.at(',')) this.fail('unsupported', this.next, ['MULTI_TABLE'])
      if (this.at('(')) this.fail('unsupported', this.next, ['FROM_FUNCTION'])
      candidates = clauseKeywords.slice(1)
    }
    const where = mode === 'condition' || this.take('WHERE') ? this.condition(false) : undefined
    if (where) candidates = [...clauseKeywords.slice(2), 'AND', 'OR']
    const groupAt = this.previous?.end ?? start.offset
    const group = this.take('GROUP') ? (this.expect('BY'), this.list(() => this.column())) : []
    if (group.length) candidates = clauseKeywords.slice(3)
    const havingToken = this.next
    const having = this.take('HAVING') ? this.condition(true) : undefined
    if (having && !group.length && !this.aggregates) this.fail('having', havingToken)
    if (having) candidates = [...clauseKeywords.slice(4), 'AND', 'OR']
    const order = this.take('ORDER') ? (this.expect('BY'), this.list<Order>(() => {
      const token = this.next
      let by: Order['by']
      if (token.kind === 'number') { this.unsigned('ORDER BY 序号'); by = { kind: 'ordinal', token } }
      else by = this.column()
      const descending = this.take('DESC'), hasDirection = descending || this.take('ASC')
      const direction = descending ? -1 : 1
      candidates = hasDirection ? clauseKeywords.slice(5) : ['DESC', 'ASC', ...clauseKeywords.slice(5)]
      return { by, direction }
    })) : []
    const limit = this.take('LIMIT') ? this.unsigned('LIMIT') : undefined
    if (limit !== undefined) candidates = ['OFFSET']
    const hasOffset = this.take('OFFSET'), offset = hasOffset ? this.unsigned('OFFSET') : 0
    const ended = this.take(';')
    if (this.next.kind !== 'end') {
      if (ended) throw new QueryError('unsupported', this.next, ['MULTI_STATEMENT'])
      this.fail('tail', this.next, hasOffset ? [] : candidates)
    }
    const implicit = mode === 'select' ? undefined : { token: start, prefix: mode === 'clause' ? 'SELECT * ' as const : 'SELECT * WHERE ' as const }
    return { distinct, select, where, group, having, order, limit, offset, aggregates: this.aggregates, groupAt, implicit }
  }
}

export function parse(sql: string): Query {
  const tokens = lex(sql)
  const fullWidth = tokens.find(token => token.kind === 'symbol' && fullWidthPunctuation.has(token.text))
  if (fullWidth) throw new QueryError('full-width', fullWidth)
  const wrongQuote = tokens.find(token => token.kind === 'quoted')
  if (wrongQuote) throw new QueryError('wrong-quote', wrongQuote)
  const operator = tokens.find(token => token.kind === 'symbol' && operatorReplacements.has(token.text))
  if (operator) throw new QueryError('operator-spelling', operator)
  const start = tokens[0].kind === 'word' ? tokens[0].text.toUpperCase() : ''
  const parser = new Parser(tokens)
  if (start === 'SELECT') return parser.parse('select')
  if (['WHERE', 'ORDER', 'LIMIT'].includes(start)) return parser.parse('clause')
  try { return parser.parse('condition') }
  catch (error) {
    if (!(error instanceof QueryError) || parser.conditionStarted || error.code === 'unsupported') throw error
    return new Parser(tokens).parse('select')
  }
}
