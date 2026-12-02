import { parseCellAs, type ColumnTypeInfo } from '../column-types'
import { TABLE_LIMITS } from '../delimited'
import { matchesName, quoteLiteral, quoteName, resolveColumn } from './columns'
import { fullWidthPunctuation, lex, MAX_QUERY_LENGTH, operatorReplacements, type QueryIssue, type Token } from './lexer'
import { isBareIdentifier, keywords, type Condition, type Query, type Value } from './parser'

type Span = { from: number; to: number }
type Fix = Span & { label: string; insert: string }
export type QueryHint = Span & { severity: 'error' | 'warning' | 'info'; message: string; detail?: string; fix?: Fix }

const preview = (text: string, max = 28) => {
  const chars = Array.from(text.replace(/\r\n?|\n|\u2028|\u2029/g, '↵'))
  return chars.length <= max ? chars.join('') : `${chars.slice(0, max - 1).join('')}…`
}
const replace = ({ from, to }: Span, insert: string, label = `改为 ${preview(insert)}`): Fix => ({ from, to, insert, label })

function nearbyDistance(a: string, b: string) {
  // 只关心两步内的修改；长名称仍可通过包含关系提示。
  if (a.length > 128 || b.length > 128) return Infinity
  const left = Array.from(a.toLowerCase()), right = Array.from(b.toLowerCase())
  if (Math.abs(left.length - right.length) > 2) return Infinity
  let row = right.map((_, i) => i + 1)
  row.unshift(0)
  for (let i = 0; i < left.length; i++) {
    const next = [i + 1]
    for (let j = 0; j < right.length; j++) next.push(Math.min(row[j + 1] + 1, next[j] + 1, row[j] + Number(left[i] !== right[j])))
    if (next.every(n => n > 2)) return Infinity
    row = next
  }
  return row[right.length]
}

function closestKeyword(token: Token | undefined, choices: readonly string[] | undefined) {
  if (token?.kind !== 'word' || !/^[a-z]+$/i.test(token.text) || keywords.has(token.text.toUpperCase())) return
  let best: string | undefined, distance = 3
  for (const word of choices ?? []) {
    if (!keywords.has(word)) continue
    const score = nearbyDistance(token.text, word)
    if (score < distance) { best = word; distance = score }
    else if (score === distance) best = undefined
  }
  return best
}

function closestColumn(text: string, columns: readonly string[]) {
  if (!text) return
  let best: number | undefined, score = Infinity
  let tied = false
  const folded = text.toLowerCase(), length = Array.from(folded).length
  for (const [i, name] of columns.entries()) {
    const other = name.toLowerCase()
    const distance = nearbyDistance(folded, other)
    const contains = name && (other.includes(folded) || folded.includes(other))
    // 单字列名只提示包含关系或从多字误写成单字的情况，避免任意单字都相似。
    const rank = distance === 0 || distance <= 2 && Math.max(length, Array.from(other).length) > distance
      ? distance : contains ? 3 + Math.min(100, Math.abs(folded.length - other.length)) / 100 : Infinity
    if (rank < score) { best = i; score = rank; tied = false }
    else if (rank === score && best !== undefined && name !== columns[best]) tied = true
  }
  return tied ? undefined : best
}

const unsupported: Record<string, string> = {
  WINDOW: '窗口函数', SUBQUERY: '子查询', SCALAR_FUNCTION: '非聚合函数', QUALIFIED_COLUMN: '带表名前缀的列名',
  AGGREGATE_HERE: '在这里使用聚合函数', MULTI_TABLE: '多表查询', FROM_FUNCTION: 'FROM 中的函数', MULTI_STATEMENT: '多条 SQL',
}

