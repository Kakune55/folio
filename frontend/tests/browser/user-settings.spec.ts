import { test, expect } from '@playwright/test'
import type { Page, Playwright } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { mkdir, readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { setTimeout as wait } from 'node:timers/promises'
import type { StorageDetails } from '../../src/services/api'

test('数据设置原生下载 ZIP；抹除需验证、可取消且不删除账号', async ({ page }) => {
  test.setTimeout(100_000)
  const adminPassword = 'folio-browser-test-password-2026'
  const username = `data-${Date.now()}`, password = 'folio-data-test-password'
  const admin = await page.request.post('/api/v1/auth/login', { data: { username: 'admin', password: adminPassword } })
  expect(admin.ok()).toBeTruthy()
  const created = await page.request.post('/api/v1/admin/users', { headers: { 'X-CSRF-Token': (await admin.json()).csrfToken }, data: { username, password, enabled: true, quota: 1 << 20, trafficQuota: 0 } })
  expect(created.status()).toBe(201)
  const login = async () => {
    await page.getByLabel('账号', { exact: true }).fill(username)
    await page.getByLabel('密码', { exact: true }).fill(password)
    await page.getByRole('button', { name: '进入工作区' }).click()
    await expect(page.getByRole('button', { name: '账号', exact: true })).toBeVisible()
  }
  await page.context().clearCookies()
  await page.goto('/')
  await login()
  const principal = await (await page.request.get('/api/v1/auth/me')).json()
  const headers = { 'X-CSRF-Token': principal.csrfToken }
  const file = await page.request.post('/api/v1/files', { headers, data: { path: 'archive.md', content: 'raw\r\nbytes\r\n' } })
  expect(file.status()).toBe(201)
  await page.goto('/user-setting?tab=data')
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: '导出工作区' }).click()])
  expect(download.suggestedFilename()).toMatch(new RegExp(`^folio-${username}-\\d{8}\\.zip$`))
  const zipPath = await download.path()
  expect(zipPath).toBeTruthy()
  const unzipped = execFileSync(process.platform === 'win32' ? 'python' : 'python3', ['-c', 'import sys, zipfile; z = zipfile.ZipFile(sys.argv[1]); sys.stdout.buffer.write(z.read("archive.md"))', zipPath!])
  expect(unzipped.toString()).toBe('raw\r\nbytes\r\n')

  const tabKey = `folio.tabs.v1:${principal.id}:${principal.workspaceId}`
  await page.evaluate(async ({ scope, tabKey }) => {
    localStorage.setItem(tabKey, JSON.stringify({ version: 1, paths: ['archive.md'], activePath: 'archive.md' }))
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('folio-recovery', 1)
      request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error)
    })
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('drafts', 'readwrite')
      tx.objectStore('drafts').put({ id: 'erase-draft', scope })
      tx.objectStore('drafts').put({ id: 'other-draft', scope: 'other-user' })
      tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error)
    })
    db.close()
  }, { scope: principal.workspaceId, tabKey })

  await page.clock.install()
  const trigger = page.getByRole('button', { name: '抹除账号数据' })
  const dialog = page.getByRole('dialog', { name: '抹除账号数据？' })
  const confirm = () => dialog.getByRole('button', { name: '抹除', exact: true }).click()
  await trigger.click()
  await dialog.getByLabel('当前密码').fill('wrong-password')
  await confirm()
  await expect(dialog.getByRole('alert')).toHaveText('当前密码不正确')
  await dialog.getByLabel('当前密码').fill(password)
  await confirm()
  await expect(dialog.getByRole('button', { name: /^抹除（\d+s）$/ })).toBeDisabled()
  await page.clock.fastForward(1000)
  await expect(dialog.getByRole('button', { name: /^抹除（5\ds）$/ })).toBeVisible()
  await page.mouse.click(4, 4)
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: '取消' }).click()
  await page.clock.fastForward(60_000)
  await expect(dialog).toBeHidden()
  const tree = async () => (await (await page.request.get('/api/v1/workspace/tree')).json()).entries
  expect(await tree()).toEqual([expect.objectContaining({ path: 'archive.md' })])

  await trigger.click()
  await dialog.getByLabel('当前密码').fill(password)
  await confirm()
  await expect(dialog.getByRole('button', { name: /^抹除（\d+s）$/ })).toBeDisabled()
  // 浏览器时钟快进不会推进 Go 时钟；延迟转发，不替换真实鉴权或抹除响应。
  const serverReady = Date.now() + 60_000
  await page.route('**/api/v1/user/erase', async route => { await wait(Math.max(0, serverReady - Date.now())); await route.continue() })
  const erased = page.waitForResponse(response => new URL(response.url()).pathname === '/api/v1/user/erase', { timeout: 70_000 })
  await page.clock.fastForward(60_000)
  expect((await erased).status()).toBe(204)
  await expect(page).toHaveURL(/\/$/)
  await expect(page.getByRole('button', { name: '账号', exact: true })).toBeVisible()
  expect(await tree()).toEqual([])
  expect(await page.evaluate(key => localStorage.getItem(key)?.includes('archive.md') ?? false, tabKey)).toBe(false)
  const draftKeys = await page.evaluate(() => new Promise<IDBValidKey[]>((resolve, reject) => {
    const request = indexedDB.open('folio-recovery', 1)
    request.onsuccess = () => {
      const query = request.result.transaction('drafts').objectStore('drafts').getAllKeys()
      query.onsuccess = () => { request.result.close(); resolve(query.result) }
      query.onerror = () => reject(query.error)
    }
    request.onerror = () => reject(request.error)
  }))
  expect(draftKeys).toEqual(['other-draft'])
  await page.context().clearCookies()
  await page.goto('/')
  await login()
  expect(await tree()).toEqual([])
})

