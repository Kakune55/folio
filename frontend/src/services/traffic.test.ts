import { expect, it } from 'vitest'
import { formatTrafficReset } from './traffic'

it.each([
  [-1, '1min'], [0, '1min'], [1, '1min'], [7 * 60 + 1, '8min'], [59 * 60, '59min'],
  [59 * 60 + 1, '1h'], [3 * 3600 + 11 * 60 + 1, '3h12min'], [24 * 3600 - 1, '1天'],
  [24 * 3600 + 59 * 60, '1天'], [53 * 3600 + 21 * 60, '2天5h'],
])('按分钟向上取整并拆分：%d 秒', (seconds, expected) => {
  const now = Date.parse('2026-11-30T00:00:00+08:00')
  expect(formatTrafficReset(new Date(now + seconds * 1000).toISOString(), now)).toBe(expected)
})
