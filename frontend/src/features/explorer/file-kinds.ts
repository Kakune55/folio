export type FileKind = 'note' | 'table' | 'other'

const noteExtensions = ['md', 'markdown']
const tableExtensions = ['csv', 'tsv', 'tab', 'psv', 'ssv', 'dsv']
const defaults: Record<FileKind, string> = { note: 'md', table: 'tsv', other: 'txt' }

export function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
}

export function kindOfName(name: string): FileKind {
  const extension = extensionOf(name)
  if (noteExtensions.includes(extension)) return 'note'
  if (tableExtensions.includes(extension)) return 'table'
  return 'other'
}

export function defaultName(kind: FileKind): string {
  return `未命名.${defaults[kind]}`
}

/** 切换类型：保留主名；仅替换已识别的扩展名，其他扩展名（如 .json）在切到“其他”时保持不变。 */
export function renameForKind(name: string, kind: FileKind): string {
  const current = kindOfName(name)
  if (current === kind) return name
  const dot = name.lastIndexOf('.')
  const hasExtension = dot > 0
  if (kind === 'other' && hasExtension && current === 'other') return name
  const stem = hasExtension ? name.slice(0, dot) : name
  return `${stem || '未命名'}.${defaults[kind]}`
}

export function stemLength(name: string): number {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? dot : name.length
}

export type Separator = 'tab' | 'comma' | 'semicolon' | 'pipe'

const separatorExtension: Record<Separator, string> = { tab: 'tsv', comma: 'csv', semicolon: 'ssv', pipe: 'psv' }

export function separatorOfName(name: string): Separator | null {
  switch (extensionOf(name)) {
    case 'tsv': case 'tab': return 'tab'
    case 'csv': case 'dsv': return 'comma'
    case 'ssv': return 'semicolon'
    case 'psv': return 'pipe'
    default: return null
  }
}

export function renameForSeparator(name: string, separator: Separator): string {
  const dot = name.lastIndexOf('.')
  const stem = dot > 0 ? name.slice(0, dot) : name
  return `${stem || '未命名'}.${separatorExtension[separator]}`
}

/** 与同目录已有名称冲突时在主名后追加序号（“未命名 2.md”）；大小写不敏感，兼容大小写不敏感的文件系统。 */
export function uniqueName(name: string, existing: ReadonlySet<string>): string {
  const taken = new Set(Array.from(existing, (value) => value.toLowerCase()))
  if (!taken.has(name.toLowerCase())) return name
  const dot = name.lastIndexOf('.')
  const stem = dot > 0 ? name.slice(0, dot) : name
  const extension = dot > 0 ? name.slice(dot) : ''
  for (let index = 2; ; index++) {
    const candidate = `${stem} ${index}${extension}`
    if (!taken.has(candidate.toLowerCase())) return candidate
  }
}