test('工作区左下角显示构建版本，手机文件抽屉保留版本标识', async ({ page }) => {
  const { version } = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string }
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto('/')
  await page.getByLabel('账号', { exact: true }).fill('admin')
  await page.getByLabel('密码', { exact: true }).fill('folio-browser-test-password-2026')
  await page.getByRole('button', { name: '进入工作区' }).click()
  const label = page.getByLabel(`Folio 版本 ${version}`, { exact: true })
  await expect(label).toHaveText(`Folio v${version}`)
  await expect(label).toBeVisible()
  const desktopBox = await label.boundingBox()
  expect(desktopBox && desktopBox.x < 320 && desktopBox.y > 600).toBeTruthy()
  await page.setViewportSize({ width: 320, height: 800 })
  await page.getByRole('button', { name: '关闭文件列表', exact: true }).click()
  await page.getByRole('button', { name: '展开文件列表', exact: true }).click()
  await expect(label).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.getByRole('button', { name: '关闭文件列表', exact: true }).click()
  await expect(page.getByRole('button', { name: '查看浏览器恢复稿', exact: true })).toHaveCount(0)
})

test('MCP 指南提供当前站点地址、复制恢复与明暗手机布局', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/')
  await page.getByLabel('账号', { exact: true }).fill('admin')
  await page.getByLabel('密码', { exact: true }).fill('folio-browser-test-password-2026')
  await page.getByRole('button', { name: '进入工作区' }).click()
  await page.getByRole('button', { name: '账号', exact: true }).click()
  await page.getByRole('menuitem', { name: '用户设置…', exact: true }).click()
  await page.getByRole('button', { name: '应用', exact: true }).click()
  const mutations: string[] = []
  page.on('request', request => { if (new URL(request.url()).pathname.startsWith('/api/') && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method())) mutations.push(request.url()) })
  const trigger = page.getByRole('button', { name: 'MCP 指南', exact: true })
  const endpoint = `${new URL(page.url()).origin}/mcp`
  await expect(page.getByRole('link', { name: 'API 文档', exact: true })).toHaveAttribute('href', '/api-docs')
  for (const width of [1280, 320]) {
    await page.setViewportSize({ width, height: 800 })
    for (const theme of ['light', 'dark']) {
      await page.evaluate(t => document.documentElement.setAttribute('data-theme', t), theme)
      const styles = await page.locator('.token-guide-actions .button').evaluateAll(elements => elements.map(element => {
        const style = getComputedStyle(element)
        return [style.height, style.minWidth, style.fontSize, style.fontWeight, style.padding, style.borderRadius, style.color]
      }))
      expect(styles).toHaveLength(2)
      expect(styles[0]).toEqual(styles[1])
      const guideBox = await trigger.boundingBox(), apiBox = await page.getByRole('link', { name: 'API 文档', exact: true }).boundingBox()
      expect(guideBox && apiBox && guideBox.y === apiBox.y && guideBox.height === apiBox.height).toBeTruthy()
      await trigger.click()
      const dialog = page.getByRole('dialog', { name: 'MCP 快速配置' })
      await expect(dialog).toBeVisible()
      const prompt = dialog.getByLabel('一句话接入指引')
      await expect(prompt).toContainText(`${new URL(page.url()).origin}/api/v1/agent.md`)
      await expect(prompt).toContainText('指引用户配置认证信息')
      await expect(dialog.getByLabel('MCP JSON 配置')).not.toBeVisible()
      await dialog.getByRole('button', { name: '复制接入指引', exact: true }).click()
      await expect(dialog.getByRole('status').filter({ hasText: '接入指引已复制，不含令牌。' })).toBeVisible()
      await dialog.getByRole('article', { name: '操作通知' }).getByRole('button', { name: '关闭通知' }).click()
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(await prompt.textContent())
      await dialog.getByText('手动配置与 JSON 导入', { exact: true }).click()
      await expect(dialog.getByLabel('MCP 连接地址')).toHaveValue(endpoint)
      await expect(dialog).toContainText('Authorization: Bearer <Access Token>')
      await expect(dialog).toContainText('具体字段以客户端要求为准')
      const config = dialog.getByLabel('MCP JSON 配置')
      const expectedConfig = { mcpServers: { folio: { type: 'http', url: endpoint, headers: { Authorization: 'Bearer <Access Token>' } } } }
      expect(JSON.parse((await config.textContent())!)).toEqual(expectedConfig)
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
      const box = await dialog.boundingBox()
      expect(box && box.x >= 0 && box.x + box.width <= width).toBeTruthy()
      expect((await new AxeBuilder({ page }).include('.mcp-guide').withTags(['wcag2a', 'wcag2aa']).analyze()).violations).toEqual([])
      await dialog.getByRole('button', { name: '复制 MCP 地址' }).click()
      await expect(dialog.getByRole('status').filter({ hasText: 'MCP 地址已复制。' })).toBeVisible()
      await dialog.getByRole('article', { name: '操作通知' }).getByRole('button', { name: '关闭通知' }).click()
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(endpoint)
      await dialog.getByRole('button', { name: '复制 JSON 配置', exact: true }).click()
      await expect(dialog.getByRole('status').filter({ hasText: 'JSON 配置已复制，请替换令牌占位符。' })).toBeVisible()
      await dialog.getByRole('article', { name: '操作通知' }).getByRole('button', { name: '关闭通知' }).click()
      expect(JSON.parse(await page.evaluate(() => navigator.clipboard.readText()))).toEqual(expectedConfig)
      await dialog.getByRole('button', { name: '复制 JSON 配置', exact: true }).focus()
      await page.keyboard.press('Escape')
      await expect(dialog).toHaveCount(0)
      await expect(trigger).toBeFocused()
    }
  }
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => { throw new Error('clipboard denied') } } }))
  await trigger.click()
  const dialog = page.getByRole('dialog', { name: 'MCP 快速配置' })
  await dialog.getByRole('button', { name: '复制接入指引', exact: true }).click()
  await expect(dialog.getByRole('alert')).toHaveText('复制失败，请手动复制已选中的接入指引。')
  await expect(dialog.getByLabel('一句话接入指引')).toBeFocused()
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe(await dialog.getByLabel('一句话接入指引').textContent())
  await dialog.getByText('手动配置与 JSON 导入', { exact: true }).click()
  await dialog.getByRole('button', { name: '复制 MCP 地址' }).click()
  await expect(dialog.getByRole('alert')).toHaveText('复制失败，请手动复制上方地址。')
  await expect(dialog.getByLabel('MCP 连接地址')).toBeFocused()
  expect(await dialog.getByLabel('MCP 连接地址').evaluate((input: HTMLInputElement) => input.selectionEnd! - input.selectionStart!)).toBe(endpoint.length)
  await dialog.getByRole('button', { name: '复制 JSON 配置', exact: true }).click()
  await expect(dialog.getByRole('alert')).toHaveText('复制失败，请手动复制已选中的 JSON 配置。')
  await expect(dialog.getByRole('status')).toHaveCount(0)
  await expect(dialog.getByLabel('MCP JSON 配置')).toBeFocused()
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe(await dialog.getByLabel('MCP JSON 配置').textContent())
  await dialog.getByRole('button', { name: '关闭', exact: true }).click()
  await expect(trigger).toBeFocused()
  expect(mutations).toEqual([])
})

