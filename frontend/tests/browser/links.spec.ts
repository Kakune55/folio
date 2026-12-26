import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

async function setup(page: Page, files: Record<string, string>) {
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.addInitScript(() => localStorage.setItem('folio.theme', 'dark'))
  await page.goto('/')
  await page.getByLabel('账号', { exact: true }).fill('admin')
  await page.getByLabel('密码', { exact: true }).fill('folio-browser-test-password-2026')
  await page.getByRole('button', { name: '进入工作区' }).click()
  await expect(page.getByRole('button', { name: '账号', exact: true })).toBeVisible()
  const { csrfToken } = await (await page.request.get('/api/v1/auth/me')).json()
  for (const [path, content] of Object.entries(files)) {
    expect((await page.request.post('/api/v1/files', { headers: { 'X-CSRF-Token': csrfToken }, data: { path, content } })).status()).toBe(201)
  }
  await page.getByRole('button', { name: '刷新文件列表' }).click()
  await expect.poll(async () => (await (await page.request.get('/api/v1/search/status')).json()).indexing).toBe(false)
}

const row = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).and(page.locator('[data-entry-path]'))
async function rename(page: Page, from: string, to: string) {
  await row(page, from).press('F2')
  const name = page.getByRole('textbox', { name: `重命名 ${from}` })
  await name.fill(to); await name.press('Enter')
  const dialog = page.getByRole('dialog', { name: '移动与链接更新' })
  await expect(dialog).toBeVisible()
  return dialog
}

async function disk(name: string) {
  const directory = (await readFile('../artifacts/browser-workspace-path', 'utf8')).trim()
  return readFile(join(directory, name), 'utf8')
}

test('反向引用打开对应文件并定位，失效链接定位到原文', async ({ page }) => {
  await setup(page, {
    '发布计划.md': '# 发布计划\n\n## 检查清单\n\n- 确认版本与发布时间\n\n- [待补充的记录](未发布记录.md)\n',
    '协作说明.md': '# 协作说明\n\n从这里打开 [发布计划](发布计划.md)。\n',
    '未使用.txt': '未引用的附件',
  })
  await row(page, '发布计划.md').click()
  await page.getByTitle('链接', { exact: true }).click()
  const panel = page.getByRole('tabpanel', { name: '链接', exact: true })
  const backlink = panel.getByRole('button', { name: /协作说明\.md.*第 3 行/ })
  const broken = panel.getByRole('button', { name: /未发布记录\.md.*第 7 行/ })
  await expect(backlink).toBeVisible(); await expect(broken).toBeVisible()
  await expect(page.getByRole('textbox', { name: 'Markdown 编辑器' })).toBeVisible()
  await page.screenshot({ path: '/tmp/links-panel.png' })
  await backlink.click()
  await expect(page.getByRole('tab', { name: '协作说明.md' })).toHaveAttribute('aria-selected', 'true')
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe('发布计划.md')
  await page.getByRole('tab', { name: '发布计划.md' }).click()
  await broken.click()
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe('未发布记录.md')
  await panel.getByRole('button', { name: '工作区链接检查' }).click()
  const report = page.getByRole('dialog', { name: '工作区链接检查' })
  await expect(report.getByRole('button', { name: '未使用.txt', exact: true })).toBeVisible()
})

test('重命名默认预览并更新链接，校验真实磁盘', async ({ page }) => {
  const original = '# 成员手册\n\n阅读 [交接记录](<./交接 记录.md?view=1#事项> "说明")。\n'
  await setup(page, { '交接 记录.md': '# 交接记录\n', '成员手册.md': original })
  await row(page, '成员手册.md').click()
  await expect(page.getByRole('textbox', { name: 'Markdown 编辑器' })).toBeVisible()
  const dialog = await rename(page, '交接 记录.md', '开发 交接.md')
  const update = dialog.getByRole('button', { name: '移动并更新链接', exact: true })
  await expect(update).toBeFocused()
  await expect(dialog).toContainText('1 个文件中的 1 处链接会更新')
  const diff = dialog.getByRole('region', { name: '链接改写预览：成员手册.md' })
  const deleted = diff.locator('.diff-delete'), inserted = diff.locator('.diff-insert')
  await expect(deleted).toContainText('./交接 记录.md?view=1#事项')
  await expect(inserted).toContainText('./开发 交接.md?view=1#事项')
  await expect(deleted.locator('mark')).toHaveText('交接 记录')
  await expect(inserted.locator('mark')).toHaveText('开发 交接')
  await expect(deleted.locator('.diff-number')).toHaveText(['3', ''])
  await expect(inserted.locator('.diff-number')).toHaveText(['', '3'])
  const header = diff.getByRole('button', { name: /成员手册\.md.*\+1.*−1/ })
  await header.press('Enter')
  await expect(deleted).not.toBeVisible()
  await header.press('Enter')
  await expect(deleted).toBeVisible()
  await update.focus()
  if (process.env.FOLIO_DIFF_SCREENSHOTS) await page.screenshot({ path: '/tmp/diff-move-dark.png' })
  await update.click()
  const report = page.getByRole('dialog', { name: '链接更新结果' })
  await expect(report).toContainText('已更新 1 个文件 · 跳过 0 · 失败 0')
  expect(await disk('成员手册.md')).toBe(original.replace('交接 记录.md', '开发 交接.md'))
  expect(await disk('开发 交接.md')).toBe('# 交接记录\n')
  await expect(report.getByRole('button', { name: '查看回收站' })).toBeVisible()
})

