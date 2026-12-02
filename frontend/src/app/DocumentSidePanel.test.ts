import { afterEach, describe, expect, it, vi } from 'vitest'
import { clampDocumentPanelWidth, readDocumentPanelWidth, saveDocumentPanelWidth } from './DocumentSidePanel'

describe('文档侧面板宽度', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('默认 300，并记住调整后的宽度', () => {
    const data = new Map<string, string>()
    vi.stubGlobal('localStorage', { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => data.set(key, value) })
    expect(readDocumentPanelWidth()).toBe(300)
    saveDocumentPanelWidth(425)
    expect(readDocumentPanelWidth()).toBe(425)
  })

  it.each([['120', 240], ['700', 560], ['', 300], ['Infinity', 300], ['无效数据', 300]])('读取 %s 时宽度为 %i', (stored, expected) => {
    vi.stubGlobal('localStorage', { getItem: () => stored })
    expect(readDocumentPanelWidth()).toBe(expected)
  })

  it('拖动宽度有界，存储被禁用不抛错', () => {
    const blocked = () => { throw new Error('存储不可用') }
    vi.stubGlobal('localStorage', { getItem: blocked, setItem: blocked })
    expect(clampDocumentPanelWidth(70)).toBe(240)
    expect(clampDocumentPanelWidth(310)).toBe(310)
    expect(clampDocumentPanelWidth(700)).toBe(560)
    expect(readDocumentPanelWidth()).toBe(300)
    expect(() => saveDocumentPanelWidth(310)).not.toThrow()
  })
})
