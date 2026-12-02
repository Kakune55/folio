import { isWord, lex, QueryError, type Token } from './lexer'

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
}

export const aggregateNames = new Set(['COUNT', 'SUM', 'AVG', 'MIN', 'MAX'])
export const operators = new Set(['=', '!=', '<>', '<', '<=', '>', '>='])
const writes = new Set('INSERT UPDATE DELETE MERGE UPSERT REPLACE CREATE DROP ALTER TRUNCATE REINDEX VACUUM GRANT REVOKE COPY'.split(' '))
const joins = new Set('JOIN INNER LEFT RIGHT FULL OUTER CROSS NATURAL'.split(' '))
export const keywords = new Set('SELECT DISTINCT AS FROM WHERE GROUP BY HAVING ORDER ASC DESC LIMIT OFFSET AND OR NOT LIKE ILIKE IN BETWEEN IS EMPTY'.split(' '))
const blockedNames = new Set([...keywords, ...joins, ...writes, 'OVER', 'WINDOW', 'WITH', 'UNION', 'INTERSECT', 'EXCEPT', 'ON'])
export const isBareIdentifier = (text: string) => isWord(text) && !blockedNames.has(text.toUpperCase())

class Parser {
  private i = 0
  private depth = 0
  private aggregates = false
  private readonly tokens: Token[]
  constructor(tokens: Token[]) { this.tokens = tokens }
  private get next() { return this.tokens[this.i] }
  private keyword(token = this.next) { return token.kind === 'word' ? token.text.toUpperCase() : '' }
  private at(text: string) { return this.keyword() === text || this.next.kind === 'symbol' && this.next.text === text }
  private take(text: string) { if (!this.at(text)) return false; this.i++; return true }
  private expect(text: string) { if (!this.take(text)) this.fail(`应为 ${text}。`) }
  private fail(message: string, token = this.next): never {
    const word = this.keyword(token)
    if (writes.has(word) || ['PRAGMA', 'ATTACH', 'DETACH', 'BEGIN', 'COMMIT', 'ROLLBACK'].includes(word)) message = '不支持写语句或数据库命令，仅支持 SELECT 查询。'
    else if (joins.has(word) || word === 'ON') message = '不支持 JOIN，仅可查询当前表。'
    else if (word === 'OVER' || word === 'WINDOW') message = '不支持窗口函数。'
    else if (word === 'WITH' || word === 'SELECT' || token === this.next && this.at('(') && this.keyword(this.tokens[this.i + 1]) === 'SELECT') message = '不支持子查询或 WITH。'
    else if (['UNION', 'INTERSECT', 'EXCEPT'].includes(word)) message = '不支持集合查询。'
    else if (token === this.next && this.at(';')) message = '不支持多条 SQL 语句。'
    throw new QueryError(token.offset, message)
  }
  private identifier(message: string) {
    const token = this.next
    if (token.kind !== 'identifier' && (token.kind !== 'word' || blockedNames.has(this.keyword()))) this.fail(message)
    this.i++
    return token
  }
  private column(): ColumnRef {
    const token = this.next.kind === 'column' ? this.tokens[this.i++] : this.identifier('应为列名或 #列序号。')
    if (this.at('(')) this.fail('不支持非聚合函数调用。', token)
    if (this.at('.')) this.fail('不支持带表名前缀的列名，请直接引用列。')
    return { kind: 'ref', token }
  }
  private field(allowAggregate: boolean): ColumnRef | Aggregate {
    const token = this.next, name = this.keyword() as AggregateName, following = this.tokens[this.i + 1]
    if (following?.kind !== 'symbol' || following.text !== '(' || !['word', 'identifier'].includes(token.kind)) return this.column()
    if (!aggregateNames.has(name)) this.fail('不支持非聚合函数调用。', token)
    if (!allowAggregate) this.fail('此处不支持聚合函数。', token)
    this.i += 2
    this.aggregates = true
    const distinct = this.take('DISTINCT')
    if (distinct && name !== 'COUNT') this.fail('仅 COUNT 支持 DISTINCT。', token)
    if (this.take('*')) {
      if (distinct || name !== 'COUNT') this.fail('仅 COUNT(*) 支持使用 *。', token)
      this.expect(')'); return { kind: 'aggregate', token, name, distinct }
    }
    const column = this.column()
    this.expect(')')
    return { kind: 'aggregate', token, name, distinct, column }
  }
  private value(allowAggregate: boolean): Value {
    const token = this.next
    if (token.kind === 'string' || token.kind === 'number') { this.i++; return { kind: 'literal', token } }
    return this.field(allowAggregate)
  }
  private list<T>(read: () => T) {
    const items = [read()]
    while (this.take(',')) items.push(read())
    return items
  }
  private nested(read: () => Condition): Condition {
    if (++this.depth > 64) this.fail('条件嵌套不能超过 64 层。')
    const condition = read(); this.depth--; return condition
  }
  private condition(allowAggregate: boolean): Condition {
    const unary = (): Condition => {
      if (this.take('NOT')) return { kind: 'not', term: this.nested(unary) }
      if (this.at('(')) {
        if (this.keyword(this.tokens[this.i + 1]) === 'SELECT') this.fail('不支持子查询。')
        this.i++
        const condition = this.nested(() => this.condition(allowAggregate)); this.expect(')'); return condition
      }
      const left = this.value(allowAggregate), op = this.next
      if (op.kind === 'symbol' && operators.has(op.text)) { this.i++; return { kind: 'compare', left, op: op.text as Operator, right: this.value(allowAggregate) } }
      if (this.take('IS')) { const negate = this.take('NOT'); this.expect('EMPTY'); return { kind: 'empty', left, negate } }
      if (this.take('BETWEEN')) { const low = this.value(allowAggregate); this.expect('AND'); return { kind: 'between', left, low, high: this.value(allowAggregate) } }
      if (this.take('IN')) { this.expect('('); const values = this.list(() => this.value(allowAggregate)); this.expect(')'); return { kind: 'in', left, values } }
      if (this.take('LIKE') || this.take('ILIKE') || this.take('~')) {
        const pattern = this.next
        if (pattern.kind !== 'string') this.fail('应为单引号括起的匹配模式。')
        this.i++
        return { kind: 'pattern', left, op: (op.kind === 'word' ? this.keyword(op) : '~') as 'LIKE' | 'ILIKE' | '~', pattern }
      }
      return this.fail('应为比较运算符、LIKE、ILIKE、IN、BETWEEN、IS EMPTY 或 ~。')
    }
    const chain = (separator: 'AND' | 'OR', read: () => Condition): Condition => {
      const terms = [read()]
      while (this.take(separator)) terms.push(read())
      return terms.length === 1 ? terms[0] : { kind: separator === 'AND' ? 'and' : 'or', terms }
    }
    return chain('OR', () => chain('AND', unary))
  }
  private unsigned(label: string) {
    const token = this.next, value = Number(token.text)
    if (token.kind !== 'number' || !/^\d+$/.test(token.text) || !Number.isSafeInteger(value)) this.fail(`${label} 必须是非负整数。`)
    this.i++
    return value
  }
  parse(): Query {
    this.expect('SELECT')
    const distinct = this.take('DISTINCT')
    const select = this.list<Projection>(() => {
      const token = this.next
      if (this.take('*')) return { value: { kind: 'star', token } }
      const value = this.field(true)
      return { value, alias: this.take('AS') ? this.identifier('AS 后应为别名。') : undefined }
    })
    if (this.take('FROM')) {
      this.identifier('FROM 后应为单个表名。')
      if (this.at(',')) this.fail('不支持多表查询。')
      if (this.at('(')) this.fail('不支持 FROM 函数或子查询。')
    }
    const where = this.take('WHERE') ? this.condition(false) : undefined
    const group = this.take('GROUP') ? (this.expect('BY'), this.list(() => this.column())) : []
    const havingToken = this.next
    const having = this.take('HAVING') ? this.condition(true) : undefined
    if (having && !group.length && !this.aggregates) this.fail('HAVING 需要 GROUP BY 或聚合函数。', havingToken)
    const order = this.take('ORDER') ? (this.expect('BY'), this.list<Order>(() => {
      const token = this.next
      let by: Order['by']
      if (token.kind === 'number') { this.unsigned('ORDER BY 序号'); by = { kind: 'ordinal', token } }
      else by = this.column()
      const direction = this.take('DESC') ? -1 : 1
      if (direction === 1) this.take('ASC')
      return { by, direction }
    })) : []
    const limit = this.take('LIMIT') ? this.unsigned('LIMIT') : undefined
    const offset = this.take('OFFSET') ? this.unsigned('OFFSET') : 0
    this.take(';')
    if (this.next.kind !== 'end') this.fail('查询末尾有多余内容，或子句顺序不正确。')
    return { distinct, select, where, group, having, order, limit, offset, aggregates: this.aggregates }
  }
}

export function parse(sql: string): Query { return new Parser(lex(sql)).parse() }
