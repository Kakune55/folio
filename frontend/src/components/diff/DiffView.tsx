import { Fragment, useId, useMemo, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { prepareDiff, type DiffSource, type DisplayLine } from './diff-display'

export type DiffFile = DiffSource & { path?: string; collapsed?: boolean }
type DiffProps = { label: string; context?: number; onLine?: (line: number) => void } & ({ files: DiffFile[] } | { before: string; after: string })

const endings = { CRLF: ['␍␊', 'CRLF 换行'], CR: ['␍', 'CR 换行'], LF: ['␊', 'LF 换行'], EOF: ['无换行', '末行无换行'] }
const rowLabels = { delete: '删除', insert: '新增', equal: '未改动' }

function DiffRow({ row, target, onLine }: { row: DisplayLine; target?: number; onLine?: (line: number) => void }) {
  const { highlight, text, ending, kind, before, after } = row
  const number = (value?: number) => onLine && target !== undefined && value !== undefined
    ? <button type="button" className="diff-number" tabIndex={-1} aria-label={`在编辑器中定位第 ${target} 行`} onClick={() => onLine(target)}>{value}</button>
    : <span className="diff-number" aria-hidden="true">{value}</span>
  return <div className={`diff-line diff-${kind}`}>
    {number(before)}
    {number(after)}
    <span className="diff-sign" aria-hidden="true">{kind === 'delete' ? '−' : kind === 'insert' ? '+' : ' '}</span>
    <code><span className="visually-hidden">{rowLabels[kind]}{before === undefined ? '' : `，旧版第 ${before} 行`}{after === undefined ? '' : `，新版第 ${after} 行`}：</span>
      {highlight && highlight[0] !== highlight[1] ? <>{text.slice(0, highlight[0])}<mark>{text.slice(...highlight)}</mark>{text.slice(highlight[1])}</> : text}
      {ending && <><span className="diff-ending" title={endings[ending][1]} aria-hidden="true">{endings[ending][0]}</span><span className="visually-hidden">，{endings[ending][1]}</span></>}
    </code>
  </div>
}

function DiffBlock({ file, label, context, header, onLine }: { file: DiffFile; label: string; context: number; header: boolean; onLine?: (line: number) => void }) {
  const id = useId()
  const [collapsed, setCollapsed] = useState(!!file.collapsed && header)
  const [expanded, setExpanded] = useState<Set<number>>(() => new Set())
  const before = 'before' in file ? file.before : '', after = 'after' in file ? file.after : ''
  const rows = 'rows' in file ? file.rows : undefined
  const beforeStart = 'beforeStart' in file ? file.beforeStart : undefined, afterStart = 'afterStart' in file ? file.afterStart : undefined
  const diff = useMemo(() => prepareDiff(rows ? { rows } : { before, after, beforeStart, afterStart }, context), [rows, before, after, beforeStart, afterStart, context])
  // 删除行没有新版行号，定位到其后最近的新版行；末尾删除则取之前的行。
  const targets = useMemo(() => {
    if (!onLine) return []
    const result: (number | undefined)[] = new Array(diff.rows.length)
    let next: number | undefined
    for (let index = diff.rows.length - 1; index >= 0; index--) { next = diff.rows[index].after ?? next; result[index] = next }
    let previous: number | undefined
    for (let index = 0; index < diff.rows.length; index++) { previous = diff.rows[index].after ?? previous; result[index] ??= previous }
    return result
  }, [diff.rows, onLine])
  const renderRows = (start: number, end: number) => diff.rows.slice(start, end).map((row, index) => <DiffRow key={start + index} row={row} target={targets[start + index]} onLine={onLine} />)
  return <section className="diff-block" aria-label={file.path ? `${label}：${file.path}` : label}>
    {header && <button type="button" className="diff-header" aria-expanded={!collapsed} aria-controls={id} onClick={() => setCollapsed(!collapsed)}>
      <ChevronRight size={14} aria-hidden="true" /><span className="diff-path" title={file.path}>{file.path ?? label}</span>
      <span className="diff-stats"><span className="diff-added">+{diff.inserted}</span> <span className="diff-removed">−{diff.deleted}</span></span>
    </button>}
    <div id={id} hidden={collapsed}>
      {diff.limited && <div className="diff-message">改动较大，已截断显示</div>}
      {!diff.limited && !diff.inserted && !diff.deleted && <div className="diff-message">无差异</div>}
      {diff.parts.length > 0 && <div className="diff-scroll" tabIndex={0} role="group" aria-label="逐行差异"><div className="diff-code">
        {diff.parts.map(({ kind, start, end }) => kind === 'lines' ? <Fragment key={start}>{renderRows(start, end)}</Fragment> : <Fragment key={start}>
          <button type="button" className="diff-fold" aria-expanded={expanded.has(start)} aria-controls={`${id}-${start}`} onClick={() => setExpanded(previous => {
            const next = new Set(previous)
            if (!next.delete(start)) next.add(start)
            return next
          })}>{expanded.has(start) ? '折叠' : '展开'} {end - start} 行</button>
          <div id={`${id}-${start}`} hidden={!expanded.has(start)}>{expanded.has(start) && renderRows(start, end)}</div>
        </Fragment>)}
      </div></div>}
    </div>
  </section>
}

export function DiffView(props: DiffProps) {
  const { label, context = 3, onLine } = props
  const files = 'files' in props ? props.files : [{ before: props.before, after: props.after }]
  return <div className="diff-view">{files.length ? files.map((file: DiffFile, index) =>
    <DiffBlock key={file.path ?? index} file={file} label={label} context={context} header={!!file.path || files.length > 1} onLine={onLine} />
  ) : <div className="diff-message">无差异</div>}</div>
}
