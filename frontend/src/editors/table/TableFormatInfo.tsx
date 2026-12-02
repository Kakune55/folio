import { useId } from 'react'
import * as Menu from '@radix-ui/react-dropdown-menu'
import { delimiterNames, type inspectTableFormat } from './format'

export function TableFormatInfo({ format, hasHeader }: { format: ReturnType<typeof inspectTableFormat>; hasHeader: boolean }) {
  const detailsId = useId()
  const kind = format.delimiter === ',' ? 'CSV' : 'TSV'
  const summary = `${kind} · ${format.encoding} · ${format.newline === '无' ? '无换行' : format.newline} · ${format.dataRows} 行 × ${format.columns} 列`
  const mixed = format.newline === '混合'
  const irregular = format.irregularRows
  return <Menu.Root modal={false}>
    <Menu.Trigger className="dt-format-trigger" aria-label="格式信息" title={summary}>
      <span className="dt-format-summary">{summary}</span><span className="dt-format-short">格式信息</span>
    </Menu.Trigger>
    <Menu.Portal><Menu.Content align="start" side="top" sideOffset={4} collisionPadding={8} className="context-menu dt-format-panel" aria-label="格式信息" aria-describedby={detailsId}>
      <Menu.Label id={detailsId} asChild><div>
        <dl>
          <dt>分隔符</dt><dd>{delimiterNames[format.delimiter]}（{kind}）</dd>
          <dt>编码</dt><dd>{format.encoding}（{format.bom ? '带 BOM' : '无 BOM'}）</dd>
          <dt>换行</dt><dd>{format.newline === '无' ? '无换行' : format.newline}</dd>
          <dt>末尾换行</dt><dd>{format.trailingNewline ? '有' : '无'}</dd>
          <dt>带引号字段</dt><dd>{format.quotedFields} 个（{format.styleQuotedFields} 个仅为风格）</dd>
          <dt>数据行 × 列</dt><dd>{format.dataRows} 行 × {format.columns} 列{hasHeader ? '（不含表头）' : ''}</dd>
          <dt>列数不一致</dt><dd>{irregular} 行</dd>
        </dl>
        {mixed && <p className="dt-format-warning">混合换行：LF {format.endings.LF} · CRLF {format.endings.CRLF} · CR {format.endings.CR}（含格内）</p>}
        {!!irregular && <p className="dt-format-warning">列数与首条记录不一致：第 {format.irregularRowNumbers.join('、')}{irregular > format.irregularRowNumbers.length ? ' 等' : ''} 行</p>}
        {format.suggestedDelimiter && <p className="dt-format-warning">看起来像{delimiterNames[format.suggestedDelimiter]}分隔，未切换分隔符。</p>}
      </div></Menu.Label>
      <Menu.Item className="dt-format-close">关闭</Menu.Item>
    </Menu.Content></Menu.Portal>
  </Menu.Root>
}
