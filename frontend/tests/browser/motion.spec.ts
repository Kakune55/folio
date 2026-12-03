import { expect, test, type Page } from '@playwright/test'

async function pauseNextAnimation(page: Page, name: string, selector: string) {
  await page.evaluate(({ name, selector }) => {
    const capture = (event: AnimationEvent) => {
      if (event.animationName !== name || !(event.target instanceof Element) || !event.target.matches(selector)) return
      const animation = event.target.getAnimations().find(item => item instanceof CSSAnimation && item.animationName === name)
      if (!animation) return
      animation.pause()
      document.removeEventListener('animationstart', capture)
    }
    document.addEventListener('animationstart', capture)
  }, { name, selector })
}

async function sample(page: Page, selector: string, time: number, animationName?: string) {
  return page.locator(selector).evaluate(async (node, { time, animationName }) => {
    const animation = node.getAnimations().find(item => item instanceof CSSAnimation && (!animationName || item.animationName === animationName))
    if (!animation) throw new Error('目标动效未运行')
    animation.pause()
    await animation.ready
    animation.currentTime = time
    const { opacity, transform } = getComputedStyle(node)
    const matrix = new DOMMatrixReadOnly(transform === 'none' ? undefined : transform)
    const { x, y, width, height } = node.getBoundingClientRect()
    return { opacity: Number(opacity), scale: matrix.a, dx: matrix.e, dy: matrix.f, x, y, width, height, duration: animation.effect?.getTiming().duration }
  }, { time, animationName })
}

async function login(page: Page, colorScheme: 'light' | 'dark') {
  await page.emulateMedia({ colorScheme, reducedMotion: 'no-preference' })
  await page.goto('/')
  await page.getByLabel('密码', { exact: true }).fill('folio-browser-test-password-2026')
  await page.getByRole('button', { name: '进入工作区' }).click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme)
}

