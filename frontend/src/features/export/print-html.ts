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
      // 页边距由内容自身提供：@page 设为 0 以避开浏览器自带的页眉页脚（日期、标题、地址），
      // 上下边距用重复的表头／表尾占位，使每页一致。
      const doc = frame.contentDocument
      const style = doc.createElement('style')
      style.textContent = '@page{size:A4;margin:0}@media print{body{padding:0 18mm}.print-sheet{width:100%;min-width:0;max-width:none;font-size:1em;border-collapse:collapse}.print-sheet>thead>tr>td>div,.print-sheet>tfoot>tr>td>div{height:16mm}.print-sheet>thead>tr>td,.print-sheet>tfoot>tr>td,.print-sheet>tbody>tr>td{border:0;padding:0}}'
      doc.head.append(style)
      const sheet = doc.createElement('table'); sheet.className = 'print-sheet'
      const spacer = (tag: 'thead' | 'tfoot') => { const part = doc.createElement(tag); part.innerHTML = '<tr><td><div></div></td></tr>'; return part }
      const body = doc.createElement('tbody'); const row = body.appendChild(doc.createElement('tr')); const cell = row.appendChild(doc.createElement('td'))
      cell.append(...Array.from(doc.body.childNodes))
      sheet.append(spacer('thead'), spacer('tfoot'), body); doc.body.append(sheet)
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
