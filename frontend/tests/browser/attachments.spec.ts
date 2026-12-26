import { test, expect } from '@playwright/test'
import type { Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

const fixture = (name: string) => fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url))

test('超限上传前提示类型上限与剩余配额，代理 413 保留具体原因', async ({ page }) => {
  await login(page)
  let count = 0
  await page.route('**/api/v1/settings', (route) => route.fulfill({ json: { limits: { image: 4, pdf: 8, attachment: 16 } } }))
  let remaining = 100
  await page.route('**/api/v1/workspace/usage', (route) => route.fulfill({ json: { used: 0, quota: remaining } }))
  await page.route('**/api/v1/uploads?**', (route) => { count++; return route.fulfill({ status: 413, contentType: 'text/html', body: '<h1>Too large</h1>' }) })
  const input = page.getByLabel('上传附件文件', { exact: true })
  for (const [name, size, message] of [['large.bin', 17, '附件上传上限 16 B'], ['large.png', 5, '图片上传上限 4 B'], ['large.pdf', 9, 'PDF上传上限 8 B']] as const) {
    await input.setInputFiles({ name, mimeType: 'application/octet-stream', buffer: Buffer.alloc(size) })
    await expect(page.locator('.upload-failure').filter({ hasText: name })).toContainText(message)
  }
  expect(count).toBe(0)
  remaining = 1
  await input.setInputFiles({ name: 'quota.bin', mimeType: 'application/octet-stream', buffer: Buffer.alloc(2) })
  await expect(page.locator('.upload-failure').filter({ hasText: 'quota.bin' })).toContainText('工作区仅剩 1 B')
  expect(count).toBe(0)
  remaining = 100
  await input.setInputFiles({ name: 'proxy.bin', mimeType: 'application/octet-stream', buffer: Buffer.alloc(2) })
  await expect(page.locator('.upload-failure').filter({ hasText: 'proxy.bin' })).toContainText('服务器或代理拒绝了上传')
  expect(count).toBe(1)
  await expect(page.getByRole('button', { name: '下载待上传原件 proxy.bin' })).toBeVisible()
})
async function login(page: Page) {
  await page.goto('/')
  await page.getByLabel('账号', { exact: true }).fill('admin')
  await page.getByLabel('密码', { exact: true }).fill('folio-browser-test-password-2026')
  await page.getByRole('button', { name: '进入工作区' }).click()
  await expect(page.getByRole('button', { name: '账号', exact: true })).toBeVisible()
}

test('浏览器原生预览位图、音视频并支持范围请求', async ({ page }) => {
  await login(page)
  const prefix = `原生-${Date.now()}`
  for (const [fixtureName, kind] of [['native.avif', 'img'], ['native.bmp', 'img'], ['native.ico', 'img'], ['native.mp4', 'video'], ['silence.wav', 'audio']]) {
    const name = `${prefix}-${fixtureName}`
    const buffer = await readFile(fixture(fixtureName))
    await page.getByLabel('上传附件文件').setInputFiles({ name, mimeType: 'application/octet-stream', buffer })
    await page.getByRole('button', { name, exact: true }).click()
    if (kind === 'img') {
      await expect(page.getByRole('img', { name })).toHaveJSProperty('naturalWidth', 16)
    } else {
      const media = page.locator(kind)
      await expect(media).toBeVisible()
      await expect.poll(() => media.evaluate(node => (node as HTMLMediaElement).duration)).toBeGreaterThan(0)
      await expect(media).toHaveJSProperty('controls', true)
      const response = await page.request.get((await media.getAttribute('src'))!, { headers: { Range: 'bytes=0-15' } })
      expect(response.status()).toBe(206)
      expect(await response.body()).toEqual(buffer.subarray(0, 16))
    }
  }
})

test('HTML 和 SVG 静态预览隔离脚本、导航和外部请求，关闭后保留源码', async ({ page }) => {
  await login(page)
  const requests: string[] = []
  await page.route('**/blocked-preview**', route => { requests.push(route.request().url()); return route.abort() })
  for (const [ext, source] of [
    ['html', '<meta http-equiv="refresh" content="0;url=/blocked-preview"><h1>静态标题</h1><script>parent.postMessage("abc","*")</script><img src="/blocked-preview"><a href="/blocked-preview">跳转</a><style>body{background:url(/blocked-preview)}</style>'],
    ['svg', '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><text x="5" y="30">静态标题</text><image href="/blocked-preview"/><script>alert(1)</script></svg>'],
  ]) {
    const name = `隔离-${Date.now()}.${ext}`
    await page.getByLabel('上传附件文件').setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(source) })
    await page.getByRole('button', { name, exact: true }).click()
    const editor = page.getByRole('textbox', { name: '源码编辑器' })
    if (ext === 'html') {
      await editor.press('Control+End')
      await page.keyboard.insertText('<p>当前')
      await page.keyboard.insertText('草稿</p>')
    }
    await page.getByRole('button', { name: '静态预览' }).click()
    const frame = page.locator('iframe[title="静态预览"]')
    await expect(frame).toHaveAttribute('sandbox', '')
    await expect(frame.contentFrame().locator(ext === 'html' ? 'h1' : 'svg text')).toHaveText('静态标题')
    if (ext === 'html') await expect(frame.contentFrame().locator('p')).toHaveText('当前草稿')
    await expect(frame.contentFrame().locator('script, a, [onload], meta[http-equiv="refresh"]')).toHaveCount(0)
    await page.getByRole('button', { name: '关闭预览' }).click()
    await expect(editor).toContainText('<script>')
    expect(requests).toEqual([])
  }
})