test('移动预览包含被移动文件的相对链接，长行在手机上局部滚动', async ({ page }) => {
  const name = '相对链接目标很长'.repeat(10) + '.md'
  const original = `# 移动文件\n\n[目标](./${name}?view=1#事项)\n`
  await setup(page, { [name]: '# 固定位置\n', '移动自身.md': original, '移动引用.md': '[引用](移动自身.md)\n' })
  const { csrfToken } = await (await page.request.get('/api/v1/auth/me')).json()
  expect((await page.request.post('/api/v1/directories', { headers: { 'X-CSRF-Token': csrfToken }, data: { path: '移动后目录' } })).status()).toBe(201)
  await row(page, '移动自身.md').click({ button: 'right' })
  await page.getByRole('menuitem', { name: '移动到…', exact: true }).click()
  const picker = page.getByRole('dialog', { name: '移动到', exact: true })
  await picker.getByRole('button', { name: '进入目录 移动后目录', exact: true }).click()
  await picker.getByRole('button', { name: '移动到此', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '移动与链接更新' })
  await expect(dialog).toContainText('2 个文件中的 2 处链接会更新')
  const self = dialog.getByRole('region', { name: '链接改写预览：移动自身.md → 移动后目录/移动自身.md' })
  await expect(self.locator('.diff-insert')).toContainText(`./../${name}?view=1#事项`)
  await expect(self.locator('.diff-insert .diff-number')).toHaveText(['', '3'])
  await page.setViewportSize({ width: 390, height: 800 })
  const scroll = self.getByRole('group', { name: '逐行差异' })
  expect(await scroll.evaluate(element => element.scrollWidth > element.clientWidth)).toBe(true)
  expect(await dialog.evaluate(element => element.scrollWidth === element.clientWidth)).toBe(true)
  await dialog.getByRole('button', { name: '移动并更新链接' }).click()
  await expect(page.getByRole('dialog', { name: '链接更新结果' })).toContainText('已更新 2 个文件')
  expect(await disk('移动后目录/移动自身.md')).toBe(original.replace('./', './../'))
})

test('跳过有未保存修改的引用文件，不影响其他文件或本地草稿', async ({ page }) => {
  const original = '[目标](草稿目标.md)\n'
  await setup(page, { '草稿目标.md': '# 目标\n', '未保存引用.md': original, '可更新引用.md': original })
  await row(page, '未保存引用.md').click()
  await page.getByRole('button', { name: '源码', exact: true }).click()
  let release: () => void = () => {}
  const gate = new Promise<void>(resolve => { release = resolve })
  await page.route('**/api/v1/files/content?**', async route => {
    if (route.request().method() !== 'PUT') return route.continue()
    await gate; await route.abort()
  })
  try {
    const editor = page.getByRole('textbox', { name: '源码编辑器' })
    await editor.fill(original + '仅在编辑器内的草稿')
    const dialog = await rename(page, '草稿目标.md', '草稿目标改名.md')
    await expect(dialog).toContainText('有未保存修改，将跳过链接更新。')
    await dialog.getByRole('button', { name: '移动并更新链接' }).click()
    const report = page.getByRole('dialog', { name: '链接更新结果' })
    await expect(report).toContainText('已更新 1 个文件 · 跳过 1 · 失败 0')
    expect(await disk('未保存引用.md')).toBe(original)
    expect(await disk('可更新引用.md')).toBe('[目标](草稿目标改名.md)\n')
    await report.getByRole('button', { name: '完成' }).click()
    await expect(editor).toContainText('仅在编辑器内的草稿')
  } finally { release() }
})

test('取消不移动，选择仅移动不改任何链接', async ({ page }) => {
  const original = '[原地址](只移动目标.md)\n'
  await setup(page, { '只移动目标.md': '# 原文\n', '仅移动引用.md': original })
  const dialog = await rename(page, '只移动目标.md', '只移动已完成.md')
  await dialog.getByRole('button', { name: '取消', exact: true }).click()
  await expect(row(page, '只移动目标.md')).toBeVisible()
  expect(await disk('只移动目标.md')).toBe('# 原文\n')
  await rename(page, '只移动目标.md', '只移动已完成.md')
  await dialog.getByRole('button', { name: '仅移动', exact: true }).click()
  await expect(row(page, '只移动已完成.md')).toBeVisible()
  expect(await disk('仅移动引用.md')).toBe(original)
  expect(await disk('只移动已完成.md')).toBe('# 原文\n')
})
