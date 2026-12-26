import * as Dialog from '@radix-ui/react-dialog'
import { Eye, X } from 'lucide-react'
import { useState } from 'react'
import DOMPurify from 'dompurify'
import { Button } from '../components/ui/button'
import { DialogContent } from '../components/ui/dialog-content'

const policy = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"

function previewDocument(source: string) {
  // 在惰性模板中解析，避免清理前发起图片、框架等请求。
  const template = document.createElement('template')
  template.innerHTML = source
  for (const node of template.content.querySelectorAll('*')) {
    for (const attr of [...node.attributes]) {
      if (['src', 'srcset', 'poster', 'background', 'data', 'action', 'formaction', 'ping'].includes(attr.localName) ||
          (attr.localName === 'href' && !attr.value.startsWith('#'))) node.removeAttributeNode(attr)
    }
  }
  const html = DOMPurify.sanitize(template.content, {
    USE_PROFILES: { html: true, svg: true, svgFilters: true },
    FORBID_TAGS: ['meta', 'base', 'link', 'form', 'a', 'area', 'iframe', 'object', 'embed', 'foreignObject', 'animate', 'animateMotion', 'animateTransform', 'set'],
  })
  return `<!doctype html><meta http-equiv="Content-Security-Policy" content="${policy}"><style>body{overflow-wrap:anywhere}svg{max-width:100%;height:auto}</style>${html}`
}

function PreviewFrame({ readSource }: { readSource: () => string }) {
  // 弹窗挂载时读取一次，包含尚未保存、未触发 React 重绘的输入。
  const [document] = useState(() => {
    const source = readSource()
    if (source.length > 1_000_000) return ''
    try { return previewDocument(source) }
    catch { return '' }
  })
  return document ? <iframe sandbox="" referrerPolicy="no-referrer" title="静态预览" srcDoc={document} /> :
    <p role="alert">无法预览，内容过大或解析失败。请查看源码或下载文件。</p>
}

export function MarkupPreview({ path, readSource }: { path: string; readSource: () => string }) {
  if (!/\.(html?|svg)$/i.test(path)) return null
  return <Dialog.Root>
    <Dialog.Trigger asChild><Button size="icon" title="静态预览" aria-label="静态预览"><Eye size={16} /></Button></Dialog.Trigger>
    <Dialog.Portal>
      <Dialog.Overlay className="dialog-overlay" />
      <DialogContent className="dialog-content markup-preview">
        <header><Dialog.Title>{path}</Dialog.Title><Dialog.Close asChild><Button size="icon" aria-label="关闭预览"><X size={16} /></Button></Dialog.Close></header>
        <Dialog.Description>仅显示静态内容，已禁用脚本、表单和外部资源。</Dialog.Description>
        <PreviewFrame readSource={readSource} />
      </DialogContent>
    </Dialog.Portal>
  </Dialog.Root>
}
