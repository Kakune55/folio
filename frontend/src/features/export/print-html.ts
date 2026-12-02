export function printHTML(html: string) {
  return new Promise<void>((resolve, reject) => {
    const frame = document.createElement('iframe')
    frame.title = '打印 Markdown'; frame.tabIndex = -1
    frame.setAttribute('aria-hidden', 'true')
    frame.setAttribute('sandbox', 'allow-same-origin allow-modals')
    frame.style.cssText = 'position:absolute;width:0;height:0;border:0'
    const timeout = setTimeout(() => { frame.remove(); reject(new Error('打印页面加载超时')) }, 15000)
    frame.addEventListener('load', () => {
      clearTimeout(timeout)
      const target = frame.contentWindow
      if (!target || !frame.contentDocument?.querySelector('main')) {
        frame.remove(); reject(new Error('打印页面加载失败')); return
      }
      // afterprint 也在取消时触发；为未派发事件的浏览器保留兜底清理。
      const cleanup = setTimeout(() => frame.remove(), 5 * 60 * 1000)
      const remove = () => { clearTimeout(cleanup); frame.remove() }
      target.addEventListener('afterprint', remove, { once: true })
      try { target.print(); resolve() } catch (error) { remove(); reject(error) }
    }, { once: true })
    // srcdoc 会继承工作台的基址；只允许打印内嵌位图，避免把原相对地址请求到应用中。
    frame.srcdoc = html.replace('img-src data: http: https:', 'img-src data:')
    document.body.append(frame)
  })
}
