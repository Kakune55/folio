import { describe, expect, it } from 'vitest'
import { delimiters } from './delimited'
import { detectDelimiter } from './detect'

describe('分隔符识别', () => {
  it.each(delimiters)('在 DSV 样本中识别 %j，不统计引号内的分隔符和换行', delimiter => {
    const source = `\ufeff名称${delimiter}数量\r\n"值,\t;|:^""\n另起一行"${delimiter}2\r末行${delimiter}3`
    expect(detectDelimiter(source, '表.dsv')).toEqual({ delimiter, reason: 'detected' })
  })

  it.each([['.CSV', ','], ['.tsv', '\t'], ['.TaB', '\t'], ['.psv', '|'], ['.ssv', ';'], ['.dsv', ',']])('单列和空文件 %s 使用默认值', (ext, delimiter) => {
    for (const raw of ['首格\n"仅一列，含 ,;|:^\t"', '\ufeff']) {
      expect(detectDelimiter(raw, `目录.表/数据${ext}`)).toEqual({ delimiter, reason: 'undetected' })
    }
  })

  it('欧洲 CSV 的小数逗号不会阻止高一致性的分号候选', () => {
    expect(detectDelimiter('名称;数量\n甲;"1,5"\r\n乙;"2,5"\r丙;3', '表.csv')).toEqual({ delimiter: ';', reason: 'detected' })
    expect(detectDelimiter('名称;数量\n甲;1\n乙;2\n丙;3\n丁;1,5', '表.csv')).toEqual({ delimiter: ';', reason: 'detected' })
    expect(detectDelimiter('"名称";"数量"\n"甲";"1,5"', '表.csv')).toEqual({ delimiter: ';', reason: 'detected' })
    expect(detectDelimiter('产品;单价;数量\n苹果;1,5;3\n香蕉;2,25;7\n', '表.csv')).toEqual({ delimiter: ';', reason: 'detected' })
    // 默认逗号本身一致时保持逗号，且不标记为自动。
    expect(detectDelimiter('名称,备注\n甲,a;b\n乙,c;d\n丙,e', '表.csv')).toEqual({ delimiter: ',', reason: 'default' })
  })

  it('已知扩展名仅在有效记录至少 80% 单列、候选至少两条且 80% 一致时切换', () => {
    expect(detectDelimiter('a;b\nc;d\nx;y\nu;v\n参差', '表.csv').delimiter).toBe(';')
    expect(detectDelimiter('a;b\nc;d\nx;y\n参差\n异常;多;列', '表.csv').delimiter).toBe(',')
    expect(detectDelimiter('a;b', '表.csv').delimiter).toBe(',')
    // 分号下各行一致、逗号下参差时，即使部分行含逗号也切换。
    expect(detectDelimiter('a;b\nb;c,d\ne;f,g\nh;i\nj;k', '表.csv').delimiter).toBe(';')
    expect(detectDelimiter('a;b,c\nd;e,f\nx;y,z', '表.csv').delimiter).toBe(',')
    expect(detectDelimiter('a\tb\nx\ty\n参差', '表.tab').delimiter).toBe('\t')
  })

  it('先比较众数一致性，再比较列数，最后优先默认和候选顺序', () => {
    expect(detectDelimiter('a;b|c|d\nx;y|z|w\n末;行', '表.dsv').delimiter).toBe(';')
    expect(detectDelimiter('a,b|c|d\nx,y|z|w', '表.dsv').delimiter).toBe('|')
    expect(detectDelimiter('a|b,c\nx|y,z', '表.dsv').delimiter).toBe(',')
    expect(detectDelimiter('a|b;c\nx|y;z', '表.dsv').delimiter).toBe(';')
    expect(detectDelimiter('a;b\nc;d\nx;y|z\n只有一列', '表.dsv').delimiter).toBe(';')
  })

  it('最多看 200 条记录或 64 KiB，不统计被截断的记录', () => {
    expect(detectDelimiter('单列\n'.repeat(200) + 'a;b\nc;d', '表.dsv').reason).toBe('undetected')
    expect(detectDelimiter('甲'.repeat(22_000) + ';值\na;b', '表.dsv').reason).toBe('undetected')
    expect(detectDelimiter('a;b\nx;y\n"' + '甲\n'.repeat(22_000) + '";', '表.csv').delimiter).toBe(';')
  })
})