export function describeQueryIssue(issue: QueryIssue, sql: string, columns: readonly string[]): QueryHint {
  const { code, from, to, token, expected, groupFix } = issue
  const span = { from, to }, text = token?.text ?? '', first = expected?.[0] ?? ''
  const error = (message: string, fix?: Fix, detail?: string): QueryHint => ({ ...span, severity: 'error', message, ...(fix && { fix }), ...(detail && { detail }) })
  if (code === 'expected' || code === 'tail' || code === 'comparison-expected') {
    const keyword = closestKeyword(token, expected)
    if (keyword) return error(`是不是 ${keyword}？`, replace(span, keyword))
  }
  switch (code) {
    case 'query-length': return error(`查询最多 ${MAX_QUERY_LENGTH} 个字符`)
    case 'unclosed-quote': {
      const quote = sql[from]
      return error('引号没有闭合', replace({ from: to, to }, quote, `补上 ${quote}`))
    }
    case 'bare-value': return error('文字要加单引号', replace(span, quoteLiteral(text)))
    case 'wrong-quote': return error('请用英文单引号', replace(span, quoteLiteral(text)))
    case 'quoted-value': return error('双引号表示列名，文字请用单引号', replace(span, quoteLiteral(text)))
    case 'operator-spelling': {
      const op = operatorReplacements.get(text)!
      const word = op === 'AND' || op === 'OR'
      const insert = `${word && from > 0 && !/\s/.test(sql[from - 1]) ? ' ' : ''}${op}${word && to < sql.length && !/\s/.test(sql[to]) ? ' ' : ''}`
      return error(op === '=' ? '比较只需一个 =' : op === '!=' ? '不等于请写 !=' : `请用 ${op} 连接条件`, replace(span, insert, `改为 ${op}`))
    }
    case 'full-width': {
      const marks = lex(sql, true).filter(item => item.kind === 'symbol' && fullWidthPunctuation.has(item.text))
      const end = marks.at(-1)!.end
      let insert = '', prev = from
      for (const mark of marks) {
        insert += sql.slice(prev, mark.offset) + fullWidthPunctuation.get(mark.text)
        prev = mark.end
      }
      return error('请用英文标点', replace({ from, to: end }, insert, '换成英文标点'))
    }
    case 'unknown-column': {
      const name = preview(text, 16), index = closestColumn(text, columns)
      if (index !== undefined) {
        const candidate = columns[index], folded = candidate.toLowerCase()
        const insert = /[\r\n\u2028\u2029]/.test(candidate) || columns.filter(col => col === candidate).length > 1 ? `#${index + 1}`
          : isBareIdentifier(candidate) && columns.filter(col => col.toLowerCase() === folded).length === 1 ? candidate : quoteName(candidate)
        return error(`没有列「${name}」，是不是「${preview(candidate, 16)}」？`, replace(span, insert))
      }
      const names = columns.slice(0, 5).map(col => `「${preview(col, 16)}」`).join('、')
      return error(`没有列「${name}」`, undefined, names ? `可用列：${names}${columns.length > 5 ? '…' : ''}` : undefined)
    }
    case 'column-range': return error(columns.length === 0 ? '表里没有列' : `只有 ${columns.length} 列（${columns.length === 1 ? '#1' : `#1–#${columns.length}`}）`)
    case 'missing-value': return error(`${text.toUpperCase()} 后面缺少要比较的值`)
    case 'dangling-connector': return error(`${first} 后面缺少条件`, replace({ from: sql.slice(0, from).trimEnd().length, to }, '', `删除 ${first}`))
    case 'missing-group': {
      const suffix = groupFix && `GROUP BY ${groupFix.columns.join(', ')}`
      const fix = groupFix && suffix ? replace({ from: groupFix.at, to: groupFix.at }, ` ${suffix}`, `加上 ${preview(suffix)}`) : undefined
      return error('统计时其他列要写进 GROUP BY', fix)
    }
    case 'unsupported': return error(`暂不支持${unsupported[first] ?? ` ${first}`}`)
    case 'expected': {
      const what = first === ')' ? '右括号 )' : first === '(' ? '左括号 (' : first
      return error(token?.kind === 'end' ? `请补上 ${what}` : `这里要写 ${what}`)
    }
    case 'comparison-expected': return error('请写比较条件，如 金额 > 10')
    case 'condition-expected': return error('缺少查询条件')
    case 'column-expected': return error('这里要写列名或列序号')
    case 'alias-expected': return error('AS 后面缺少新列名')
    case 'table-expected': return error('FROM 后面缺少表名')
    case 'pattern-expected': return error('匹配文字要加单引号')
    case 'tail': return error('请检查多余内容或语句顺序')
    case 'unsigned': return error(`${first} 要用 0 或正整数`)
    case 'depth': return error('条件最多嵌套 64 层')
    case 'having': return error('HAVING 需要分组或统计')
    case 'aggregate-distinct': return error('仅 COUNT 可以搭配 DISTINCT')
    case 'aggregate-star': return error('仅 COUNT(*) 可以用 *')
    case 'ambiguous-column': return error('有同名列，请用 #列序号')
    case 'ambiguous-alias': return error('有同名结果列，请用序号')
    case 'ungrouped-column': return error('请把这列加入 GROUP BY')
    case 'ungrouped-star': return error('请只选 GROUP BY 中的列')
    case 'result-columns': return error(`结果最多 ${TABLE_LIMITS.columns} 列`)
    case 'order-range': return error('排序序号超出结果列数')
    case 'aggregate-range': return error('统计结果超出数字范围')
    case 'number-range': return error('数字超出范围')
    case 'regex-length': return error('正则最多 200 个字符')
    case 'regex-invalid': return error('正则无效，请检查写法', undefined, '请检查括号、重复次数和转义。')
    case 'timeout': return error('查询超时，请缩小范围', undefined, '查询超过 1500 ms，已中止。')
  }
}

const tokenSpan = (token: Token) => ({ from: token.offset, to: token.end })

export function queryWarnings(query: Query, columns: readonly string[], types: readonly ColumnTypeInfo[]): QueryHint[] {
  const hints: QueryHint[] = []
  if (query.implicit) {
    const { token, prefix } = query.implicit, at = token.offset
    hints.push({ ...tokenSpan(token), severity: 'info', message: query.where ? '已按 SELECT * WHERE … 理解' : '已按 SELECT * … 理解',
      fix: replace({ from: at, to: at }, prefix, '补全为完整写法') })
  }
  function compare(ref: Value, literal: Value, having: boolean) {
    if (ref.kind !== 'ref' || literal.kind !== 'literal') return
    const alias = having && ref.token.kind !== 'column' && query.select.find(item => item.alias && matchesName(item.alias.text, ref.token))
    const value = alias ? alias.value : ref
    if (value.kind !== 'ref') return
    const col = resolveColumn(columns, value.token), type = types[col]?.type
    const span = tokenSpan(literal.token), text = literal.token.text
    if (type === 'number' && literal.token.kind === 'string' && parseCellAs(text, 'number') === null) {
      hints.push({ ...span, severity: 'warning', message: `${preview(columns[col], 16)}是数字列，${preview(quoteLiteral(text), 18)} 无法比较` })
    }
    if (type === 'date' && (!/^\d{4}-\d{2}-\d{2}$/.test(text) || parseCellAs(text, 'date') === null)) {
      const date = /^(\d{4})([-/])(\d{1,2})\2(\d{1,2})$/.exec(text.trim())
      const normalized = date && `${date[1]}-${date[3].padStart(2, '0')}-${date[4].padStart(2, '0')}`
      const fix = normalized && parseCellAs(normalized, 'date') !== null ? replace(span, quoteLiteral(normalized)) : undefined
      hints.push({ ...span, severity: 'warning', message: '日期请写成 2024-01-01', ...(fix && { fix }) })
    }
  }
  function visit(condition: Condition, having: boolean) {
    switch (condition.kind) {
      case 'and': case 'or': for (const term of condition.terms) visit(term, having); break
      case 'not': visit(condition.term, having); break
      case 'compare': compare(condition.left, condition.right, having); compare(condition.right, condition.left, having); break
      case 'in': for (const value of condition.values) compare(condition.left, value, having); break
      case 'between': compare(condition.left, condition.low, having); compare(condition.left, condition.high, having); break
      case 'pattern': {
        if (condition.op === '~' || /[%_]/.test(condition.pattern.text)) break
        const span = tokenSpan(condition.pattern), insert = quoteLiteral(`%${condition.pattern.text}%`)
        hints.push({ ...span, severity: 'warning', message: `包含请写 ${preview(insert)}`, fix: replace(span, insert) })
        break
      }
    }
  }
  if (query.where) visit(query.where, false)
  if (query.having) visit(query.having, true)
  return hints
}
