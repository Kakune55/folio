import { snippetCompletion, type Completion, type CompletionResult, type CompletionSource } from '@codemirror/autocomplete'
import { typeNames, type ColumnTypeInfo } from '../column-types'
import type { ParsedTable } from '../delimited'
import { resolveColumn } from './columns'
import { lex, MAX_QUERY_LENGTH, QueryError, type Token } from './lexer'
import { aggregateNames, isBareIdentifier, keywords, operators, parse } from './parser'

const MAX_VALUE_SAMPLES = 500
const MAX_VALUE_OPTIONS = 50
const lineBreak = /\r\n?|\n|\u2028|\u2029/
const lineBreaks = new RegExp(lineBreak, 'g')
export const singleLineSql = (sql: string) => sql.replace(lineBreaks, ' ')
const quoteName = (name: string) => `"${name.replaceAll('"', '""')}"`
export const quoteLiteral = (value: string) => `'${value.replaceAll("'", "''")}'`
const keyword = (token?: Token) => token?.kind === 'word' ? token.text.toUpperCase() : ''
const symbol = (token: Token | undefined, text: string) => token?.kind === 'symbol' && token.text === text
const words = (boost: number, ...labels: string[]): Completion[] => labels.map(label => ({ label, boost }))
const aggregates = Array.from(aggregateNames, label => snippetCompletion(`${label}(\${})`, { label, boost: 35 }))
const clauses = ['FROM', 'WHERE', 'GROUP', 'HAVING', 'ORDER', 'LIMIT', 'OFFSET']
const afterClause = (clause: string) => ['FROM', 'WHERE', 'GROUP BY', 'HAVING', 'ORDER BY', 'LIMIT', 'OFFSET'].slice(clauses.indexOf(clause) + 1)

export type CompletionData = { columns: readonly string[]; types: readonly ColumnTypeInfo[]; rows: ParsedTable['rows']; header: boolean }

function columnOptions({ columns, types }: CompletionData, quoted: boolean): Completion[] {
  const counts = new Map<string, number>(), folded = new Map<string, number>()
  for (const name of columns) {
    counts.set(name, (counts.get(name) ?? 0) + 1)
    const lower = name.toLowerCase()
    folded.set(lower, (folded.get(lower) ?? 0) + 1)
  }
  return columns.flatMap((name, col) => {
    const detail = typeNames[types[col]?.type ?? 'text']
    const nameOption = quoted || !isBareIdentifier(name) || folded.get(name.toLowerCase())! > 1 ? quoteName(name) : name
    const named = counts.get(name) === 1 && !lineBreak.test(name) && nameOption.length <= MAX_QUERY_LENGTH
      ? [{ label: quoted ? nameOption : name, apply: nameOption, detail, boost: 45 }] : []
    return quoted ? named : [...named, { label: `#${col + 1}`, detail, boost: 25 }]
  })
}

function aliasOptions(sql: string, until: number, quoted: boolean): Completion[] {
  try {
    return parse(sql.slice(0, until)).select.flatMap(({ alias }) => {
      if (!alias) return []
      const apply = quoted || alias.kind === 'identifier' ? quoteName(alias.text) : alias.text
      return [{ label: quoted ? apply : alias.text, apply, detail: '别名', boost: 50 }]
    })
  } catch (error) { if (error instanceof QueryError) return []; throw error }
}

function valueOptions(token: Token, { columns, rows, header }: CompletionData): Completion[] {
  let col: number
  try { col = resolveColumn(columns, token) }
  catch (error) { if (error instanceof QueryError) return []; throw error }
  const first = Number(header), size = rows.length - first, samples = Math.min(size, MAX_VALUE_SAMPLES)
  const values = new Set<string>()
  for (let i = 0; i < samples && values.size < MAX_VALUE_OPTIONS; i++) {
    const value = rows[first + Math.floor(i * size / samples)].cells[col]?.value
    if (value !== undefined && value.length < MAX_QUERY_LENGTH / 2 && !lineBreak.test(value)) values.add(value)
  }
  return words(60, ...Array.from(values, quoteLiteral))
}

function valueColumn(tokens: Token[]) {
  if (symbol(tokens.at(-1), '=')) return tokens.at(-2)
  // 反查当前 IN 列表的左括号，也支持逗号后的下一项。
  if (!symbol(tokens.at(-1), '(') && !symbol(tokens.at(-1), ',')) return
  let depth = 0
  for (let i = tokens.length - 1; i >= 1; i--) {
    if (symbol(tokens[i], ')')) depth++
    if (symbol(tokens[i], '(') && depth-- === 0) return keyword(tokens[i - 1]) === 'IN' ? tokens[i - 2] : undefined
  }
}

