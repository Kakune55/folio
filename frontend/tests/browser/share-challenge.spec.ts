import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'

const challengeURL = '**/api/v1/public/challenge'
test.skip(process.env.FOLIO_SHARE_CHALLENGE !== 'true', '需要启用公开分享挑战')

async function createShare(page: Page, password?: string) {
 expect((await page.request.post('/api/v1/auth/login', { data: { username: 'admin', password: 'folio-browser-test-password-2026' } })).ok()).toBe(true)
 const principal = await (await page.request.get('/api/v1/auth/me')).json()
 const headers = { 'X-CSRF-Token': principal.csrfToken }
 const root = `验证-${Date.now()}.txt`
 expect((await page.request.post('/api/v1/files', { headers, data: { path: root, content: '分享验证通过' } })).ok()).toBe(true)
 const scan = await page.request.post('/api/v1/shares/analyze', { headers, data: { root, include: false } })
 expect(scan.ok()).toBe(true)
 const { files } = await scan.json()
 const share = await page.request.post('/api/v1/shares', { headers, data: { root, title: root, mode: 'live', files, password } })
 expect(share.status()).toBe(201)
 return (await share.json()).id as string
}

test('公开分享自动求解，验证期间按钮禁用，完成后可进入', async ({ page, browser, baseURL }) => {
 const id = await createShare(page)
 const context = await browser.newContext({ baseURL })
 try {
  const visitor = await context.newPage()
  const gate = Promise.withResolvers<void>()
  await visitor.route(challengeURL, async route => {await gate.promise;await route.continue()})
  try {
   await visitor.goto(`/s/${id}`)
   await expect(visitor.getByRole('button', { name: '正在验证…', exact: true })).toBeDisabled()
  } finally { gate.resolve() }
  const enter = visitor.getByRole('button', { name: '进入分享', exact: true })
  await expect(enter).toBeEnabled({ timeout: 20_000 })
  await enter.click()
  await expect(visitor.locator('.shared-source')).toHaveText('分享验证通过')
 } finally { await context.close() }
})

test('挑战请求失败可重试；六位密码等待求解，错误密码后使用新证明', async ({ page, browser, baseURL }) => {
 const id = await createShare(page, '001234')
 const context = await browser.newContext({ baseURL })
 try {
  const visitor = await context.newPage()
  const gate = Promise.withResolvers<void>()
  let fetched = 0
  await visitor.route(challengeURL, async route => {
   fetched++
   if (fetched === 1) await route.fulfill({ status: 503 })
   else {
    if (fetched === 2) await gate.promise
    await route.continue()
   }
  })
  const proofs: string[] = []
  visitor.on('request', request => {
   if (request.url().endsWith(`/public/shares/${id}/enter`)) proofs.push(request.postDataJSON().altcha)
  })
  await visitor.goto(`/s/${id}`)
  await expect(visitor.locator('.form-error')).toHaveText('人机验证失败，请重试')
  const enter = visitor.getByRole('button', { name: '进入分享', exact: true })
  await enter.click()
  const code = visitor.getByLabel('六位数字访问密码')
  try {
   await expect(visitor.getByRole('button', { name: '正在验证…', exact: true })).toBeDisabled()
   await code.fill('999999')
   expect(proofs).toHaveLength(0)
  } finally { gate.resolve() }
  await expect(visitor.locator('.form-error')).toHaveText('分享密码不正确', { timeout: 20_000 })
  await expect.poll(() => fetched).toBe(3)
  await code.fill('001234')
  await expect(visitor.locator('.shared-source')).toHaveText('分享验证通过', { timeout: 20_000 })
  expect(proofs).toHaveLength(2)
  expect(proofs[0]).toBeTruthy()
  expect(proofs[1]).toBeTruthy()
  expect(proofs[1]).not.toBe(proofs[0])
 } finally { await context.close() }
})
