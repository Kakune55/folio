import { columnName, TABLE_LIMITS, type ParsedTable } from '../delimited'
import { compareParsedCells, parseCellAs, type ColumnType, type ColumnTypeInfo } from '../column-types'
import { QueryError, type Token } from './lexer'
import type { Aggregate, ColumnRef, Condition, Query, Value } from './parser'

export const QUERY_TIMEOUT = 1500
export const TIMEOUT_MESSAGE = '查询超过 1500 ms，已中止；请缩小查询范围。'
const MAX_ROWS = 100_000

type Raw = string | undefined
type Parsed = ReturnType<typeof parseCellAs>
type Truth = boolean | null
type Accumulator = { count: number; sum: number; value?: string; key: Parsed; seen?: Set<string | number> }
type Scope = { row: number; states?: Accumulator[] }
type Field = { type?: ColumnType; col?: number; aggregate?: number; read: (scope: Scope) => Raw }
type Predicate = (scope: Scope) => Truth
type Result =
  | { kind: 'rows'; rows: number[]; columns: number[]; labels?: string[] }
  | { kind: 'derived'; rows: string[][]; columns: string[] }
export type QueryResult = Result & { truncated?: true }

const textOrder = (a: string, b: string) => a === b ? 0 : a < b ? -1 : 1
const compare = (a: Parsed, b: Parsed, direction: 1 | -1 = 1) =>
  compareParsedCells(a, b, direction) || (typeof a === 'string' && typeof b === 'string' ? direction * textOrder(a, b) : 0)
const readAs = parseCellAs
const keyFor = (value: Raw, type: ColumnType) => readAs(value, type) ?? (value?.trim() || null)
const empty = (value: Raw) => !value?.trim()

function numberText(value: number, token: Token) {
  if (!Number.isFinite(value)) throw new QueryError(token.offset, '聚合结果超出数字范围。')
  return String(Number.isSafeInteger(value) ? value : Number(value.toPrecision(15)))
}

function patternFor(op: 'LIKE' | 'ILIKE' | '~', token: Token) {
  if (op === '~') {
    if (token.text.length > 200) throw new QueryError(token.offset, '正则表达式不能超过 200 个字符。')
    try { return new RegExp(token.text, 'u') }
    catch { throw new QueryError(token.offset, '正则表达式无效，请检查括号、量词和转义。') }
  }
  const source = token.text.replace(/[%]+|_|[.*+?^${}()|[\]\\]/g, match => match[0] === '%' ? '.*' : match === '_' ? '.' : `\\${match}`)
  return new RegExp(`^(?:${source})$`, op === 'ILIKE' ? 'isu' : 'su')
}

