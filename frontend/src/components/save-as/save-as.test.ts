import { describe, expect, it, vi } from 'vitest'
import { availableName, copyName, findAvailableDirectory, parentDirectory, splitExtension, validFileName } from './save-as'

describe('另存为', () => {
  it('保留最后一段扩展名，并选择可用的最小副本编号', () => {
    const name = copyName('会议/纪要.归档.md', '本地副本')
    expect(name).toBe('纪要.归档 (本地副本).md')
    expect(copyName('会议/纪要', '恢复副本')).toBe('纪要 (恢复副本)')
    expect(copyName('.笔记', '本地副本')).toBe('.笔记 (本地副本)')
    expect(availableName(name, new Set())).toBe(name)
    expect(availableName(name, new Set([name, '纪要.归档 (本地副本 3).md']))).toBe('纪要.归档 (本地副本 2).md')
    expect(availableName(name, new Set([name, '纪要.归档 (本地副本 2).md']))).toBe('纪要.归档 (本地副本 3).md')
    expect(splitExtension(name)).toEqual(['纪要.归档 (本地副本)', '.md'])
    const hidden = copyName('.笔记', '恢复副本')
    expect(availableName(hidden, new Set([hidden]))).toBe('.笔记 (恢复副本 2)')
  })

  it('拒绝空名、分隔符和系统保留名称', () => {
    for (const name of ['', '   ', '工作区/笔记.md', '工作区\\笔记.md', '.', '..', '.FOLIO', '.folio-tmp-42', 'CoM1.txt', 'NUL', 'conout$.md', 'LPT9', '笔记.']) expect(validFileName(name)).toBe(false)
    for (const name of ['会议纪要 (本地副本).md', '.笔记', 'COM10.txt', 'concept.md']) expect(validFileName(name)).toBe(true)
  })

  it('初始目录不存在时逐级回退，遇到非缺失错误不跳过', async () => {
    const missing = new Error('目录不存在')
    const read = vi.fn(async (path: string) => { if (path !== '父级') throw missing; return ['笔记.md'] })
    const isMissing = (error: unknown) => error === missing
    expect(parentDirectory('父级/子级/孙级/笔记.md')).toBe('父级/子级/孙级')
    await expect(findAvailableDirectory('父级/子级/孙级', read, isMissing)).resolves.toEqual({ directory: '父级', data: ['笔记.md'] })
    expect(read.mock.calls).toEqual([['父级/子级/孙级'], ['父级/子级'], ['父级']])
    const offline = new Error('网络中断')
    const readRoot = vi.fn(async (path: string) => { if (path) throw missing; return [] })
    await expect(findAvailableDirectory('已移走', readRoot, isMissing)).resolves.toEqual({ directory: '', data: [] })
    expect(readRoot.mock.calls).toEqual([['已移走'], ['']])
    const fail = vi.fn().mockRejectedValue(offline)
    await expect(findAvailableDirectory('父级/子级', fail, isMissing)).rejects.toBe(offline)
    expect(fail).toHaveBeenCalledTimes(1)
    await expect(findAvailableDirectory('', vi.fn().mockRejectedValue(missing), isMissing)).rejects.toBe(missing)
  })
})
