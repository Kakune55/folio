import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import { fileURLToPath } from 'node:url'

const host = 'images.example.test:8443'
const address = `https://${host}/picture.png`
const fixture = fileURLToPath(new URL('../fixtures/preview.png', import.meta.url))
const artifacts = '../artifacts/external-images'

async function prepare(page: Page, content: string, second?: string, trustedHosts?: string[]) {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/')
  await page.getByLabel('账号', { exact: true }).fill('admin')
  await page.getByLabel('密码', { exact: true }).fill('folio-browser-test-password-2026')
  await page.getByRole('button', { name: '进入工作区' }).click()
  const account = page.getByRole('button', { name: '账号', exact: true })
  await expect(account).toBeVisible()
  const { csrfToken, id } = await (await page.request.get('/api/v1/auth/me')).json()
  if (trustedHosts) {
    await page.evaluate(({ id, trustedHosts }) => localStorage.setItem(`folio.trusted-image-hosts:${id}`, JSON.stringify(trustedHosts)), { id, trustedHosts })
    await page.reload()
  }
  const stamp = Date.now(), path = `外部图片-${stamp}.md`, other = `另一篇外部图片-${stamp}.md`
  const files = second ? [[path, content], [other, second]] : [[path, content]]
  for (const [file, content] of files) {
    expect((await page.request.post('/api/v1/files', { headers: { 'X-CSRF-Token': csrfToken }, data: { path: file, content } })).status()).toBe(201)
  }
  const open = async (file: string) => { await page.getByRole('button', { name: file, exact: true }).click() }
  await page.getByRole('button', { name: '刷新文件列表' }).click()
  await open(path)
  return { open, path, other }
}

async function openPrivacy(page: Page) {
  await page.getByRole('button', { name: '账号', exact: true }).click()
  await page.getByRole('menuitem', { name: '用户设置…', exact: true }).click()
  const nav = page.getByRole('navigation', { name: '用户设置', exact: true })
  await expect(nav.getByRole('button')).toHaveText(['账号', '存储', '隐私', '应用'])
  await nav.getByRole('button', { name: '隐私', exact: true }).click()
  await expect(page).toHaveURL(/\/user-setting\?tab=privacy$/)
  const settings = page.getByRole('main')
  await expect(settings.getByRole('heading', { name: '隐私', level: 2 })).toBeVisible()
  await expect(settings.getByRole('heading', { name: '自动加载外部图片的域名', level: 3 })).toBeVisible()
  return settings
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
  const { open, path, other } = await prepare(page, source, `![另一文档](${address})`)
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

  await page.getByRole('button', { name: '账号', exact: true }).click()
  await page.getByRole('menuitem', { name: '个性化…', exact: true }).click()
  const appearance = page.getByRole('dialog', { name: '个性化', exact: true })
  await expect(appearance.getByText(host, { exact: true })).toHaveCount(0)
  await appearance.getByRole('button', { name: '完成', exact: true }).click()

  const settings = await openPrivacy(page)
  await expect(settings.getByPlaceholder('筛选域名')).toHaveCount(0)
  await settings.getByRole('button', { name: `移除 ${host}`, exact: true }).click()
  await expect(settings.getByText('暂无', { exact: true })).toBeVisible()
  await expect(settings.getByRole('button', { name: '全部移除', exact: true })).toHaveCount(0)
  await page.getByRole('link', { name: '返回工作区', exact: true }).click()
  await expect(page).toHaveURL(/\/$/)
  await expect(placeholders).toHaveCount(2)
  await expect(imgs).toHaveCount(0)
  await page.reload(); await open(path)
  await expect(placeholders).toHaveCount(2)
  const saved = await (await page.request.get(`/api/v1/files/content?path=${encodeURIComponent(path)}`)).json()
  expect(saved.content).toBe(source)
})

test('隐私页保留导航，筛选并确认移除全部外部图片域名', async ({ page }) => {
  await page.route(`https://${host}/**`, route => route.fulfill({ path: fixture, contentType: 'image/png' }))
  const staticHost = 'static.example.test'
  const seeded = [staticHost, ...Array.from({ length: 7 }, (_, i) => `cdn${i + 1}.example.test`)]
  await prepare(page, `# 外部图片\n\n![一次加载](${address})\n\n![信任域名](https://${host}/other.png)`, undefined, seeded)
  const widgets = page.locator('.folio-preview-image'), imgs = widgets.locator('img')
  await widgets.getByRole('button', { name: '加载', exact: true }).first().click()
  await expect(imgs).toHaveCount(1)
  await widgets.getByRole('button', { name: '始终信任此域名' }).click()
  await expect(imgs).toHaveCount(2)

  const settings = await openPrivacy(page)
  const list = settings.getByRole('list', { name: '自动加载外部图片的域名' })
  const items = list.getByRole('listitem')
  await expect(items).toHaveCount(9)
  expect(await list.evaluate(element => element.scrollHeight > element.clientHeight && element.clientHeight === 8 * element.firstElementChild!.getBoundingClientRect().height)).toBe(true)
  await capture(page, settings, 'privacy-populated')

  const filter = settings.getByPlaceholder('筛选域名')
  await filter.fill('STATIC')
  await expect(items).toHaveText([staticHost])
  const clear = settings.getByRole('button', { name: '全部移除', exact: true })
  const confirmation = page.getByRole('dialog', { name: '全部移除', exact: true })
  await clear.click()
  await expect(confirmation).toHaveAccessibleDescription('将移除 9 个域名。')
  await confirmation.getByRole('button', { name: '取消', exact: true }).click()
  await expect(confirmation).toHaveCount(0)
  await expect(clear).toBeFocused()
  await expect(items).toHaveText([staticHost])
  await clear.click()
  await confirmation.getByRole('button', { name: '移除', exact: true }).click()
  await expect(confirmation).toHaveCount(0)
  await expect(settings.getByText('暂无', { exact: true })).toBeVisible()
  await expect(filter).toHaveCount(0)
  await expect(clear).toHaveCount(0)
  await page.getByRole('link', { name: '返回工作区', exact: true }).click()
  await expect(page).toHaveURL(/\/$/)
  await expect(widgets.locator('.folio-external-image')).toHaveCount(2)
  await expect(imgs).toHaveCount(0)

  await openPrivacy(page)
  await page.reload()
  await expect(page).toHaveURL(/\/user-setting\?tab=privacy$/)
  await expect(page.getByRole('button', { name: '隐私', exact: true })).toHaveAttribute('aria-current', 'page')
  await expect(settings.getByText('暂无', { exact: true })).toBeVisible()
  await capture(page, settings, 'privacy-empty')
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