for (const theme of ['light', 'dark'] as const) {
  test(`${theme}：对话框、菜单与抽屉关键帧及最终位置`, async ({ page }) => {
    await login(page, theme)
    const capture = (name: string) => page.screenshot({ path: `../artifacts/motion/${theme}-${name}.png` })
    const dialog = '.search-dialog', overlay = '.dialog-overlay:not(.explorer-overlay)'
    async function checkDialog(device: string) {
      await pauseNextAnimation(page, 'motion-dialog-in', dialog)
      await pauseNextAnimation(page, 'motion-fade-in', overlay)
      await page.keyboard.press('Control+p')
      await expect(page.getByRole('combobox', { name: '搜索文件与内容' })).toBeFocused()
      await expect.poll(() => page.locator(dialog).evaluate(node => node.getAnimations()[0]?.playState)).toBe('paused')
      const start = await sample(page, dialog, 0)
      const mid = await sample(page, dialog, 110)
      await sample(page, overlay, 110)
      await capture(`${device}-dialog-mid`)
      const end = await sample(page, dialog, 220)
      await sample(page, overlay, 220)
      await capture(`${device}-dialog-end`)
      expect(start).toMatchObject({ opacity: 0, scale: .96, duration: 220 })
      expect(mid.opacity).toBeGreaterThan(0)
      expect(mid.opacity).toBeLessThan(1)
      expect(end).toMatchObject({ opacity: 1, scale: 1 })
      expect(start.x + start.width / 2).toBeCloseTo(end.x + end.width / 2, 2)
      expect(start.y + start.height / 2).toBeCloseTo(end.y + end.height / 2, 2)
      expect(end.x + end.width / 2).toBeCloseTo(page.viewportSize()!.width / 2, 0)
      await pauseNextAnimation(page, 'motion-dialog-out', dialog)
      await pauseNextAnimation(page, 'motion-fade-out', overlay)
      await page.keyboard.press('Escape')
      await expect(page.locator(dialog)).toHaveAttribute('data-state', 'closed')
      const closing = await sample(page, dialog, 85)
      expect(closing.duration).toBe(140)
      expect(closing.opacity).toBeLessThan(1)
      await sample(page, overlay, 85)
      await capture(`${device}-dialog-exit`)
      await page.locator(`${dialog}, ${overlay}`).evaluateAll(nodes => nodes.forEach(node => node.getAnimations()[0]?.finish()))
      await expect(page.locator(dialog)).toHaveCount(0)
    }
    await expect(page.getByRole('button', { name: '账号', exact: true })).toBeVisible()
    await checkDialog('desktop')

    const menu = '.workbench-more-menu[data-state="open"]'
    await pauseNextAnimation(page, 'motion-menu-in', menu)
    const account = page.getByRole('button', { name: '账号', exact: true })
    await account.click()
    await expect(page.locator(menu)).toHaveAttribute('data-side', 'bottom')
    await expect.poll(() => page.locator(menu).evaluate(node => node.getAnimations()[0]?.playState)).toBe('paused')
    const menuStart = await sample(page, menu, 0)
    await sample(page, menu, 35)
    await capture('menu-mid')
    const menuEnd = await sample(page, menu, 220)
    await capture('menu-end')
    expect(menuStart).toMatchObject({ opacity: 0, dx: 0, dy: -6, duration: 220 })
    expect(menuEnd).toMatchObject({ opacity: 1, dx: 0, dy: 0 })
    expect(menuEnd.y - menuStart.y).toBeCloseTo(6, 2)
    const closingMenu = '.workbench-more-menu[data-state="closed"]'
    await pauseNextAnimation(page, 'motion-fade-out', closingMenu)
    await page.keyboard.press('Escape')
    const menuExit = await sample(page, closingMenu, 85)
    expect(menuExit).toMatchObject({ duration: 120, x: menuEnd.x, y: menuEnd.y })
    expect(menuExit.opacity).toBeLessThan(1)
    await capture('menu-exit')
    await page.locator(closingMenu).evaluate(node => node.getAnimations()[0].finish())
    await expect(page.locator('.workbench-more-menu')).toHaveCount(0)
    await expect(account).toBeFocused()

    await page.setViewportSize({ width: 390, height: 840 })
    const drawer = '.explorer-drawer', drawerMask = '.explorer-overlay'
    const drawerClose = page.getByRole('button', { name: '关闭文件列表', exact: true })
    const toggle = page.getByRole('button', { name: '展开文件列表', exact: true })
    await expect(drawerClose.or(toggle)).toBeVisible()
    if (await drawerClose.isVisible()) await drawerClose.click()
    await expect(page.locator(drawer)).toHaveCount(0)
    await checkDialog('mobile')
    await pauseNextAnimation(page, 'motion-drawer-in', drawer)
    await pauseNextAnimation(page, 'motion-fade-in', drawerMask)
    await toggle.click()
    await expect.poll(() => page.locator(drawer).evaluate(node => node.getAnimations()[0]?.playState)).toBe('paused')
    const drawerStart = await sample(page, drawer, 0)
    await sample(page, drawer, 140)
    await sample(page, drawerMask, 140)
    await capture('drawer-mid')
    const drawerEnd = await sample(page, drawer, 280)
    await sample(page, drawerMask, 280)
    await capture('drawer-end')
    expect(drawerStart).toMatchObject({ dx: -drawerEnd.width, duration: 280 })
    expect(drawerEnd).toMatchObject({ x: 0, dx: 0 })
    await expect(drawerClose).toBeFocused()
    await pauseNextAnimation(page, 'motion-drawer-out', drawer)
    await pauseNextAnimation(page, 'motion-fade-out', drawerMask)
    await page.keyboard.press('Escape')
    await expect(page.locator(drawer)).toHaveAttribute('data-state', 'closed')
    const drawerClosing = await sample(page, drawer, 165)
    expect(drawerClosing.duration).toBe(220)
    expect(drawerClosing.x).toBeLessThan(-drawerEnd.width / 2)
    await sample(page, drawerMask, 165)
    await capture('drawer-exit')
    await page.locator(`${drawer}, ${drawerMask}`).evaluateAll(nodes => nodes.forEach(node => node.getAnimations()[0]?.finish()))
    await expect(page.locator(drawer)).toHaveCount(0)
    await expect(toggle).toBeFocused()

    await page.emulateMedia({ reducedMotion: 'reduce' })
    await toggle.click()
    await expect(drawerClose).toBeFocused()
    expect(await page.locator(drawer).evaluate(node => node.getAnimations().length)).toBe(0)
    await page.keyboard.press('Escape')
    await expect(page.locator(drawer)).toHaveCount(0)
  })
}
