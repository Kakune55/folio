import { expect, test } from '@playwright/test'
import type { Locator } from '@playwright/test'
import type { EditorView } from '@codemirror/view'

type OpenCapture = Window & { capturedLinks?: unknown[][] }

for (const mode of ['实时预览', '源码']) {
  test(`${mode}修饰键点击各类链接且保留选区`, async ({ page }) => {
    await page.goto('/')
    await page.getByLabel('账号', { exact: true }).fill('admin')
    await page.getByLabel('密码', { exact: true }).fill('folio-browser-test-password-2026')
    await page.getByRole('button', { name: '进入工作区' }).click()
    await expect(page.getByRole('button', { name: '账号', exact: true })).toBeVisible()
    const { csrfToken } = await (await page.request.get('/api/v1/auth/me')).json()
    const headers = { 'X-CSRF-Token': csrfToken }, path = `点击链接-${Date.now()}.md`, target = `站内目标-${Date.now()}.md`
    const source = `保留选区\n\n[行内链接](https://example.com/inline)\n\n<https://example.com/angle>\n\nhttps://example.com/bare\n\n[引用式链接][ref]\n\n[站内链接](./${target})\n\n[锚点链接](#目标-标题)\n\n[ref]: https://example.com/ref\n\n${'隔离段落\n\n'.repeat(35)}## 目标 标题\n\n${'后续段落\n\n'.repeat(24)}`
    for (const [file, content] of [[path, source], [target, '站内正文']]) {
      expect((await page.request.post('/api/v1/files', { headers, data: { path: file, content } })).status()).toBe(201)
    }
    await page.evaluate(() => {
      const opened: unknown[][] = []
      ;(window as OpenCapture).capturedLinks = opened
      window.open = (...args) => { opened.push(args); return null }
    })
    const captured = () => page.evaluate(() => (window as OpenCapture).capturedLinks)
    await page.getByRole('button', { name: '刷新文件列表' }).click()
    await page.getByRole('button', { name: path, exact: true }).click()
    if (mode === '源码') await page.getByRole('button', { name: '源码', exact: true }).click()
    const editor = page.getByRole('textbox', { name: mode === '源码' ? '源码编辑器' : 'Markdown 编辑器', exact: true })
    const line = (text: string): Locator => editor.locator('.cm-line').filter({ hasText: text })
    const position = { x: 36, y: 8 }
    const hover = line('行内链接').locator('.folio-link-gesture').first()
    await hover.hover()
    await expect(hover).not.toHaveCSS('cursor', 'pointer')
    await page.keyboard.down('Control')
    await expect(hover).toHaveCSS('cursor', 'pointer')
    await expect(hover).toHaveCSS('text-decoration-line', 'underline')
    await page.keyboard.up('Control')
    await expect(hover).not.toHaveCSS('cursor', 'pointer')
    await line('行内链接').click({ position })
    expect(await captured()).toEqual([])
    await expect(editor).toContainText('[行内链接](https://example.com/inline)')
    await line('保留选区').click({ position })
    await page.keyboard.press('Home'); await page.keyboard.press('Shift+End')
    const selection = () => editor.evaluate(element => {
      return (element as HTMLElement & { cmTile: { view: EditorView } }).cmTile.view.state.selection.toJSON()
    })
    const selected = await selection()
    expect(selected).toEqual({ ranges: [{ anchor: 0, head: 4 }], main: 0 })
    const expected: unknown[][] = []
    for (const [text, tail, modifier] of [['行内链接', 'inline', 'Control'], ['https://example.com/angle', 'angle', 'Meta'], ['https://example.com/bare', 'bare', 'Control'], ['引用式链接', 'ref', 'Meta']] as const) {
      await line(text).click({ position, modifiers: [modifier] })
      expected.push([`https://example.com/${tail}`, '_blank', 'noopener,noreferrer'])
      expect(await captured(), text).toEqual(expected)
      expect(await selection(), text).toEqual(selected)
    }
    await line('站内链接').click({ position, modifiers: ['Control'] })
    const tab = page.getByRole('tab', { name: target, exact: true })
    await expect(tab).toHaveAttribute('aria-selected', 'true')
    await page.getByRole('tab', { name: path, exact: true }).click()
    expect(await selection()).toEqual(selected)
    await line('锚点链接').click({ position, modifiers: ['Control'] })
    const getScroll = () => editor.evaluate(element => (element as HTMLElement & { cmTile: { view: EditorView } }).cmTile.view.scrollDOM.scrollTop)
    await expect.poll(getScroll).toBeGreaterThan(650)
    await expect(line('目标 标题')).toBeInViewport()
    expect(await selection()).toEqual(selected)
    await expect(page.getByRole('dialog')).toHaveCount(0)
  })
}
