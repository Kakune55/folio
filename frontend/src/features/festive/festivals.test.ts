import { describe, expect, it } from 'vitest'
import { activeFestival, resolveFestival } from './festivals'

const at = (y: number, m: number, d: number) => new Date(y, m - 1, d, 12)
describe('节日日期', () => {
  it('公历节日边界', () => {
    expect(activeFestival(at(2026, 12, 17))).toBeUndefined()
    expect(activeFestival(at(2026, 12, 18))).toBe('christmas')
    expect(activeFestival(at(2026, 12, 26))).toBe('christmas')
    expect(activeFestival(at(2026, 12, 30))).toBe('newyear')
    expect(activeFestival(at(2027, 1, 3))).toBe('newyear')
    expect(activeFestival(at(2027, 1, 4))).toBeUndefined()
    expect(activeFestival(at(2026, 10, 31))).toBe('halloween')
    expect(activeFestival(at(2026, 11, 2))).toBeUndefined()
  })
  it('春节从除夕前三天到元宵', () => {
    expect(activeFestival(at(2026, 2, 13))).toBeUndefined()
    expect(activeFestival(at(2026, 2, 14))).toBe('spring')
    expect(activeFestival(at(2026, 3, 4))).toBe('spring')
    expect(activeFestival(at(2026, 3, 5))).toBeUndefined()
  })
  it('中秋前三后二，表外年份不启用', () => {
    expect(activeFestival(at(2026, 9, 22))).toBe('midautumn')
    expect(activeFestival(at(2026, 9, 27))).toBe('midautumn')
    expect(activeFestival(at(2026, 9, 28))).toBeUndefined()
    expect(activeFestival(at(2040, 9, 20))).toBeUndefined()
  })
  it('手动与关闭', () => {
    expect(resolveFestival('off', at(2026, 12, 24))).toBeUndefined()
    expect(resolveFestival('spring', at(2026, 7, 1))).toBe('spring')
  })
})
