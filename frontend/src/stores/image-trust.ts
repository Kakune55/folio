export function externalImageURL(source: string) {
  const address = source.trim()
  if (!/^(?:https?:|\/\/)/i.test(address)) return
  try { return new URL(address.startsWith('//') ? `https:${address}` : address) }
  catch { return undefined }
}

export function createImageTrust(userId: string, onStorageError?: () => void) {
  // 当前服务端没有用户偏好接口；同一浏览器的不同账号分别保存。
  const key = `folio.trusted-image-hosts:${userId}`
  let hosts: readonly string[] = []
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(key) ?? '[]')
    if (Array.isArray(saved)) hosts = [...new Set(saved.filter((host): host is string =>
      typeof host === 'string' && (externalImageURL(`https://${host}`)?.host === host || externalImageURL(`http://${host}`)?.host === host)))].sort()
  } catch { /* 存储不可读时默认不信任。 */ }
  const listeners = new Set<() => void>()
  const revocations = new Map<string, number>()
  const update = (next: string[]) => {
    hosts = next.sort()
    try { localStorage.setItem(key, JSON.stringify(hosts)) }
    catch { onStorageError?.() }
    for (const listener of listeners) listener()
  }
  const revoke = (removed: readonly string[], next: string[]) => {
    for (const host of removed) revocations.set(host, (revocations.get(host) ?? 0) + 1)
    update(next)
  }
  return {
    snapshot: () => hosts,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    trust: (host: string) => { if (!hosts.includes(host)) update([...hosts, host]) },
    remove: (host: string) => { if (hosts.includes(host)) revoke([host], hosts.filter(value => value !== host)) },
    clear: () => { if (hosts.length) revoke(hosts, []) },
    revocation: (host: string) => revocations.get(host) ?? 0,
  }
}

export function createDocumentImageLoads(trust: ReturnType<typeof createImageTrust>) {
  // 移除域名时，一并撤销已打开文档中该域名旧的一次加载授权。
  const approved = new Map<string, number>()
  const listeners = new Set<() => void>()
  return {
    allowed: (url: URL) => approved.get(url.href) === trust.revocation(url.host) || trust.snapshot().includes(url.host),
    load: (url: URL) => {
      approved.set(url.href, trust.revocation(url.host))
      for (const listener of listeners) listener()
    },
    trust: (url: URL) => trust.trust(url.host),
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      const unsubscribe = trust.subscribe(listener)
      return () => { listeners.delete(listener); unsubscribe() }
    },
  }
}
