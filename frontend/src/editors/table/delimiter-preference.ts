import { delimiters, type Delimiter } from './delimited'

const key = (workspaceId: string, path: string) => `folio.table-delimiter.v1:${JSON.stringify([workspaceId, path])}`
export type DelimiterPreference = { override?: Delimiter; unavailable: boolean }

export function loadDelimiter(workspaceId: string, path: string): DelimiterPreference {
  try {
    const value = localStorage.getItem(key(workspaceId, path))
    return { override: delimiters.find(delimiter => delimiter === value), unavailable: false }
  } catch { return { unavailable: true } }
}

export function storeDelimiter(workspaceId: string, path: string, override?: Delimiter): DelimiterPreference {
  try {
    if (override === undefined) localStorage.removeItem(key(workspaceId, path))
    else localStorage.setItem(key(workspaceId, path), override)
    return { override, unavailable: false }
  } catch { return { override, unavailable: true } }
}