function conditionTail(tokens: Token[]) {
  let depth = 0, comparison = false, between = false
  for (const token of tokens) {
    const word = keyword(token)
    if (symbol(token, '(')) depth++
    else if (symbol(token, ')')) depth--
    else if (word === 'BETWEEN') { comparison = true; between = true }
    else if (word === 'AND' && between) between = false
    else if (['WHERE', 'HAVING', 'AND', 'OR'].includes(word)) { comparison = false; between = false }
    else if (token.kind === 'symbol' && (operators.has(token.text) || token.text === '~') || ['LIKE', 'ILIKE', 'IN', 'EMPTY'].includes(word)) comparison = true
  }
  return { comparison, between, nested: depth > 0 }
}

export function sqlCompletion(getData: () => CompletionData): CompletionSource {
  return ({ state, pos, explicit, view }): CompletionResult | null => {
    if (view?.compositionStarted || state.doc.length > MAX_QUERY_LENGTH) return null
    const sql = state.doc.toString(), tokens = lex(sql, true).slice(0, -1)
    const current = tokens.find(token => token.offset < pos && pos <= token.end && (token.kind !== 'symbol' || token.text === '#'))
    if (!current && !explicit) return null
    const from = current?.offset ?? pos, to = current?.end ?? pos
    const before = tokens.filter(token => token.end <= from)
    const prev = before.at(-1), prevWord = keyword(prev), prev2 = keyword(before.at(-2))
    const data = getData(), quoted = current?.kind === 'identifier'
    const columns = () => columnOptions(data, quoted)
    const prevValue = prev && (['identifier', 'column', 'string', 'number'].includes(prev.kind) || prev.kind === 'word' && !keywords.has(prevWord) || symbol(prev, ')'))
    let clause = '', projectionEnd = sql.length
    const parens: string[] = []
    before.forEach((token, i) => {
      if (symbol(token, '(')) parens.push(keyword(before[i - 1]))
      else if (symbol(token, ')')) parens.pop()
      else if (!parens.length && clauses.includes(keyword(token))) { clause = keyword(token); projectionEnd = Math.min(projectionEnd, token.offset) }
    })
    const later = words(-5, ...afterClause(clause))
    const lhs = clause === 'WHERE' ? valueColumn(before) : undefined
    const values = lhs && ['word', 'column', 'identifier'].includes(lhs.kind) ? valueOptions(lhs, data) : []
    let options: Completion[]
    if (current?.kind === 'string') options = values
    else if (!before.length) options = words(50, 'SELECT')
    else if (prevWord === 'AS' || prevWord === 'FROM') return null
    else if (prevWord === 'GROUP' || prevWord === 'ORDER') options = words(50, 'BY')
    else if (prevWord === 'IS') options = words(50, 'EMPTY', 'NOT EMPTY')
    else if (prevWord === 'NOT' && prev2 === 'IS') options = words(50, 'EMPTY')
    else if (aggregateNames.has(parens.at(-1) ?? '')) {
      options = [...columns(), ...(symbol(prev, '(') && prev2 === 'COUNT' ? words(30, '*', 'DISTINCT') : [])]
    } else if (clause === 'WHERE' || clause === 'HAVING') {
      const { comparison, between, nested } = conditionTail(before)
      const functions = clause === 'HAVING' ? [...aggregates, ...aliasOptions(sql, projectionEnd, quoted)] : []
      if (prevValue || prevWord === 'EMPTY') {
        options = between ? words(50, 'AND') : comparison ? [...words(45, 'AND', 'OR'), ...(nested ? [] : later)]
          : words(50, ...operators, '~', 'LIKE', 'ILIKE', 'IN', 'BETWEEN', 'IS EMPTY', 'IS NOT EMPTY')
      } else if (values.length || prev?.kind === 'symbol' && operators.has(prev.text)) options = [...values, ...columns(), ...functions]
      else options = [...columns(), ...functions, ...words(20, 'NOT')]
    } else if (clause === 'ORDER' || clause === 'GROUP') {
      options = prevValue || ['ASC', 'DESC'].includes(prevWord)
        ? [...(clause === 'ORDER' && !['ASC', 'DESC'].includes(prevWord) ? words(50, 'ASC', 'DESC') : []), ...later]
        : [...columns(), ...(clause === 'ORDER' ? aliasOptions(sql, projectionEnd, quoted) : [])]
    } else if (clause) options = prevValue ? later : []
    else if (prevValue || symbol(prev, '*')) options = [...words(50, ...(symbol(prev, '*') ? [] : ['AS'])), ...later]
    else options = [...columns(), ...aggregates, ...words(20, '*', ...(prevWord === 'SELECT' ? ['DISTINCT'] : []))]
    if (!explicit) options = options.filter(option => (typeof option.apply === 'string' ? option.apply : option.apply ? '' : option.label) !== sql.slice(from, to))
    return options.length ? { from, to, options } : null
  }
}
