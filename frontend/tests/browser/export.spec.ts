import { expect, test, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'

async function openNote(page: Page, content: string, image = false) {
  await page.goto('/')
  await page.getByLabel('账号', { exact: true }).fill('admin')
  await page.getByLabel('密码', { exact: true }).fill('folio-browser-test-password-2026')
  await page.getByRole('button', { name: '进入工作区' }).click()
  await expect(page.getByRole('button', { name: '账号', exact: true })).toBeVisible()
  const me = await (await page.request.get('/api/v1/auth/me')).json()
  const headers = { 'X-CSRF-Token': me.csrfToken }
  const name = `导出-${Date.now()}`
  if (image) {
    const buffer = await readFile('tests/fixtures/preview.png')
    expect((await page.request.post('/api/v1/uploads?image=true', { headers, multipart: { file: { name: `${name}.png`, mimeType: 'image/png', buffer } } })).status()).toBe(201)
  }
  expect((await page.request.post('/api/v1/files', { headers, data: { path: `${name}.md`, content: content.replace('{image}', `${name}.png`) } })).status()).toBe(201)
  await page.getByRole('button', { name: '刷新文件列表' }).click()
  await page.getByRole('button', { name: `${name}.md`, exact: true }).click()
  await expect(page.getByRole('textbox', { name: 'Markdown 编辑器', exact: true })).toBeVisible()
  return name
}

test('下载菜单包含三项，HTML 独立渲染且不会写入原文', async ({ page, context }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.emulateMedia({ colorScheme: 'dark' })
  const name = await openNote(page, [
    '# 项目笔记', '一次 Markdown 导出预览。', '## 发布进度',
    '| 项目 | 状态 |\n| :--- | ---: |\n| 正文 | **完成** |\n| 位图 | 已嵌入 |',
    '> [!NOTE]\n> 公式 $x^2+y^2=z^2$ 与图表也已渲染。', '![示意图]({image})',
    '```mermaid\nflowchart LR\n  A[Markdown] --> B[HTML]\n  A --> C[PDF]\n```',
    '<script>document.body.textContent = "不应执行"</script>',
  ].join('\n\n'), true)
  let writes = 0
  page.on('request', request => { if (request.method() === 'PUT') writes++ })
  await page.getByRole('button', { name: '下载', exact: true }).click()
  const menu = page.getByRole('menu')
  await expect(menu.getByRole('menuitem')).toHaveText(['原文 .md', 'HTML', 'PDF'])
  await expect(menu.getByRole('menuitem', { name: 'HTML' })).not.toHaveAttribute('title', /含未保存修改/)
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  if (process.env.FOLIO_EXPORT_SCREENSHOTS) await page.screenshot({ path: '/tmp/export-menu.png' })
  const event = page.waitForEvent('download')
  await menu.getByRole('menuitem', { name: 'HTML' }).click()
  const download = await event
  expect(download.suggestedFilename()).toBe(`${name}.html`)
  const target = info.outputPath('export.html')
  await download.saveAs(target)
  const html = await readFile(target, 'utf8')
  expect(html).toContain('<table>'); expect(html).toContain('src="data:image/png;base64,')
  expect(html).not.toMatch(/<script\b/i)
  const artifact = await context.newPage()
  await artifact.emulateMedia({ colorScheme: 'light' })
  await artifact.goto(pathToFileURL(target).href)
  await expect(artifact).toHaveTitle('项目笔记')
  await expect(artifact.getByRole('cell', { name: '完成' })).toBeVisible()
  const graph = artifact.locator('figure.diagram svg')
  await expect(graph).toHaveAttribute('viewBox', /^\d/)
  await expect(graph.locator('.node rect').first()).toBeVisible()
  await expect(graph.locator('.flowchart-link').first()).toHaveAttribute('d', /^M/)
  await expect.poll(() => artifact.getByAltText('示意图').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(320)
  await expect(artifact.locator('math')).toBeVisible()
  if (process.env.FOLIO_EXPORT_SCREENSHOTS) await artifact.screenshot({ path: '/tmp/export-html.png', fullPage: true })
  await artifact.close()
  expect(writes).toBe(0)
})

test('PDF 用受限 iframe 打印当前草稿，打印后清理', async ({ page }) => {
  await page.addInitScript(() => {
    const descriptor = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'contentWindow')!
    Object.defineProperty(HTMLIFrameElement.prototype, 'contentWindow', {
      ...descriptor,
      get(this: HTMLIFrameElement) {
        const target = descriptor.get!.call(this) as Window
        if (this.title === '打印 Markdown' && target) target.print = () => {
          document.body.dataset.printed = target.document.querySelector('main h1')?.textContent ?? ''
          document.body.dataset.printSandbox = this.getAttribute('sandbox') ?? ''
          target.dispatchEvent(new Event('afterprint'))
        }
        return target
      },
    })
  })
  const name = await openNote(page, '# 磁盘版本')
  // 保持磁盘版本不变，避免自动保存计时影响菜单的 dirty 断言。
  await page.route('**/api/v1/files/content?**', route => route.request().method() === 'PUT' ? route.abort() : route.continue())
  await page.getByRole('button', { name: '源码', exact: true }).click()
  await page.getByRole('textbox', { name: '源码编辑器' }).fill('# 当前草稿')
  await page.getByRole('button', { name: '下载', exact: true }).click()
  const pdf = page.getByRole('menuitem', { name: 'PDF' })
  await expect(pdf).toHaveAttribute('title', /含未保存修改/)
  await pdf.click()
  await expect(page.locator('body')).toHaveAttribute('data-printed', '当前草稿')
  await expect(page.locator('body')).toHaveAttribute('data-print-sandbox', 'allow-same-origin allow-modals')
  await expect(page.locator('iframe[title="打印 Markdown"]')).toHaveCount(0)
  expect((await (await page.request.get(`/api/v1/files/content?path=${encodeURIComponent(`${name}.md`)}`)).json()).content).toBe('# 磁盘版本')
})
