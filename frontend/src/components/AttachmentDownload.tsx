import type { ComponentProps } from 'react'
import { apiFetch } from '../services/connectivity'
import { notify } from '../stores/notifications'

export function AttachmentDownload({ href, onClick, ...props }: ComponentProps<'a'> & { href: string }) {
  return <a {...props} href={href} download onClick={event => {
    onClick?.(event)
    if (event.defaultPrevented) return
    event.preventDefault()
    void (async () => {
      try {
        // 不把原件载入页面内存；实际下载仍使用浏览器的原生流式下载。
        const response = await apiFetch(href, { headers: { 'X-Folio-Traffic-Check': '1' } })
        if (!response.ok) {
          const problem = await response.json().catch(() => undefined)
          throw new Error(problem?.error?.message ?? '下载失败，请重试。')
        }
        await response.body?.cancel()
        const link = document.createElement('a'); link.href = href; link.download = ''; link.click()
      } catch (error) { notify.error(error instanceof Error ? error.message : '下载失败，请重试。') }
    })()
  }} />
}