test('上传图片、PDF 和未知附件，类型安全预览与原始下载', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await login(page)
  const prefix = `附件-${Date.now()}`
  const png = await readFile(fixture('preview.png'))
  const pdf = await readFile(fixture('preview.pdf'))
  for (const file of [{ name: `${prefix}.png`, mimeType: 'image/png', buffer: png }, { name: `${prefix}.pdf`, mimeType: 'application/pdf', buffer: pdf }, { name: `${prefix}.zip`, mimeType: 'application/zip', buffer: Buffer.from([0x50, 0x4b, 0, 0, 1]) }]) {
    await page.getByLabel('上传附件文件').setInputFiles(file)
    await expect(page.getByRole('button', { name: file.name, exact: true })).toBeVisible()
  }
  await page.getByRole('button', { name: `${prefix}.png`, exact: true }).click()
  const image = page.getByRole('img', { name: `${prefix}.png` })
  await expect(image).toBeVisible()
  expect(await image.evaluate((element: HTMLImageElement) => element.naturalWidth)).toBe(320)
  const preview = page.waitForResponse(r => r.request().isNavigationRequest() && r.url().includes('/files/preview'))
  await page.getByRole('button', { name: `${prefix}.pdf`, exact: true }).click()
  const viewer = page.getByTitle(`PDF：${prefix}.pdf`)
  await expect(viewer).toBeVisible()
  const response = await preview
  expect(response.ok()).toBe(true)
  expect(response.headers()['content-type']).toBe('application/pdf')
  expect(response.headers()['content-disposition']).toMatch(/^inline/)
  await expect(viewer).toHaveJSProperty('src', response.url())
  await page.waitForLoadState('load')
  await page.screenshot({ path: 'test-results/pdf-preview.png' })
  await page.getByRole('button', { name: `${prefix}.zip`, exact: true }).click()
  await expect(page.getByRole('heading', { name: '此类型提供下载' })).toBeVisible()
  const pending = page.waitForEvent('download')
  await page.getByRole('link', { name: '下载文件', exact: true }).first().click()
  expect(await readFile((await (await pending).path())!)).toEqual(Buffer.from([0x50, 0x4b, 0, 0, 1]))
  expect(errors).toEqual([])
})

test('图片粘贴完成后使用标准相对路径，切换文件不丢链接', async ({ page }) => {
  await login(page)
  const name = `图片笔记-${Date.now()}.md`
  await page.getByRole('button', { name: '新建笔记', exact: true }).first().click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('名称', { exact: true }).fill(name)
  await dialog.getByRole('button', { name: '创建', exact: true }).click()
  const rich = page.getByRole('textbox', { name: 'Markdown 编辑器', exact: true })
  await rich.fill('粘贴图片测试')
  const principal = await (await page.request.get('/api/v1/auth/me')).json()
  const other = `图片切换-${Date.now()}.json`
  expect((await page.request.post('/api/v1/files', { headers: { 'X-CSRF-Token': principal.csrfToken }, data: { path: other, content: '{}' } })).status()).toBe(201)
  await page.getByRole('button', { name: '刷新文件列表' }).click()
  await expect(page.getByRole('button', { name: other, exact: true })).toBeVisible()
  await page.route('**/api/v1/uploads?**', async (route) => { await new Promise((resolve) => setTimeout(resolve, 600)); await route.continue() })
  const png = await readFile(fixture('preview.png'))
  await rich.evaluate((element, data) => {
    const transfer = new DataTransfer()
    transfer.items.add(new File([new Uint8Array(data)], '中文截图.png', { type: 'image/png' }))
    element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }))
  }, [...png])
  await expect(page.locator('.save-status')).toHaveText('正在上传图片…')
  await page.getByRole('button', { name: '源码', exact: true }).click()
  await page.getByRole('button', { name: other, exact: true }).click()
  await expect(page.getByRole('textbox', { name: '源码编辑器' })).toHaveText('{}')
  await page.getByRole('tab', { name, exact: true }).click()
  await expect(page.getByRole('textbox', { name: '源码编辑器' })).toContainText('![中文截图.png](./image-')
  await expect(page.locator('.save-status')).toHaveText('已保存')
  const content = await (await page.request.get(`/api/v1/files/content?path=${encodeURIComponent(name)}`)).json()
  expect(content.content).not.toContain('/api/')
  expect(content.content).toContain('![中文截图.png](./image-')
  await page.getByRole('button', { name: '实时预览', exact: true }).click()
  await expect(page.locator('.folio-preview-image img')).toBeVisible()
  await expect.poll(async () => page.locator('.folio-preview-image img').evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(320)
  await page.unroute('**/api/v1/uploads?**')
  await rich.click()
  await page.keyboard.press('Control+End')
  await rich.evaluate((element, data) => {
    const transfer = new DataTransfer(); transfer.items.add(new File([new Uint8Array(data)], '第二张.png', { type: 'image/png' }))
    element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }))
  }, [...png])
  await expect(page.locator('.folio-preview-image img')).toHaveCount(2)
  await expect(page.locator('.save-status')).toHaveText('已保存')
  await page.getByRole('button', { name: '源码', exact: true }).click()
  const source = page.getByRole('textbox', { name: '源码编辑器' })
  await source.click(); await page.keyboard.press('Control+End')
  await source.evaluate((element, data) => {
    const transfer = new DataTransfer(); transfer.items.add(new File([new Uint8Array(data)], '源码图片.png', { type: 'image/png' }))
    element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }))
  }, [...png])
  await expect(source).toContainText('![源码图片.png](./image-')
  await expect(page.locator('.save-status')).toHaveText('已保存')
})
