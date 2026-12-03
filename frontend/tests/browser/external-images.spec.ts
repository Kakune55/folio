import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import { fileURLToPath } from 'node:url'

const host = 'images.example.test:8443'
const address = `https://${host}/picture.png`
const fixture = fileURLToPath(new URL('../fixtures/preview.png', import.meta.url))
const artifacts = '../artifacts/external-images'

async function prepare(page: Page, content: string, second?: string) {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/')
  await page.getByLabel('密码', { exact: true }).fill('folio-browser-test-password-2026')
  await page.getByRole('button', { name: '进入工作区' }).click()
  const account = page.getByRole('button', { name: '账号', exact: true })
  await expect(account).toBeVisible()
  const { csrfToken } = await (await page.request.get('/api/v1/auth/me')).json()
  const stamp = Date.now(), path = `外部图片-${stamp}.md`, other = `另一篇外部图片-${stamp}.md`
  const files = second ? [[path, content], [other, second]] : [[path, content]]
  for (const [file, content] of files) {
    expect((await page.request.post('/api/v1/files', { headers: { 'X-CSRF-Token': csrfToken }, data: { path: file, content } })).status()).toBe(201)
  }
  const open = async (file: string) => { await page.getByRole('button', { name: file, exact: true }).click() }
  const settings = async () => {
    await account.click()
    await page.getByRole('menuitem', { name: '个性化…', exact: true }).click()
    return page.getByRole('dialog', { name: '个性化', exact: true })
  }
  await page.getByRole('button', { name: '刷新文件列表' }).click()
  await open(path)
  return { open, settings, path, other }
}

async function capture(page: Page, locator: Locator, name: string) {
  for (const theme of ['light', 'dark']) {
    await page.evaluate(theme => { document.documentElement.dataset.theme = theme }, theme)
    await locator.screenshot({ path: `${artifacts}/${name}-${theme}.png` })
  }
}

test('外部图片按文档一次加载，信任域名持久，移除后恢复占位', async ({ page }) => {
  const referers: (string | undefined)[] = []
  await page.route(`https://${host}/**`, route => {
    referers.push(route.request().headers().referer)
    return route.fulfill({ path: fixture, contentType: 'image/png' })
  })
  const source = `# 外部图片\n\n![外部图片](//${host.toUpperCase()}/picture.png)\n\n![同一个地址](${address})`
  const { open, settings, path, other } = await prepare(page, source, `![另一文档](${address})`)
  const widgets = page.locator('.folio-preview-image'), imgs = widgets.locator('img')
  const placeholders = widgets.locator('.folio-external-image')
  const load = widgets.getByRole('button', { name: '加载', exact: true })
  await expect(placeholders).toHaveCount(2)
  await expect(placeholders.first()).toHaveText(`${host}加载始终信任此域名`)
  await expect(imgs).toHaveCount(0)
  await capture(page, placeholders.first(), 'placeholder')
  expect(referers).toHaveLength(0)

  await load.first().click()
  await expect(imgs).toHaveCount(2)
  await expect(imgs.first()).toHaveAttribute('referrerpolicy', 'no-referrer')
  await expect(imgs.first()).toHaveAttribute('loading', 'lazy')
  await expect(imgs.first()).toHaveAttribute('decoding', 'async')
  expect(await imgs.first().getAttribute('crossorigin')).toBeNull()
  const preview = widgets.getByRole('button', { name: '放大图片：外部图片', exact: true })
  await expect(preview).toBeEnabled()
  expect(referers).not.toHaveLength(0)
  expect(referers.every(value => value === undefined)).toBe(true)
  await preview.click()
  const canvas = page.getByRole('dialog', { name: '图片预览' })
  await expect(canvas.getByRole('button', { name: '原始尺寸' })).toBeEnabled()
  await expect(canvas.getByRole('button', { name: '普通笔', exact: true })).toBeEnabled()
  await expect(canvas.getByRole('button', { name: '导出标注' })).toHaveCount(0)
  await canvas.getByRole('button', { name: '关闭图片预览' }).click()

  await open(other)
  await expect(load).toHaveCount(1)
  await expect(imgs).toHaveCount(0)
  await widgets.getByRole('button', { name: '始终信任此域名' }).click()
  await expect(imgs).toHaveCount(1)
  await page.reload()
  await open(path)
  await expect(imgs).toHaveCount(2)
  await expect(placeholders).toHaveCount(0)

  const dialog = await settings()
  await expect(dialog.getByText('已信任的图片域名', { exact: true })).toBeVisible()
  await capture(page, dialog, 'trusted-hosts')
  await dialog.getByRole('button', { name: `移除 ${host}` }).click()
  await expect(dialog.getByText('已信任的图片域名', { exact: true })).toHaveCount(0)
  await dialog.getByRole('button', { name: '完成' }).click()
  await expect(placeholders).toHaveCount(2)
  await expect(imgs).toHaveCount(0)
  await page.reload(); await open(path)
  await expect(placeholders).toHaveCount(2)
  const saved = await (await page.request.get(`/api/v1/files/content?path=${encodeURIComponent(path)}`)).json()
  expect(saved.content).toBe(source)
})

test('外部图片失败仅重试原地址，其他协议保持拒绝', async ({ page }) => {
  let requests = 0
  await page.route(address, route => ++requests === 1 ? route.abort() : route.fulfill({ path: fixture, contentType: 'image/png' }))
  await prepare(page, `# 外部图片\n\n![重试](${address})\n\n![其他](file:///tmp/image.png)\n\n![非图片](data:text/plain,hello)\n\n![脚本](javascript:alert%281%29)`)
  await expect(page.getByText('不支持外部图片地址，源码已保留。', { exact: true })).toHaveCount(3)
  const widget = page.locator('.folio-preview-image').first()
  await widget.getByRole('button', { name: '加载', exact: true }).click()
  await expect(widget.getByRole('alert')).toContainText('图片加载失败')
  await widget.getByRole('button', { name: '重试图片' }).click()
  await expect(widget.getByRole('button', { name: '放大图片：重试' })).toBeEnabled()
  expect(requests).toBe(2)
})