export function evaluate(table: ParsedTable, header: boolean, types: readonly ColumnTypeInfo[], query: Query, now: () => number, started: number): QueryResult {
  let work = 0
  const check = () => { if (now() - started > QUERY_TIMEOUT) throw new QueryError(0, TIMEOUT_MESSAGE) }
  const tick = () => { if (++work % 5000 === 0) check() }
  const first = header ? 1 : 0
  const name = (col: number) => header ? table.rows[0]?.cells[col]?.value || `第 ${col + 1} 列` : columnName(col)
  const cols = Array.from({ length: table.columns }, (_, col) => col)
  const fields: Field[] = cols.map(col => ({ col, type: types[col]?.type ?? 'text', read: ({ row }) => table.rows[row]?.cells[col]?.value }))
  const resolve = ({ token }: ColumnRef): number => {
    if (token.kind === 'column') {
      const col = Number(token.text.slice(1)) - 1
      if (col >= 0 && col < table.columns) return col
      throw new QueryError(token.offset, `列序号 ${token.text} 超出范围。`)
    }
    const matches = cols.filter(col => matchesName(name(col), token))
    if (!matches.length) throw new QueryError(token.offset, `未知列 “${token.text}”。`)
    if (matches.length > 1) throw new QueryError(token.offset, `列名 “${token.text}” 不唯一，请使用 #列序号。`)
    return matches[0]
  }
  const grouped = query.aggregates || query.group.length > 0
  const groupCols = new Set(query.group.map(resolve))
  const definitions: { expression: Aggregate; col?: number; field: Field }[] = []
  const groupField = (ref: ColumnRef, requireGrouped: boolean) => {
    const col = resolve(ref)
    if (requireGrouped && !groupCols.has(col)) throw new QueryError(ref.token.offset, `列 “${ref.token.text}” 必须出现在 GROUP BY 中或用于聚合。`)
    return fields[col]
  }
  const aggregate = (expression: Aggregate): Field => {
    const { name, column, distinct, token } = expression, col = column && resolve(column)
    const existing = definitions.find(def => def.col === col && def.expression.name === name && def.expression.distinct === distinct)
    if (existing) return existing.field
    const index = definitions.length
    const type = name === 'MIN' || name === 'MAX' ? fields[col!].type : 'number'
    const field: Field = { type, aggregate: index, read: ({ states }) => {
      const state = states![index]
      if (name === 'COUNT') return String(state.count)
      if (name === 'SUM' || name === 'AVG') return state.count ? numberText(name === 'SUM' ? state.sum : state.sum / state.count, token) : undefined
      return state.value
    } }
    definitions.push({ expression, col, field })
    return field
  }
  const select: { field: Field; label: string; alias: boolean }[] = []
  for (const { value, alias } of query.select) {
    if (value.kind === 'star') {
      if (grouped && cols.some(col => !groupCols.has(col))) throw new QueryError(value.token.offset, '分组查询的 * 包含未出现在 GROUP BY 中的列。')
      select.push(...cols.map(col => ({ field: fields[col], label: name(col), alias: false })))
    } else if (value.kind === 'ref') {
      const field = groupField(value, grouped)
      select.push({ field, label: alias?.text ?? name(field.col!), alias: !!alias })
    } else {
      const field = aggregate(value)
      select.push({ field, label: alias?.text ?? `${value.name}(${value.distinct ? 'DISTINCT ' : ''}${value.column ? name(definitions[field.aggregate!].col!) : '*'})`, alias: !!alias })
    }
    if (select.length > TABLE_LIMITS.columns) throw new QueryError(value.token.offset, `结果列数不能超过 ${TABLE_LIMITS.columns}。`)
  }
  const aliasField = (ref: ColumnRef) => {
    if (ref.token.kind === 'column') return undefined
    const matches = select.filter(item => item.alias && matchesName(item.label, ref.token))
    if (matches.length > 1) throw new QueryError(ref.token.offset, `别名 “${ref.token.text}” 不唯一，请使用列序号。`)
    return matches[0]?.field
  }
  const bind = (value: Value, having: boolean): Field => {
    if (value.kind === 'aggregate') return aggregate(value)
    if (value.kind === 'ref') return (having ? aliasField(value) : undefined) ?? groupField(value, having)
    const { token } = value
    if (token.kind === 'string') return { read: () => token.text }
    const number = Number(token.text)
    if (!Number.isFinite(number)) throw new QueryError(token.offset, '数字字面量超出范围。')
    // 规范化数字字面量，但带引号的值仍保留原样并按列类型解析。
    return { type: 'number', read: () => String(number) }
  }
  function comparison(left: Field, right: Field) {
    const type = (left.col !== undefined || left.aggregate !== undefined ? left.type : undefined)
      ?? (right.col !== undefined || right.aggregate !== undefined ? right.type : undefined) ?? left.type ?? right.type ?? 'text'
    return (scope: Scope) => {
      const a = readAs(left.read(scope), type), b = readAs(right.read(scope), type)
      if (a === null || b === null) return null
      return compare(a, b)
    }
  }
  function predicate(condition: Condition, having: boolean): Predicate {
    if (condition.kind === 'and' || condition.kind === 'or') {
      const and = condition.kind === 'and', terms = condition.terms.map(term => predicate(term, having))
      return scope => {
        let unknown = false
        for (const term of terms) {
          const match = term(scope)
          if (match === !and) return !and
          if (match === null) unknown = true
        }
        return unknown ? null : and
      }
    }
    if (condition.kind === 'not') {
      const test = predicate(condition.term, having)
      return scope => { const match = test(scope); return match === null ? null : !match }
    }
    const left = bind(condition.left, having)
    if (condition.kind === 'empty') return scope => empty(left.read(scope)) !== condition.negate
    if (condition.kind === 'pattern') {
      const regex = patternFor(condition.op, condition.pattern)
      return scope => { const value = left.read(scope); return value === undefined ? null : regex.test(value) }
    }
    if (condition.kind === 'in') {
      const tests = condition.values.map(value => comparison(left, bind(value, having)))
      return scope => {
        let unknown = false
        for (const test of tests) {
          const order = test(scope)
          if (order === 0) return true
          if (order === null) unknown = true
        }
        return unknown ? null : false
      }
    }
    if (condition.kind === 'between') {
      const low = comparison(left, bind(condition.low, having)), high = comparison(left, bind(condition.high, having))
      return scope => {
        const a = low(scope), b = high(scope)
        return a !== null && a < 0 || b !== null && b > 0 ? false : a === null || b === null ? null : true
      }
    }
    const test = comparison(left, bind(condition.right, having)), op = condition.op
    return scope => {
      const value = test(scope)
      if (value === null) return null
      switch (op) {
        case '=': return value === 0
        case '!=': case '<>': return value !== 0
        case '<': return value < 0
        case '<=': return value <= 0
        case '>': return value > 0
        case '>=': return value >= 0
      }
    }
  }
  const where = query.where && predicate(query.where, false)
  const having = query.having && predicate(query.having, true)
  const order = query.order.map(({ by, direction }) => {
    if (by.kind === 'ref') return { field: aliasField(by) ?? groupField(by, grouped), direction }
    const entry = select[Number(by.token.text) - 1]
    if (!entry) throw new QueryError(by.token.offset, 'ORDER BY 序号超出结果列范围。')
    return { field: entry.field, direction }
  })
  const makeGroup = (row: number): Scope => ({ row, states: definitions.map(() => ({ count: 0, sum: 0, key: null })) })
  const collect = (group: Scope, source: Scope) => {
    definitions.forEach(({ expression: { name, distinct }, col }, index) => {
      const state = group.states![index]
      if (col === undefined) { state.count++; return }
      const value = fields[col].read(source)
      if (empty(value)) return
      if (name === 'COUNT') {
        if (distinct) {
          const key = keyFor(value, fields[col].type!)!
          const seen = state.seen ??= new Set()
          if (seen.has(key)) return
          seen.add(key)
        }
        state.count++; return
      }
      if (name === 'SUM' || name === 'AVG') {
        const key = readAs(value, 'number')
        if (typeof key === 'number') { state.count++; state.sum += key }
        return
      }
      const key = readAs(value, fields[col].type!)
      if (key !== null && (state.key === null || compare(key, state.key, name === 'MIN' ? 1 : -1) < 0)) {
        state.key = key; state.value = value
      }
    })
  }
  const distinctFields = [...new Set(select.map(({ field }) => field))]
  const seen = new Set<string>(), groups = new Map<string, Scope>(), matching: Scope[] = []
  if (query.aggregates && !groupCols.size) groups.set('', makeGroup(-1))
  const accept = (scope: Scope) => {
    if (query.distinct) {
      const key = JSON.stringify(distinctFields.map(field => keyFor(field.read(scope), field.type!)))
      if (seen.has(key)) return
      seen.add(key)
    }
    matching.push(scope)
  }
  const groupingFields = [...groupCols].map(col => fields[col])
  for (let row = first; row < table.rows.length; row++) {
    tick()
    const scope = { row }
    if (where && where(scope) !== true) continue
    if (!grouped) { accept(scope); continue }
    const key = groupingFields.length ? JSON.stringify(groupingFields.map(field => keyFor(field.read(scope), field.type!))) : ''
    let group = groups.get(key)
    if (!group) { group = makeGroup(row); groups.set(key, group) }
    collect(group, scope)
  }
  for (const scope of groups.values()) {
    tick()
    if (!having || having(scope) === true) accept(scope)
  }
  if (order.length && matching.length > 1) {
    const keys = new Map(matching.map(scope => { tick(); return [scope, order.map(({ field }) => readAs(field.read(scope), field.type!))] }))
    matching.sort((a, b) => {
      tick()
      const left = keys.get(a)!, right = keys.get(b)!
      for (let i = 0; i < order.length; i++) {
        const rank = compare(left[i], right[i], order[i].direction)
        if (rank) return rank
      }
      return 0
    })
  }
  const length = Math.min(query.limit ?? Infinity, Math.max(0, matching.length - query.offset))
  const truncated = length > MAX_ROWS ? { truncated: true as const } : {}
  const page = matching.slice(query.offset, query.offset + Math.min(length, MAX_ROWS))
  const result: QueryResult = grouped || query.distinct
    ? { kind: 'derived', columns: select.map(item => item.label), rows: page.map(scope => { tick(); return select.map(item => item.field.read(scope) ?? '') }), ...truncated }
    : { kind: 'rows', columns: select.map(item => item.field.col!), rows: page.map(({ row }) => row), ...(select.some(item => item.alias) ? { labels: select.map(item => item.label) } : {}), ...truncated }
  check()
  return result
}

function matchesName(name: string, token: Token) {
  return token.kind === 'identifier' ? name === token.text : name.toLowerCase() === token.text.toLowerCase()
}