test('八字节密码可创建、重置与自助改密，七字节不提交', async ({ page, browser }) => {
  await page.goto('/')
  await page.getByLabel('账号', { exact: true }).fill('admin')
  await page.getByLabel('密码', { exact: true }).fill('folio-browser-test-password-2026')
  await page.getByRole('button', { name: '进入工作区' }).click()
  await page.getByRole('button', { name: '账号', exact: true }).click()
  await page.getByRole('menuitem', { name: '系统设置', exact: true }).click()
  await page.getByRole('button', { name: '创建用户', exact: true }).click()
  const username = `pass${Date.now()}`
  await page.getByLabel('用户名', { exact: true }).fill(username)
  const password = page.getByLabel('初始密码', { exact: true })
  const postRequests: string[] = []
  page.on('request', request => { if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/v1/admin/users') postRequests.push(request.postData() ?? '') })
  await password.fill('1234567')
  await page.getByRole('button', { name: '创建', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('密码至少 8 位')
  expect(postRequests).toHaveLength(0)
  await password.fill('12345678')
  await page.getByRole('button', { name: '创建', exact: true }).click()
  await expect(page.getByText(username, { exact: true })).toBeVisible()
  expect(postRequests).toHaveLength(1)

  const memberContext = await browser.newContext({ baseURL: new URL(page.url()).origin })
  try {
    const member = await memberContext.newPage()
    await member.goto('/')
    await member.getByLabel('密码', { exact: true }).fill('12345678')
    await member.getByLabel('账号', { exact: true }).fill(username)
    await member.getByRole('button', { name: '进入工作区' }).click()
    await member.getByRole('button', { name: '账号', exact: true }).click()
    await member.getByRole('menuitem', { name: '用户设置…', exact: true }).click()
    await member.getByLabel('原密码', { exact: true }).fill('12345678')
    await member.getByLabel('新密码', { exact: true }).fill('1234567')
    await member.getByLabel('确认新密码', { exact: true }).fill('1234567')
    await member.getByRole('button', { name: '修改密码', exact: true }).click()
    await expect(member.getByRole('alert')).toContainText('密码至少 8 位')
    await member.getByLabel('新密码', { exact: true }).fill('abcdefgh')
    await member.getByLabel('确认新密码', { exact: true }).fill('abcdefgh')
    await member.getByRole('button', { name: '修改密码', exact: true }).click()
    await expect(member.getByRole('button', { name: '进入工作区' })).toBeVisible()
    await member.getByLabel('账号', { exact: true }).fill(username)
    await member.getByLabel('密码', { exact: true }).fill('abcdefgh')
    await member.getByRole('button', { name: '进入工作区' }).click()
    await expect(member.getByRole('heading', { name: '用户设置', exact: true })).toBeVisible()
  } finally { await memberContext.close() }

  await page.getByRole('row', { name: new RegExp(username) }).getByRole('button', { name: '重置密码', exact: true }).click()
  const resetPassword = page.getByLabel('新密码', { exact: true })
  await resetPassword.fill('7654321')
  await page.getByRole('button', { name: '重置密码', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('密码至少 8 位')
  await resetPassword.fill('76543210')
  await page.getByRole('button', { name: '重置密码', exact: true }).click()
  await expect(page.getByText('密码已重置，旧会话已撤销。')).toBeVisible()
})

test('令牌有效期常用档位、自定义边界及明暗手机表单', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/')
  await page.getByLabel('账号', { exact: true }).fill('admin')
  await page.getByLabel('密码', { exact: true }).fill('folio-browser-test-password-2026')
  await page.getByRole('button', { name: '进入工作区' }).click()
  await page.getByRole('button', { name: '账号', exact: true }).click()
  await page.getByRole('menuitem', { name: '用户设置…', exact: true }).click()
  await page.getByRole('button', { name: '应用', exact: true }).click()
  const principal = await (await page.request.get('/api/v1/auth/me')).json()
  const created: number[] = [], requests: number[] = []
  page.on('request', request => { if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/v1/user/tokens') requests.push(request.postDataJSON().expiresAt) })
  const expiry = page.getByLabel('有效期', { exact: true }), custom = page.getByLabel('自定义天数', { exact: true })
  await expect(expiry).toHaveValue('30')
  await expect(expiry.locator('option')).toHaveText(['1 天', '7 天', '14 天', '30 天', '90 天', '180 天', '365 天', '永不过期', '自定义'])
  try {
    for (const days of [1, 7, 14, 30, 90, 180, 365]) {
      await expiry.selectOption(String(days))
      await expect(custom).toHaveCount(0)
      await page.getByLabel('令牌名称', { exact: true }).fill(`有效期 ${days} 天`)
      const response = page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/v1/user/tokens')
      await page.getByRole('button', { name: '生成令牌', exact: true }).click()
      const result = await response; expect(result.status()).toBe(201)
      const token = await result.json(); created.push(token.id)
      expect(Math.abs(token.expiresAt - token.createdAt - days * 86400)).toBeLessThanOrEqual(5)
      expect(token.permissions).toEqual({ files: 'read', search: 'read', trash: 'none' })
      await page.getByRole('button', { name: '我已保存', exact: true }).click()
    }
    await expiry.selectOption('custom')
    await page.getByLabel('令牌名称', { exact: true }).fill('自定义有效期')
    for (const value of ['', '0', '-1', '1.5', '367']) {
      await custom.fill(value)
      const count = requests.length
      await page.getByRole('button', { name: '生成令牌', exact: true }).click()
      expect(await custom.evaluate(input => (input as HTMLInputElement).validity.valid)).toBe(false)
      expect(requests).toHaveLength(count)
    }
    // 除原生校验外，提交逻辑也不能把自定义 0 天误当作永久。
    await custom.fill('0')
    await custom.evaluate(input => (input as HTMLInputElement).min = '0')
    await page.getByRole('button', { name: '生成令牌', exact: true }).click()
    await expect(page.getByRole('alert')).toContainText('有效期须为 1–366 天的整数')
    expect(requests).toHaveLength(7)
    await custom.evaluate(input => (input as HTMLInputElement).min = '1')
    for (const days of [45, 366, 0]) {
      await expiry.selectOption(days ? 'custom' : '0')
      if (days) await custom.fill(String(days))
      else await expect(custom).toHaveCount(0)
      await page.getByLabel('令牌名称', { exact: true }).fill(`自定义 ${days}`)
      const response = page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/v1/user/tokens')
      await page.getByRole('button', { name: '生成令牌', exact: true }).click()
      const result = await response; expect(result.status()).toBe(201)
      const token = await result.json(); created.push(token.id)
      if (days) expect(Math.abs(token.expiresAt - token.createdAt - days * 86400)).toBeLessThanOrEqual(5)
      else expect(token.expiresAt).toBe(0)
      await page.getByRole('button', { name: '我已保存', exact: true }).click()
    }
    expect(requests).toHaveLength(10)
    await expiry.selectOption('custom'); await custom.fill('45')
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 })
      for (const theme of ['light', 'dark']) {
        await page.evaluate(t => document.documentElement.setAttribute('data-theme', t), theme)
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
        expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()).violations).toEqual([])
      }
    }
  } finally {
    for (const id of created) await page.request.delete(`/api/v1/user/tokens/${id}`, { headers: { 'X-CSRF-Token': principal.csrfToken } })
  }
})

const storageArtifacts = fileURLToPath(new URL('../../../artifacts/user-settings/', import.meta.url))

test('用户设置、令牌实际访问与撤销、存储构成和明暗手机布局', async ({ page, browser, playwright, baseURL }) => {
  const password = 'folio-browser-test-password-2026'
  expect((await page.request.post('/api/v1/auth/login', { data: { username: 'admin', password } })).status()).toBe(200)
  const admin = await (await page.request.get('/api/v1/auth/me')).json()
  const username = `storage-${Date.now()}`
  const quota = 4 * 1024 * 1024
  const account = await page.request.post('/api/v1/admin/users', { headers: { 'X-CSRF-Token': admin.csrfToken }, data: { username, password, enabled: true, quota } })
  expect(account.status()).toBe(201)
  const context = await browser.newContext({ baseURL, reducedMotion: 'reduce' })
  try {
    const member = await context.newPage()
    await checkStorageSettings(member, username, password, quota, playwright)
  } finally {
    await context.close()
  }

  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/user-setting')
  await page.getByRole('link', { name: '系统设置', exact: true }).click()
  await expect(page.getByRole('heading', { name: '系统设置', exact: true })).toBeVisible()
  await expect(page.locator('.settings-header-links')).toHaveText('用户设置admin')
  await expect(page.locator('.settings-header-links a')).toHaveCount(1)
  await page.screenshot({ path: `${storageArtifacts}/系统设置顶栏.png`, fullPage: true })
  await page.getByRole('link', { name: '用户设置', exact: true }).click()
  await expect(page.locator('.settings-header-links')).toHaveText('系统设置admin')
  await expect(page.getByRole('heading', { name: '用户设置', exact: true })).toBeVisible()
})

async function checkStorageSettings(page: Page, username: string, password: string, quota: number, playwright: Playwright) {
  await page.goto('/')
  await page.getByLabel('账号', { exact: true }).fill(username)
  await page.getByLabel('密码', { exact: true }).fill(password)
  await page.getByRole('button', { name: '进入工作区' }).click()
  await expect(page.getByRole('button', { name: '账号', exact: true })).toBeVisible()
  const principal = await (await page.request.get('/api/v1/auth/me')).json()
  const headers = { 'X-CSRF-Token': principal.csrfToken }
  const filename = '令牌验证.txt', tokenContent = '令牌测试正文'
  const waitForIndex = () => expect.poll(async () => (await (await page.request.get('/api/v1/search/status')).json()).indexing).toBe(false)
  await waitForIndex()
  const initial = await readStorageDetails(page)
  expect(initial.quota).toBe(quota)
  expect(initial.used).toBeGreaterThan(0)
  expect(Object.fromEntries(initial.categories.map(({ key, bytes }) => [key, bytes]))).toEqual({
    documents: 0, images: 0, media: 0, other: 0, trash: 0, shares: 0, index: initial.used, history: 0,
  })
  expect((await page.request.post('/api/v1/files', { headers, data: { path: filename, content: tokenContent } })).status()).toBe(201)
  await page.getByRole('button', { name: '账号', exact: true }).click()
  await page.getByRole('menuitem', { name: '用户设置…', exact: true }).click()
  await expect(page).toHaveURL(/\/user-setting$/)
  await expect(page.getByRole('heading', { name: '账号', exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: '系统设置', exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: '应用', exact: true }).click()
  await page.getByLabel('令牌名称', { exact: true }).fill('只读归档应用')
  await page.getByRole('button', { name: '生成令牌', exact: true }).click()
  const secret = await page.getByLabel('Access Token', { exact: true }).inputValue()
  expect(secret).toMatch(/^folio_[a-f0-9]{64}$/)
  await expect(page.getByText('只读归档应用', { exact: true })).toBeVisible()
  const remote = await playwright.request.newContext({ baseURL: new URL(page.url()).origin, extraHTTPHeaders: { Authorization: `Bearer ${secret}` } })
  try {
    const response = await remote.get(`/api/v1/files/content?path=${encodeURIComponent(filename)}`)
    expect(response.status()).toBe(200)
    expect((await response.json()).content).toBe(tokenContent)
    expect((await remote.post('/api/v1/files', { data: { path: 'denied.txt', content: 'bad' } })).status()).toBe(403)
    expect((await remote.get('/api/v1/user/tokens')).status()).toBe(403)
    await page.getByRole('button', { name: '我已保存', exact: true }).click()
    await expect(page.getByLabel('Access Token', { exact: true })).toHaveCount(0)
    await page.reload()
    await expect(page.getByText('只读归档应用', { exact: true })).toBeVisible()
    await expect(page.getByLabel('Access Token', { exact: true })).toHaveCount(0)
    // 写入各分类的真实样本，并保留一份不计配额的历史快照。
    const documentName = '文档样本.txt', oldDocument = '旧文档', document = 'a'.repeat(256 * 1024)
    const created = await page.request.post('/api/v1/files', { headers, data: { path: documentName, content: oldDocument } })
    expect(created.status()).toBe(201)
    expect((await page.request.put(`/api/v1/files/content?path=${encodeURIComponent(documentName)}`, { headers: { ...headers, 'If-Match': created.headers().etag }, data: { content: document } })).status()).toBe(200)
    const trashName = '回收样本.txt', trashContent = 'b'.repeat(64 * 1024)
    const trashFile = await page.request.post('/api/v1/files', { headers, data: { path: trashName, content: trashContent } })
    expect(trashFile.status()).toBe(201)
    expect((await page.request.delete(`/api/v1/entries?path=${encodeURIComponent(trashName)}`, { headers: { ...headers, 'If-Match': trashFile.headers().etag } })).status()).toBe(200)
    const image = await readFile(fileURLToPath(new URL('../fixtures/preview.png', import.meta.url)))
    const other = Buffer.alloc(128 * 1024)
    for (const [name, buffer] of [['图片样本.png', image], ['其他样本.bin', other]] as const) {
      expect((await page.request.post('/api/v1/uploads?directory=', { headers, multipart: { file: { name, mimeType: 'application/octet-stream', buffer } } })).status()).toBe(201)
    }
    const selection = await (await page.request.post('/api/v1/shares/analyze', { headers, data: { root: filename, include: false } })).json()
    expect((await page.request.post('/api/v1/shares', { headers, data: { root: filename, title: '存储样本', mode: 'snapshot', files: selection.files.map((f: { path: string; revision: string }) => ({ path: f.path, revision: f.revision })), expiresAt: 0, maxVisits: 0, disabled: false } })).status()).toBe(201)
    // 等待搜索库停止写入，再对比两个独立请求的计费用量。
    await waitForIndex()
    await mkdir(storageArtifacts, { recursive: true })
    for (const tab of ['应用', '存储', '账号']) {
      await page.getByRole('button', { name: tab, exact: true }).click()
      if (tab === '存储') {
        const chart = page.getByRole('img', { name: /^存储构成/ })
        await expect(chart).toBeVisible()
        await expect(chart).not.toHaveAccessibleName(/历史快照/)
        await expect(page.getByText('历史快照', { exact: true })).toBeVisible()
        const details = await readStorageDetails(page)
        const usage = await page.request.get('/api/v1/workspace/usage')
        expect(usage.status()).toBe(200)
        expect(await usage.json()).toMatchObject({ used: details.used, quota, traffic: { quota: 0 } })
        expect(details.quota).toBe(quota)
        const categories = Object.fromEntries(details.categories.map(({ key, bytes }) => [key, bytes]))
        expect(categories).toEqual({
          documents: Buffer.byteLength(document) + Buffer.byteLength(tokenContent), images: image.length,
          media: 0, other: other.length, trash: Buffer.byteLength(trashContent), shares: Buffer.byteLength(tokenContent),
          index: expect.any(Number), history: Buffer.byteLength(oldDocument),
        })
        expect(categories.index).toBeGreaterThan(0)
        expect(details.categories.filter(c => c.key !== 'history').reduce((sum, c) => sum + c.bytes, 0)).toBe(details.used)
      }
      for (const width of [1440, 1024, 390]) {
        await page.setViewportSize({ width, height: 900 })
        for (const theme of ['light', 'dark']) {
          await page.evaluate(t => document.documentElement.setAttribute('data-theme', t), theme)
          expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
          expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()).violations).toEqual([])
          if (width !== 1024) await page.screenshot({ path: `${storageArtifacts}/${tab}-${width}-${theme}.png`, fullPage: true })
        }
      }
    }
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.getByRole('button', { name: '应用', exact: true }).click()
    // 失败可见且可重试，不伪装空状态。
    await page.route('**/api/v1/workspace/storage', route => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { code: 'internal_error', message: '测试统计故障' } }) }))
    await page.getByRole('button', { name: '存储', exact: true }).click()
    await expect(page.getByRole('alert')).toContainText('测试统计故障')
    await page.unroute('**/api/v1/workspace/storage')
    await page.getByRole('button', { name: '重试', exact: true }).click()
    await expect(page.getByRole('img', { name: /^存储构成/ })).toBeVisible()
    await page.getByRole('button', { name: '应用', exact: true }).click()
    await page.getByRole('button', { name: '删除令牌 只读归档应用', exact: true }).click()
    await page.getByRole('button', { name: '确认删除', exact: true }).click()
    await expect(page.getByText('只读归档应用', { exact: true })).toHaveCount(0)
    expect((await remote.get('/api/v1/workspace/tree')).status()).toBe(401)
  } finally {
    await remote.dispose()
  }
}

async function readStorageDetails(page: Page): Promise<StorageDetails> {
  const response = await page.request.get('/api/v1/workspace/storage')
  expect(response.status()).toBe(200)
  return response.json()
}
