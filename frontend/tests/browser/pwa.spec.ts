import { expect, test } from '@playwright/test'

test('生产外壳可离线刷新，API 直连且不缓存', async ({ page, context }) => {
  const manifest = await page.request.get('/manifest.webmanifest')
  expect(manifest.ok()).toBe(true)
  expect(manifest.headers()['content-type']).toBe('application/manifest+json')
  expect(await manifest.json()).toMatchObject({ name: 'Folio', start_url: '/', scope: '/', display: 'standalone' })

  await page.goto('/')
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('href', '/manifest.webmanifest')
  await expect.poll(() => page.evaluate(() => navigator.serviceWorker.controller?.state)).toBe('activated')
  await page.getByLabel('账号', { exact: true }).fill('admin')
  await page.getByLabel('密码', { exact: true }).fill('folio-browser-test-password-2026')
  await page.getByRole('button', { name: '进入工作区' }).click()
  await expect(page.locator('.topbar')).toBeVisible()

  const apiURL = '/api/v1/auth/me'
  const response = page.waitForResponse(response => new URL(response.url()).pathname === apiURL)
  expect(await page.evaluate(async (url) => (await fetch(url)).status, apiURL)).toBe(200)
  expect((await response).fromServiceWorker()).toBe(false)
  const cachePaths = await page.evaluate(async () =>
    (await Promise.all((await caches.keys()).map(async name => (await (await caches.open(name)).keys()).map(request => new URL(request.url).pathname)))).flat())
  expect(cachePaths).toContain('/index.html')
  for (const extension of [/\.js$/, /\.css$/, /\.woff2$/]) expect(cachePaths.some(path => extension.test(path))).toBe(true)
  expect(cachePaths.some(path => path.startsWith('/api/'))).toBe(false)

  const banner = page.getByText('离线，无法连接服务器', { exact: true })
  const treeURL = '**/api/v1/workspace/tree?**'
  const refreshTree = page.getByRole('button', { name: '刷新文件列表' })
  await page.route(treeURL, route => route.abort('connectionreset'))
  await refreshTree.click()
  await expect(banner).toBeVisible()
  expect(await page.evaluate(() => navigator.onLine)).toBe(true)
  await page.unroute(treeURL)
  await refreshTree.click()
  await expect(banner).toHaveCount(0)

  await context.setOffline(true)
  await expect(page.locator('.topbar + .offline-banner')).toHaveText('离线，无法连接服务器')
  const navigation = await page.reload()
  expect(navigation?.fromServiceWorker()).toBe(true)
  await expect(page).toHaveTitle(/Folio/)
  await expect(banner).toBeVisible()
  expect(await page.evaluate(url => fetch(url).then(() => false, () => true), apiURL)).toBe(true)

  await context.setOffline(false)
  await expect(banner).toHaveCount(0)
})
