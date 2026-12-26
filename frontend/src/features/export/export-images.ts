import { resolveFileLink } from '../../editors/bridge'
import { ApiError, exportImageURL } from '../../services/api'
import { apiFetch } from '../../services/connectivity'

export const imageTypes = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif', 'image/bmp', 'image/x-icon'])
export const imageLimit = 5 * 1024 ** 2
export const totalImageLimit = 20 * 1024 ** 2
export type ImageLoader = (path: string, limit: number) => Promise<Blob | undefined>

// 使用与预览相同的认证位图接口；不跟随重定向，也不在浏览器中读入超限响应。
export const loadExportImage: ImageLoader = async (path, limit) => {
  const response = await apiFetch(exportImageURL(path), { redirect: 'error', signal: AbortSignal.timeout(10000) })
  if (response.status === 429) {
    const body = await response.json()
    throw new ApiError(429, body.error.code, body.error.message)
  }
  const type = response.headers.get('Content-Type')?.split(';', 1)[0] ?? ''
  if (!response.ok || !imageTypes.has(type) || Number(response.headers.get('Content-Length')) > limit) {
    await response.body?.cancel()
    return
  }
  if (!response.body) return
  const reader = response.body.getReader(), chunks: BlobPart[] = []
  let bytes = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) return new Blob(chunks, { type })
      bytes += value.byteLength
      if (bytes > limit) { await reader.cancel(); return }
      chunks.push(new Uint8Array(value))
    }
  } finally { reader.releaseLock() }
}

export function exportImageEmbedder(documentPath: string, load: ImageLoader) {
  let remaining = totalImageLimit
  const cache = new Map<string, { url: string; size: number } | undefined>()
  return async (href: string) => {
    try {
      const path = resolveFileLink(documentPath, href)
      if (!cache.has(path)) {
        if (cache.size >= 128 || remaining === 0) return
        cache.set(path, undefined)
        const limit = Math.min(remaining, imageLimit)
        const blob = await load(path, limit)
        if (!blob?.size || blob.size > limit || !imageTypes.has(blob.type)) return
        const bytes = new Uint8Array(await blob.arrayBuffer())
        let binary = ''
        for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192))
        cache.set(path, { url: `data:${blob.type};base64,${btoa(binary)}`, size: blob.size })
      }
      const image = cache.get(path)
      if (image && image.size <= remaining) { remaining -= image.size; return image.url }
    } catch (error) {
      if (error instanceof ApiError && error.code === 'traffic_exceeded') throw error
      // 无法嵌入时由导出文档统一提示，保留原地址。
    }
  }
}
