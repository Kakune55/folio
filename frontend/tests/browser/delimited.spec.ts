import { test, expect, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'

async function openTable(page: Page, name: string, content: string) {
  await page.goto('/')
  await page.getByLabel('密码', { exact: true }).fill('folio-browser-test-password-2026')
  await page.getByRole('button', { name: '进入工作区' }).click()
  await expect(page.getByRole('button', { name: '退出登录' })).toBeVisible()
  const { csrfToken } = await (await page.request.get('/api/v1/auth/me')).json()
  expect((await page.request.post('/api/v1/files', { headers: { 'X-CSRF-Token': csrfToken }, data: { path: name, content } })).status()).toBe(201)
  await page.getByRole('button', { name: '刷新文件列表' }).click()
  await page.getByRole('button', { name, exact: true }).click()
}

test('CSV 表格排序后编辑，跨模式撤销并校验磁盘原字节', async ({ page }) => {
  const name = `表格-${Date.now()}.csv`, original = '\ufeff名称,数量\r\n甲,10\r\n"乙\n行",2'
  await openTable(page, name, original)
  const table = page.getByRole('table', { name: '分隔文本' }), source = page.getByRole('textbox', { name: '源码编辑器' })
  await expect(table).toBeVisible(); await expect(source).toBeHidden()
  await page.getByTitle('按数量排序').click()
  const first = table.getByRole('row').nth(1)
  await expect(first).toContainText('乙')
  await first.getByRole('button').first().click()
  const cell = page.getByRole('textbox', { name: '编辑第 3 行 A 列' })
  await cell.press('Control+End'); await page.keyboard.insertText(',新')
  await cell.press('Tab'); await expect(page.getByRole('textbox', { name: '编辑第 3 行 B 列' })).toBeFocused()
  await page.keyboard.press('Control+s')
  const root = (await readFile(resolve('../artifacts/browser-workspace-path'), 'utf8')).trim()
  await expect.poll(() => readFile(join(root, name), 'utf8')).toBe(original.replace('行"', '行,新"'))
  await page.getByRole('button', { name: '源码', exact: true }).click()
  await source.focus(); await source.press('Control+z'); await source.press('Control+s')
  await expect.poll(() => readFile(join(root, name), 'utf8')).toBe(original)
  await page.getByRole('button', { name: '表格', exact: true }).click()
  await expect(table).toBeVisible()
})

test('五万行 TSV 仅挂载视口行，滚动到底及全文筛选仍定位原行', async ({ page }) => {
  await openTable(page, `大表-${Date.now()}.tsv`, '编号\t标签\n' + Array.from({ length: 50_000 }, (_, i) => `${i + 1}\t名称${i}`).join('\n'))
  const table = page.getByRole('table', { name: '分隔文本' })
  await expect(table).toHaveAttribute('aria-rowcount', '50002')
  expect(await table.getByRole('row').count()).toBeLessThan(100)
  await page.getByLabel('表格滚动区域').evaluate(el => { el.scrollTop = el.scrollHeight })
  await expect(page.getByRole('button', { name: '第 50001 行 A 列：50000' })).toBeVisible()
  await page.getByRole('button', { name: '搜索与筛选' }).click()
  await page.getByLabel('搜索表格').fill('名称49999'); await page.getByLabel('仅显示命中行').check()
  await expect(table.getByRole('row')).toHaveCount(3) // 表头、命中记录及末尾录入行
  await expect(table.locator('mark')).toHaveText('名称49999')
})

test('损坏的表格提示具体错误并提供源码入口', async ({ page }) => {
  await openTable(page, `待修复-${Date.now()}.csv`, 'a,b\n"未闭合')
  await expect(page.getByRole('alert')).toContainText('引号未闭合')
  await page.getByRole('button', { name: '切换到源码' }).click()
  await expect(page.getByRole('textbox', { name: '源码编辑器' })).toContainText('"未闭合')
})

test('关闭首行表头后列名为 A B C，首行参与排序并显示原文行号', async ({ page }) => {
  await openTable(page, `无表头-${Date.now()}.csv`, '3,x\n1,y\n2,z\n')
  await page.getByRole('button', { name: '首行为表头' }).click()
  const head = page.getByRole('row').first()
  await expect(head.getByRole('columnheader')).toHaveText(['A', 'B'])
  await head.getByRole('button', { name: /^A/ }).click()
  await expect(page.getByRole('rowheader')).toHaveText(['2', '3', '1', '+'])
})

test('末尾空行按需写入，Tab 可连续录入并保留原文件换行', async ({ page }) => {
  const name = `连续录入-${Date.now()}.csv`, original = 'a,b\r\n1,2'
  await openTable(page, name, original)
  const root = (await readFile(resolve('../artifacts/browser-workspace-path'), 'utf8')).trim()
  const saved = () => readFile(join(root, name), 'utf8')
  const blank = page.getByRole('button', { name: '新增行 B 列' })
  await blank.click(); await page.keyboard.press('Escape'); await page.keyboard.press('Control+s')
  await expect.poll(saved).toBe(original)
  await blank.click(); await page.keyboard.insertText('甲,乙'); await page.keyboard.insertText('丙')
  await page.keyboard.press('Tab'); await expect(page.getByLabel('编辑第 4 行 A 列')).toBeFocused()
  await page.keyboard.insertText('下一行'); await page.keyboard.press('Control+s')
  await expect.poll(saved).toBe(original + '\r\n,"甲,乙丙"\r\n下一行,')
})

test('右键菜单在对应位置插入、删除行列，仅局部改写原文', async ({ page }) => {
  const name = `右键-${Date.now()}.csv`
  await openTable(page, name, 'a,b\r\n1,2\r\n3,4\r\n')
  await page.getByRole('button', { name: '第 2 行 A 列：1' }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: '上方插入行' }).click()
  await page.getByRole('button', { name: '第 4 行 B 列：4' }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: '删除此行' }).click()
  await page.getByRole('button', { name: '第 3 行 B 列：2' }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: '左侧插入列' }).click()
  await page.getByRole('table', { name: '分隔文本' }).click({ position: { x: 5, y: 5 } })
  await page.keyboard.press('Control+s')
  const root = (await readFile(resolve('../artifacts/browser-workspace-path'), 'utf8')).trim()
  await expect.poll(() => readFile(join(root, name), 'utf8')).toBe('a,,b\r\n,,\r\n1,,2\r\n')
})
