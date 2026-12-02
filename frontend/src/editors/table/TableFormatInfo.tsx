import { useId } from 'react'
import * as Menu from '@radix-ui/react-dropdown-menu'
import { Check, ChevronRight } from 'lucide-react'
import { delimiters, type Delimiter } from './delimited'
import { delimiterConfidence, tableFileFormat, type AutoDelimiter } from './detect'
import type { DelimiterPreference } from './delimiter-preference'
import { delimiterNames, type inspectTableFormat } from './format'

export type DelimiterControls = {
  path: string; delimiter: Delimiter; automatic: AutoDelimiter; preference: DelimiterPreference; onChange: (next?: Delimiter) => void
}

export function TableFormatInfo({ format, hasHeader, controls }: { format?: ReturnType<typeof inspectTableFormat>; hasHeader?: boolean; controls: DelimiterControls }) {
  const detailsId = useId()
  const { path, delimiter: actual, automatic, preference, onChange } = controls
  const { kind, fallback, infer } = tableFileFormat(path)
  const autoChanged = !preference.override && actual !== fallback
  const summary = `${kind} · ${delimiterNames[actual]}`
  const newline = format?.newline === '无' ? '无换行' : format?.newline
  const suffix = format ? ` · ${format.encoding} · ${newline} · ${format.dataRows} 行 × ${format.columns} 列` : ''
  const explanation = preference.override ? '使用本机手动设置，不改写原文。'
    : automatic.reason === 'undetected' ? `样本未识别出多列，使用默认${delimiterNames[fallback]}。`
      : autoChanged && !infer ? `默认${delimiterNames[fallback]}下有效样本基本为单列；候选分隔符在至少两条记录中列数相同，且占样本的 ${delimiterConfidence * 100}% 以上。`
        : automatic.reason === 'detected' ? '依据样本中多列记录的列数一致性自动识别。' : `样本不足以切换，保留扩展名默认的${delimiterNames[fallback]}。`
  return <Menu.Root modal={false}>
    <Menu.Trigger className="dt-format-trigger" aria-label="格式信息" title={`${summary}${autoChanged ? ' · 自动' : ''}${suffix}\n${explanation}`}>
      <span className="dt-format-summary">{summary}{autoChanged && <span className="dt-format-auto"> · 自动</span>}{suffix}</span><span className="dt-format-short">格式信息</span>
    </Menu.Trigger>
    <Menu.Portal><Menu.Content align="start" side="top" sideOffset={4} collisionPadding={8} className="context-menu dt-format-panel" aria-label="格式信息" aria-describedby={detailsId}>
      <dl>
        <dt>分隔符</dt><dd><Menu.Sub>
          <Menu.SubTrigger aria-label={`分隔符：${delimiterNames[actual]}`}>{delimiterNames[actual]} <ChevronRight size={14} aria-hidden="true" /></Menu.SubTrigger>
          <Menu.Portal><Menu.SubContent className="context-menu dt-format-options" collisionPadding={8}>
            <Menu.RadioGroup value={preference.override ?? 'auto'}>
              {[undefined, ...delimiters].map(next => <Menu.RadioItem key={next ?? 'auto'} value={next ?? 'auto'} onSelect={() => onChange(next)}>
                {next ? delimiterNames[next] : '自动'}<Menu.ItemIndicator><Check size={14} aria-hidden="true" /></Menu.ItemIndicator>
              </Menu.RadioItem>)}
            </Menu.RadioGroup>
          </Menu.SubContent></Menu.Portal>
        </Menu.Sub></dd>
      </dl>
      <p id={detailsId} className="dt-format-note">{explanation}</p>
      {preference.unavailable && <p role="status" className="dt-format-warning">本机分隔符偏好无法读取或保存。</p>}
      {format && <>
        <dl>
          <dt>编码</dt><dd>{format.encoding}（{format.bom ? '带 BOM' : '无 BOM'}）</dd>
          <dt>换行</dt><dd>{newline}</dd>
          <dt>末尾换行</dt><dd>{format.trailingNewline ? '有' : '无'}</dd>
          <dt>带引号字段</dt><dd>{format.quotedFields} 个（{format.styleQuotedFields} 个仅为风格）</dd>
          <dt>数据行 × 列</dt><dd>{format.dataRows} 行 × {format.columns} 列{hasHeader ? '（不含表头）' : ''}</dd>
          <dt>列数不一致</dt><dd>{format.irregularRows} 行</dd>
        </dl>
        {format.newline === '混合' && <p className="dt-format-warning">混合换行：LF {format.endings.LF} · CRLF {format.endings.CRLF} · CR {format.endings.CR}（含格内）</p>}
        {!!format.irregularRows && <p className="dt-format-warning">列数与首条记录不一致：第 {format.irregularRowNumbers.join('、')}{format.irregularRows > format.irregularRowNumbers.length ? ' 等' : ''} 行</p>}
      </>}
      <Menu.Item className="dt-format-close">关闭</Menu.Item>
    </Menu.Content></Menu.Portal>
  </Menu.Root>
}
