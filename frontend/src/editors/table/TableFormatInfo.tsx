import { useId } from 'react'
import * as Menu from '@radix-ui/react-dropdown-menu'
import { Check, ChevronRight, FileCog } from 'lucide-react'
import { delimiters, type Delimiter } from './delimited'
import { tableFileFormat, type AutoDelimiter } from './detect'
import type { DelimiterPreference } from './delimiter-preference'
import { delimiterNames, type inspectTableFormat } from './format'

export type DelimiterControls = {
  path: string; delimiter: Delimiter; automatic: AutoDelimiter; preference: DelimiterPreference; onChange: (next?: Delimiter) => void
}

export function TableFormatInfo({ format, controls }: { format?: ReturnType<typeof inspectTableFormat>; controls: DelimiterControls }) {
  const detailsId = useId()
  const { path, delimiter: actual, automatic, preference, onChange } = controls
  const { kind, fallback, infer } = tableFileFormat(path)
  const autoChanged = !preference.override && actual !== fallback
  const newline = format?.newline === '无' ? '无换行' : format?.newline
  const encoding = format ? `${format.encoding}${format.bom ? ' · BOM' : ''}` : ''
  const differences = [
    actual !== fallback && `${delimiterNames[actual]} · ${preference.override ? '手动' : '自动'}`,
    format && (format.encoding !== 'UTF-8' || format.bom) && encoding,
    newline !== 'LF' && newline,
    format && format.irregularRows > 0 && '列数不一致',
  ].filter(Boolean).join(' · ')
  const suffix = format ? ` · ${format.encoding} · ${newline} · ${format.dataRows} 行 × ${format.columns} 列` : ''
  const explanation = preference.override ? '本机手动设置，不改写原文'
    : automatic.reason === 'undetected' ? `未识别出多列，使用默认${delimiterNames[fallback]}`
      : autoChanged ? `按样本识别；${infer ? '' : `默认${delimiterNames[fallback]}下列数不一致`}`.replace(/；$/, '')
        : automatic.reason === 'detected' ? '按样本识别' : '扩展名默认'
  return <Menu.Root modal={false}>
    <Menu.Trigger className="dt-format-trigger" aria-label="格式信息" title={`${kind} · ${delimiterNames[actual]}${autoChanged ? ' · 自动' : ''}${suffix}\n${explanation}`}>
      {differences ? <span className="dt-format-summary">{differences}</span> : <FileCog size={16} aria-hidden="true" />}
    </Menu.Trigger>
    <Menu.Portal><Menu.Content align="start" side="top" sideOffset={4} collisionPadding={8} className="context-menu dt-format-panel" aria-label="格式信息" aria-describedby={detailsId}>
      <dl>
        <dt>分隔符</dt><dd id={detailsId} title={explanation}><Menu.Sub>
          <Menu.SubTrigger aria-label={`分隔符：${delimiterNames[actual]}`}>{delimiterNames[actual]}{preference.override ? <span className="dt-format-auto">手动</span> : autoChanged && <span className="dt-format-auto">自动</span>} <ChevronRight size={14} aria-hidden="true" /></Menu.SubTrigger>
          <Menu.Portal><Menu.SubContent className="context-menu dt-format-options" collisionPadding={8}>
            <Menu.RadioGroup value={preference.override ?? 'auto'}>
              {[undefined, ...delimiters].map(next => <Menu.RadioItem key={next ?? 'auto'} value={next ?? 'auto'} onSelect={() => onChange(next)}>
                {next ? delimiterNames[next] : '自动'}<Menu.ItemIndicator><Check size={14} aria-hidden="true" /></Menu.ItemIndicator>
              </Menu.RadioItem>)}
            </Menu.RadioGroup>
          </Menu.SubContent></Menu.Portal>
        </Menu.Sub></dd>
      </dl>
      {preference.unavailable && <p role="status" className="dt-format-warning">无法记住本机分隔符设置</p>}
      {format && <>
        <dl>
          <dt>编码</dt><dd>{encoding}</dd>
          <dt>换行</dt><dd>{format.newline === '混合' ? `混合（LF ${format.endings.LF} · CRLF ${format.endings.CRLF} · CR ${format.endings.CR}）` : newline}{format.trailingNewline ? '' : ' · 末尾无换行'}</dd>
          {!!format.quotedFields && <><dt>引号</dt><dd>{format.quotedFields} 个字段</dd></>}
        </dl>
        {!!format.irregularRows && <p className="dt-format-warning">第 {format.irregularRowNumbers.join('、')}{format.irregularRows > format.irregularRowNumbers.length ? ' 等' : ''} 行列数与首行不同</p>}
      </>}
    </Menu.Content></Menu.Portal>
  </Menu.Root>
}
