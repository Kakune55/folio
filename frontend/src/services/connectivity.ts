let networkFailed = false
const listeners = new Set<() => void>()
const notify = () => listeners.forEach(listener => listener())

export function setNetworkFailed(failed: boolean) {
  if (networkFailed !== failed) { networkFailed = failed; notify() }
}

export const isOffline = () => networkFailed || globalThis.navigator?.onLine === false
export function subscribeConnectivity(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

if (typeof window !== 'undefined') {
  window.addEventListener('offline', notify)
  window.addEventListener('online', () => { networkFailed = false; notify() })
}

export async function apiFetch(url: string, init: RequestInit) {
  try {
    const response = await fetch(url, init)
    setNetworkFailed(false)
    return response
  } catch (error) {
    if (error instanceof TypeError && !init.signal?.aborted) setNetworkFailed(true)
    throw error
  }
}
