import { expect, test } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

test('保存两次后按原文比较和恢复，未保存修改时禁止恢复', async ({ page }) => {
  const name = `版本历史演示-${Date.now()}.md`
  const first = '# 发布计划\n\n发布范围：本次例行更新\n\n- 保留上线前核对\n- 待定的通知安排\n\n负责人：编辑组\n\n归档：发布记录\n'
  const second = first.replace('- 待定的通知安排', '- 发布后发送更新摘要')
  const third = second.replace('- 发布后发送更新摘要', '- 发布后发送更新摘要\n- 补充已验证的回滚步骤')
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.emulateMedia({ colorScheme: 'light' })
  await page.addInitScript(() => localStorage.setItem('folio.theme', 'dark'))
  await page.goto('/')
  await page.getByLabel('密码', { exact: true }).fill('folio-browser-test-password-2026')
  await page.getByRole('button', { name: '进入工作区' }).click()
  await expect(page.getByRole('button', { name: '账号', exact: true })).toBeVisible()
  const { csrfToken } = await (await page.request.get('/api/v1/auth/me')).json()
  expect((await page.request.post('/api/v1/files', { headers: { 'X-CSRF-Token': csrfToken }, data: { path: name, content: first } })).status()).toBe(201)
  await page.getByRole('button', { name: '刷新文件列表' }).click()
  await page.locator('[data-entry-path]').and(page.getByRole('button', { name, exact: true })).click()
  await page.getByRole('button', { name: '源码', exact: true }).click()
  const editor = page.getByRole('textbox', { name: '源码编辑器' })
  await page.getByTitle('历史', { exact: true }).click()
  const panel = page.getByRole('tabpanel', { name: '历史', exact: true })
  await expect(panel.getByText('暂无历史', { exact: true })).toBeVisible()
  await page.getByTitle('历史', { exact: true }).click()
  const save = async (content: string) => {
    await editor.fill(content)
    const saved = page.waitForResponse(response => response.url().includes('/files/content?') && response.request().method() === 'PUT')
    await page.getByRole('button', { name: '保存当前文件', exact: true }).click()
    const response = await saved
    expect(response.status()).toBe(200)
    expect(response.request().headers()['x-folio-save-source']).toBe('manual')
    await expect(page.locator('.save-status')).toHaveText('已保存')
  }
  await save(second)
  await save(third)
  await page.getByTitle('历史', { exact: true }).click()
  const list = panel.getByRole('list', { name: '已保存的历史版本' })
  await expect(list.getByRole('button')).toHaveCount(2)
  await list.getByRole('button').nth(1).click()
  const diff = panel.getByRole('region', { name: '版本行差异' })
  await expect(diff.locator('.diff-delete')).toContainText('待定的通知安排')
  await expect(diff.locator('.diff-insert').filter({ hasText: '发布后发送更新摘要' })).toBeVisible()
  await expect(diff.locator('.diff-insert').filter({ hasText: '补充已验证的回滚步骤' })).toBeVisible()
  const fold = diff.getByRole('button', { name: '展开 2 行' }).first()
  await expect(fold).toBeVisible()
  await fold.press('Enter')
  await expect(diff.locator('.diff-equal').filter({ hasText: '# 发布计划' })).toBeVisible()
  await diff.getByRole('button', { name: '折叠 2 行' }).press('Enter')
  await expect(diff.locator('.diff-equal').filter({ hasText: '# 发布计划' })).toHaveCount(0)
  if (process.env.FOLIO_DIFF_SCREENSHOTS) {
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await page.screenshot({ path: '/tmp/diff-history-dark.png' })
    await page.getByRole('button', { name: '主题：深色', exact: true }).click()
    await page.getByRole('button', { name: '主题：跟随系统', exact: true }).click()
    await expect(page.getByRole('button', { name: '主题：浅色', exact: true })).toBeVisible()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
    await page.screenshot({ path: '/tmp/diff-history-light.png' })
  }

  const draft = '暂不保存的草稿'
  await page.route('**/api/v1/files/content?**', async route => {
    if (route.request().method() === 'PUT') await route.abort()
    else await route.continue()
  })
  await editor.fill(draft)
  const restore = panel.getByRole('button', { name: '恢复此版本' })
  await expect(restore).toHaveAttribute('title', /清空编辑器撤销历史/)
  await expect(restore).toBeDisabled()
  await expect(restore).toHaveCSS('opacity', '0.45')
  await expect(restore).toHaveCSS('cursor', 'not-allowed')
  await expect(panel.getByText('有未保存修改，请先保存或放弃修改。')).toBeVisible()
  await editor.press('Control+z')
  // 被拦截的自动保存可能已失败；撤销回原文后解除拦截并显式保存，回到已保存状态。
  await page.unroute('**/api/v1/files/content?**')
  await editor.press('ControlOrMeta+s')
  await expect(restore).toBeEnabled()
  await restore.click()
  await expect(page.getByText('已恢复历史版本，编辑器撤销历史已清空。')).toBeVisible()
  await expect(editor).toContainText('待定的通知安排')
  await expect(list.getByRole('button').first()).toContainText('恢复')
  // 显式保存相同正文时，若前次自动保存失败会额外留一条手动快照。
  expect(await list.getByRole('button').count()).toBeGreaterThanOrEqual(3)
  const directory = (await readFile('../artifacts/browser-workspace-path', 'utf8')).trim()
  expect(await readFile(join(directory, name), 'utf8')).toBe(first)
})
