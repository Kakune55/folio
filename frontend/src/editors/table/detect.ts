import { delimiters, FieldError, readField, TABLE_LIMITS, type Delimiter } from './delimited'

const sampleBytes = 64 * 1024, sampleRows = 200
export const delimiterConfidence = 0.8
const switchConfidence = 0.9

function sampleWidths(raw: string, truncated: boolean, delimiter: Delimiter) {
  let pos = Number(raw.startsWith('\ufeff')), records = 0, valid = 0
  const counts = new Map<number, number>()
  for (let row = 0; row < sampleRows && pos < raw.length; row++) {
    const from = pos
    let width = 0
    try {
      do {
        if (width) pos++
        pos = readField(raw, delimiter, pos, row, width++).to
      } while (raw[pos] === delimiter)
    } catch (error) {
      if (!(error instanceof FieldError)) throw error
      // 候选不匹配引号规则时，此记录不投票，但计入一致性分母。
      pos = error.offset
      while (pos < raw.length && raw[pos] !== '\n' && raw[pos] !== '\r') pos++
      width = 0
    }
    if (truncated && pos === raw.length) break
    if (pos > from) {
      records++
      if (width > 0 && width <= TABLE_LIMITS.columns) {
        valid++
        counts.set(width, (counts.get(width) ?? 0) + 1)
      }
    }
    pos += raw.startsWith('\r\n', pos) ? 2 : 1
  }
  let matching = 0, fields = 1
  for (const [width, count] of counts) {
    if (width >= 2 && (count > matching || count === matching && width > fields)) {
      matching = count; fields = width
    }
  }
  return { delimiter, matching, fields, records, mostlySingle: valid === 0 || (counts.get(1) ?? 0) >= valid * delimiterConfidence }
}

export function tableFileFormat(path: string): { kind: 'CSV' | 'TSV' | 'DSV'; fallback: Delimiter; infer: boolean } {
  switch (path.slice(path.lastIndexOf('.') + 1).toLowerCase()) {
    case 'csv': return { kind: 'CSV', fallback: ',', infer: false }
    case 'tsv': case 'tab': return { kind: 'TSV', fallback: '\t', infer: false }
    case 'psv': return { kind: 'DSV', fallback: '|', infer: false }
    case 'ssv': return { kind: 'DSV', fallback: ';', infer: false }
    default: return { kind: 'DSV', fallback: ',', infer: true }
  }
}

export type AutoDelimiter = { delimiter: Delimiter; reason: 'default' | 'undetected' | 'detected' }

export function detectDelimiter(raw: string, path: string): AutoDelimiter {
  const { fallback, infer } = tableFileFormat(path)
  const prefix = raw.slice(0, sampleBytes)
  const end = prefix.length * 3 <= sampleBytes ? prefix.length
    : new TextEncoder().encodeInto(prefix, new Uint8Array(sampleBytes)).read
  const sample = prefix.slice(0, end), truncated = end < raw.length
  const preferred = sampleWidths(sample, truncated, fallback)
  const candidates = [preferred, ...delimiters.filter(d => d !== fallback).map(d => sampleWidths(sample, truncated, d))]
  if (candidates.every(candidate => !candidate.matching)) return { delimiter: fallback, reason: 'undetected' }
  let best: typeof preferred | undefined
  for (const candidate of candidates) {
    // 有默认分隔符时，仅在候选明显成表且一致性明显高于默认时切换；
    // 典型是小数用逗号的分号 CSV：逗号下列数参差，分号下各行一致。
    const consistency = (c: typeof preferred) => c.records ? c.matching / c.records : 0
    const clearlyBetter = candidate !== preferred && consistency(candidate) >= switchConfidence && consistency(candidate) - consistency(preferred) >= 0.2
    if (!candidate.matching || !infer && candidate !== preferred && (candidate.matching < 2 || candidate.matching < candidate.records * delimiterConfidence || !preferred.mostlySingle && !clearlyBetter)) continue
    const delta = best ? candidate.matching * best.records - best.matching * candidate.records : 1
    if (!best || delta > 0 || delta === 0 && candidate.fields > best.fields) best = candidate
  }
  return best && (infer || best !== preferred) ? { delimiter: best.delimiter, reason: 'detected' } : { delimiter: fallback, reason: 'default' }
}
