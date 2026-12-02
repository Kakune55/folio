export const TABLE_LIMITS = { bytes: 4 * 1024 * 1024, rows: 100_000, columns: 256, cells: 750_000 } as const
export const delimiters = [',', '\t', ';', '|', ':', '^'] as const
export type Delimiter = typeof delimiters[number]
export type Cell = { from: number; to: number; quoted: boolean; value: string }
export type Row = { cells: Cell[]; from: number; to: number; end: number }
export type ParsedTable = { rows: Row[]; columns: number; delimiter: Delimiter; newline: string }
export type Edit = { from: number; to: number; insert: string }

export function checkTableSize(raw: string) {
  if (raw.length > TABLE_LIMITS.bytes || (raw.length * 3 > TABLE_LIMITS.bytes && new TextEncoder().encode(raw).length > TABLE_LIMITS.bytes)) {
    throw new Error('文件超过表格模式的 4 MiB 上限。')
  }
}

export class FieldError extends Error {
  readonly offset: number
  constructor(message: string, offset: number) { super(message); this.offset = offset }
}

export function readField(text: string, delimiter: Delimiter, start: number, row: number, col: number): Cell {
  let pos = start
  const quoted = text[pos] === '"'
  let value: string
  if (quoted) {
    pos++
    for (;;) {
      const quote = text.indexOf('"', pos)
      if (quote < 0) throw new FieldError(`第 ${row + 1} 行第 ${col + 1} 列的引号未闭合。`, text.length)
      pos = quote + 1
      if (text[pos] !== '"') break
      pos++
    }
    value = text.slice(start + 1, pos - 1).replace(/""/g, '"')
    if (pos < text.length && text[pos] !== delimiter && text[pos] !== '\r' && text[pos] !== '\n') throw new FieldError(`第 ${row + 1} 行的闭引号后有多余字符。`, pos)
  } else {
    while (pos < text.length && text[pos] !== delimiter && text[pos] !== '\n' && text[pos] !== '\r') {
      if (text[pos] === '"') throw new FieldError(`第 ${row + 1} 行含有未转义的引号。`, pos)
      pos++
    }
    value = text.slice(start, pos)
  }
  return { from: start, to: pos, quoted, value }
}

// 偏移以输入字符串的 UTF-16 单元计；传入 CM 文档时与事务坐标完全一致。
// CM 的 BOM 已由换行映射移出，此时不能再次跳过首字符。
export function parseDelimited(text: string, delimiter: Delimiter, stripBom = true): ParsedTable {
  checkTableSize(text)
  let pos = stripBom && text.startsWith('\ufeff') ? 1 : 0
  let columns = 0, count = 0, newline = ''
  const rows: Row[] = []
  do {
    if (rows.length >= TABLE_LIMITS.rows) throw new Error(`记录超过 ${TABLE_LIMITS.rows} 行（含表头）。`)
    const from = pos, cells: Cell[] = []
    for (;;) {
      if (cells.length >= TABLE_LIMITS.columns) throw new Error(`列数超过 ${TABLE_LIMITS.columns}。`)
      if (++count > TABLE_LIMITS.cells) throw new Error(`单元格数超过 ${TABLE_LIMITS.cells}。`)
      const cell = readField(text, delimiter, pos, rows.length, cells.length)
      cells.push(cell)
      pos = cell.to
      if (text[pos] !== delimiter) break
      pos++
    }
    columns = Math.max(columns, cells.length)
    const to = pos
    if (pos < text.length) {
      pos += text.startsWith('\r\n', pos) ? 2 : 1
      if (!newline) newline = text.slice(to, pos)
    }
    rows.push({ cells, from, to, end: pos })
  } while (pos < text.length)
  return { rows, columns, delimiter, newline: newline || '\n' }
}

export function editCell(cell: Cell, delimiter: Delimiter, value: string, original: string): Edit {
  const encoded = cell.quoted || value.includes(delimiter) || /["\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value
  // 只替换变化片段，格内未修改的混合换行仍保留其 CM 映射。
  let prefix = 0, suffix = 0
  while (prefix < original.length && original[prefix] === encoded[prefix]) prefix++
  while (suffix < original.length - prefix && suffix < encoded.length - prefix && original[original.length - 1 - suffix] === encoded[encoded.length - 1 - suffix]) suffix++
  return { from: cell.from + prefix, to: cell.to - suffix, insert: encoded.slice(prefix, encoded.length - suffix) }
}

export function insertRow(table: ParsedTable, index: number): Edit {
  const row = table.rows[index], eol = table.newline
  // 单列空记录用显式空字段区分于文件末尾换行。
  const blank = table.columns === 1 ? '""' : table.delimiter.repeat(table.columns - 1)
  return { from: row.end, to: row.end, insert: row.end === row.to ? eol + blank : blank + eol }
}
export function insertRowAbove(table: ParsedTable, index: number): Edit {
  const blank = table.columns === 1 ? '""' : table.delimiter.repeat(table.columns - 1)
  return { from: table.rows[index].from, to: table.rows[index].from, insert: blank + table.newline }
}
/** 首行仅在 allowFirst（无表头）且尚有其他记录时可删除。 */
export function deleteRow(table: ParsedTable, index: number, allowFirst = false): Edit[] {
  if (index === 0) return allowFirst && table.rows.length > 1 ? [{ from: table.rows[0].from, to: table.rows[0].end, insert: '' }] : []
  const row = table.rows[index], prev = table.rows[index - 1], lastWithoutEnding = row.to === row.end
  // 此时保留上一条空记录只能给它补引号，不能改写不在操作范围内的字段。
  if (lastWithoutEnding && index > 1 && prev.from === prev.to) throw new Error('删除此行会改变上一条空记录的引号或文件末尾换行，原文已保留；请在源码中核对。')
  return [{ from: lastWithoutEnding ? prev.to : row.from, to: row.end, insert: '' }]
}
export function editColumn(table: ParsedTable, col: number, insert: boolean, left = false): Edit[] {
  if (!insert && table.columns <= 1) return []
  return table.rows.flatMap(({ cells, to, end }, index) => {
    const cell = cells[col]
    if (!cell) return [] // 不补齐参差的记录。
    if (insert) { const at = left ? cell.from : cell.to; return [{ from: at, to: at, insert: table.delimiter }] }
    const lastWithoutEnding = index > 0 && to === end
    if (lastWithoutEnding && cells.length === 2 && cells[1 - col].from === cells[1 - col].to) {
      throw new Error('删除此列会改变末行未编辑字段的引号或文件末尾换行，原文已保留；请在源码中核对。')
    }
    return [{ from: cells[col + 1] ? cell.from : (cells[col - 1]?.to ?? cell.from), to: cells[col + 1]?.from ?? cell.to, insert: lastWithoutEnding && cells.length === 1 ? '""' : '' }]
  })
}

/** 0 → A，25 → Z，26 → AA */
export function columnName(col: number) { let name = ''; for (let n = col + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + (n - 1) % 26) + name; return name }
