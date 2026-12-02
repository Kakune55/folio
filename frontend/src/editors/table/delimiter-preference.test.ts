import { describe, expect, it, vi } from 'vitest'
import { loadDelimiter, storeDelimiter } from './delimiter-preference'

describe('本机分隔符偏好', () => {
  it('按工作区及路径隔离，自动会移除已记住的手动选项', () => {
    const values = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    })
    try {
      expect(storeDelimiter('A', '目录/a.dsv', '^')).toEqual({ override: '^', unavailable: false })
      expect(loadDelimiter('A', '目录/a.dsv').override).toBe('^')
      expect(loadDelimiter('B', '目录/a.dsv').override).toBeUndefined()
      expect(loadDelimiter('A', '目录/b.dsv').override).toBeUndefined()
      for (const key of values.keys()) values.set(key, '无效')
      expect(loadDelimiter('A', '目录/a.dsv').override).toBeUndefined()
      storeDelimiter('A', '目录/a.dsv', '\t')
      expect(loadDelimiter('A', '目录/a.dsv').override).toBe('\t')
      storeDelimiter('A', '目录/a.dsv')
      expect(values.size).toBe(0)
    } finally { vi.unstubAllGlobals() }
  })

  it('存储不可用时仍可在当前表格手动选择，并报告失败', () => {
    const denied = () => { throw new Error('浏览器禁止站点存储') }
    vi.stubGlobal('localStorage', { getItem: denied, setItem: denied, removeItem: denied })
    try {
      expect(loadDelimiter('A', 'a.dsv')).toEqual({ unavailable: true })
      expect(storeDelimiter('A', 'a.dsv', '|')).toEqual({ override: '|', unavailable: true })
      expect(storeDelimiter('A', 'a.dsv')).toEqual({ override: undefined, unavailable: true })
    } finally { vi.unstubAllGlobals() }
  })
})
