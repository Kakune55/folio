import { expect, test, type Locator, type Page } from '@playwright/test'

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
  await page.getByLabel('账号', { exact: true }).fill('admin')
  await page.getByLabel('密码', { exact: true }).fill('folio-browser-test-password-2026')
  await page.getByRole('button', { name: '进入工作区' }).click()
  await expect(page.getByRole('button', { name: '账号', exact: true })).toBeVisible()
  await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme)
}

async function pauseFolderTransitions(page: Page) {
  await page.evaluate(() => document.addEventListener('transitionrun', event => {
    if (!(event.target instanceof Element) || !event.target.matches('.folder-children, .folder-children-items, .entry-expander > svg')) return
    event.target.getAnimations().find(animation => animation instanceof CSSTransition && animation.transitionProperty === event.propertyName)?.pause()
  }))
}

async function motionFrame(locator: Locator, time: number, property: string, finish = false) {
  await expect.poll(() => locator.evaluate((node, property) => node.getAnimations().some(animation => animation.playState === 'paused' && (
    animation instanceof CSSTransition ? animation.transitionProperty === property : (animation.effect as KeyframeEffect | null)?.getKeyframes().some(frame => property in frame)
  )), property)).toBe(true)
  return locator.evaluate(async (node, { time, property, finish }) => {
    const animation = node.getAnimations().find(animation => animation instanceof CSSTransition
      ? animation.transitionProperty === property : (animation.effect as KeyframeEffect | null)?.getKeyframes().some(frame => property in frame))!
    await animation.ready
    animation.currentTime = time
    const { x, y, width, height } = node.getBoundingClientRect()
    const { opacity, transform } = getComputedStyle(node)
    const matrix = new DOMMatrixReadOnly(transform === 'none' ? undefined : transform)
    const frame = { x, y, width, height, opacity: Number(opacity), dy: matrix.f, rotation: Math.atan2(matrix.b, matrix.a) * 180 / Math.PI, ...animation.effect!.getTiming() }
    if (finish) animation.finish()
    return frame
  }, { time, property, finish })
}

async function pauseTabAnimations(page: Page) {
  await page.addInitScript(() => {
    const animate = Element.prototype.animate
    Element.prototype.animate = function (...args: Parameters<Element['animate']>) {
      const animation = animate.apply(this, args)
      if (this.matches('.tab-container, .tabs')) animation.pause()
      return animation
    }
  })
}

async function prepareMotionFiles(page: Page, count: number) {
  const principal = await (await page.request.get('/api/v1/auth/me')).json()
  const headers = { 'X-CSRF-Token': principal.csrfToken }
  const folder = `动效-${Date.now()}`
  const paths = Array.from({ length: count }, (_, i) => `${folder}/${String(i + 1).padStart(2, '0')}-标签动效示例.md`)
  expect((await page.request.post('/api/v1/directories', { headers, data: { path: folder } })).status()).toBe(201)
  for (const path of paths) {
    expect((await page.request.post('/api/v1/files', { headers, data: { path, content: '# 动效示例\n' } })).status()).toBe(201)
  }
  await page.getByRole('button', { name: '刷新文件列表' }).click()
  const row = (path: string) => page.locator(`[data-entry-path=${JSON.stringify(path)}]`)
  const tab = (path: string) => page.locator(`[data-tab-path=${JSON.stringify(path)}]`)
  return { folder, paths, row, tab }
}

async function finishAnimations(locator: Locator) {
  await locator.evaluate(node => node.getAnimations({ subtree: true }).forEach(animation => animation.finish()))
}

test('横向滚动至末端仍正确补间关闭位置', async ({ page }) => {
  await page.setViewportSize({ width: 850, height: 800 })
  await pauseTabAnimations(page)
  await login(page, 'light')
  const { folder, paths, row, tab } = await prepareMotionFiles(page, 8)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await row(folder).click()
  for (const path of paths) {
    await row(path).click()
    await expect(tab(path)).toBeVisible()
  }
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  const strip = page.locator('.tabs')
  const oldScroll = await strip.evaluate(node => { node.scrollLeft = node.scrollWidth; return node.scrollLeft })
  expect(oldScroll).toBeGreaterThan(0)
  const survivor = tab(paths[5]), closed = tab(paths[6])
  const oldX = (await survivor.boundingBox())!.x
  const closedWidth = (await closed.boundingBox())!.width
  await closed.locator('.tab-close-target').click()
  await expect(closed).toHaveCount(0)
  const start = await motionFrame(survivor, 0, 'transform')
  expect(start.x).toBeCloseTo(oldX, 2)
  const mid = await motionFrame(survivor, 65, 'transform')
  expect(mid.x).toBeGreaterThan(oldX)
  expect(mid.x).toBeLessThan(oldX + closedWidth)
  await finishAnimations(strip)
  expect((await survivor.boundingBox())!.x).toBeCloseTo(oldX + closedWidth, 0)
  expect(await strip.evaluate(node => node.scrollLeft)).toBeCloseTo(oldScroll - closedWidth, 0)
  await expect(page.getByRole('tab')).toHaveCount(paths.length - 1)
  await expect(strip.locator(':scope > *')).toHaveCount(paths.length - 1)
})

test('超过 200 个直接子项和移动抽屉自动展开不播放动效', async ({ page }) => {
  await login(page, 'light')
  const { folder, paths: [first], row } = await prepareMotionFiles(page, 201)
  const branch = row(folder).locator('../..').locator(':scope > .folder-children')
  await pauseFolderTransitions(page)
  await row(folder).click()
  await expect(row(first)).toBeVisible()
  await expect(branch).not.toHaveAttribute('data-motion')
  expect(await branch.evaluate(node => node.getAnimations({ subtree: true }).filter(animation => animation instanceof CSSTransition && animation.transitionProperty === 'grid-template-rows').length)).toBe(0)
  await row(folder).press('ArrowLeft')
  await expect(branch).toHaveCount(0)

  const small = await prepareMotionFiles(page, 1)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await small.row(small.folder).click()
  await small.row(small.paths[0]).click()
  await expect(small.tab(small.paths[0])).toBeVisible()
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.setViewportSize({ width: 390, height: 840 })
  const toggle = page.getByRole('button', { name: '展开文件列表', exact: true })
  if (await toggle.isVisible()) await toggle.click()
  const automatic = small.row(small.folder).locator('../..').locator(':scope > .folder-children')
  await expect(small.row(small.paths[0])).toBeVisible()
  await expect(automatic).not.toHaveAttribute('data-motion')
  expect(await automatic.evaluate(node => node.getAnimations({ subtree: true }).length)).toBe(0)
})

for (const theme of ['light', 'dark'] as const) {
  test(`${theme}：文件夹与标签关键帧、关闭状态和静态布局`, async ({ page }) => {
    await pauseTabAnimations(page)
    await login(page, theme)
    const { folder, paths: [first, second, third], row, tab } = await prepareMotionFiles(page, 3)
    const capture = (name: string) => page.screenshot({ path: `../artifacts/motion/${theme}-${name}.png` })
    const folderRow = row(folder)
    const branch = folderRow.locator('../..').locator(':scope > .folder-children')
    const items = branch.locator('.folder-children-items')
    const arrow = folderRow.locator('..').locator('.entry-expander > svg')
    const following = page.locator('.explorer-empty-space')

    await pauseFolderTransitions(page)
    await folderRow.press('ArrowRight')
    const start = await motionFrame(branch, 0, 'grid-template-rows')
    const mid = await motionFrame(branch, 65, 'grid-template-rows')
    const midItems = await motionFrame(items, 65, 'opacity')
    const midShift = await motionFrame(items, 65, 'transform')
    const midArrow = await motionFrame(arrow, 65, 'transform')
    await capture('folder-open-mid')
    const end = await motionFrame(branch, 220, 'grid-template-rows', true)
    expect(start).toMatchObject({ height: 0, duration: 220 })
    expect(mid.height).toBeGreaterThan(0)
    expect(mid.height).toBeLessThan(end.height)
    expect(midItems.opacity).toBeGreaterThan(0)
    expect(midItems.opacity).toBeLessThan(1)
    expect(midShift.dy).toBeGreaterThan(-4)
    expect(midShift.dy).toBeLessThan(0)
    expect(midArrow).toMatchObject({ duration: 220 })
    expect(midArrow.rotation).toBeGreaterThan(0)
    expect(midArrow.rotation).toBeLessThan(90)
    await finishAnimations(folderRow.locator('../..'))
    await expect(branch).not.toHaveAttribute('data-motion')
    expect(await branch.boundingBox()).toMatchObject({ y: end.y, height: end.height })
    const finalFollowing = (await following.boundingBox())!.y
    await capture('folder-open-end')

    await folderRow.press('ArrowLeft')
    const closing = await motionFrame(branch, 85, 'grid-template-rows')
    const closingItems = await motionFrame(items, 85, 'opacity')
    expect(closing).toMatchObject({ duration: 140 })
    expect(closing.height).toBeGreaterThan(0)
    expect(closing.height).toBeLessThan(end.height)
    expect(closingItems.opacity).toBeGreaterThan(0)
    expect(closingItems.opacity).toBeLessThan(1)
    expect((await motionFrame(arrow, 85, 'transform')).duration).toBe(140)
    await expect(branch).toHaveAttribute('inert', '')
    await expect(page.getByRole('button', { name: first.split('/').at(-1), exact: true })).toHaveCount(0)
    await folderRow.press('ArrowDown')
    await expect(row(first)).not.toBeFocused()
    await capture('folder-close-mid')
    await finishAnimations(folderRow.locator('../..'))
    await expect(row(first)).toHaveCount(0)

    await page.emulateMedia({ reducedMotion: 'reduce' })
    await folderRow.click()
    expect(await branch.boundingBox()).toMatchObject({ y: end.y, height: end.height })
    expect((await following.boundingBox())!.y).toBe(finalFollowing)
    expect(await branch.evaluate(node => node.getAnimations({ subtree: true }).length)).toBe(0)
    await row(first).click()
    await expect(tab(first)).toBeVisible()
    expect(await tab(first).evaluate(node => node.getAnimations().filter(animation => !(animation instanceof CSSTransition)).length)).toBe(0)
    await page.emulateMedia({ reducedMotion: 'no-preference' })

    await row(second).click()
    const tabStart = await motionFrame(tab(second), 0, 'width')
    const tabMid = await motionFrame(tab(second), 60, 'width')
    await capture('tab-open-mid')
    await finishAnimations(tab(second))
    const tabEnd = (await tab(second).boundingBox())!
    expect(tabStart).toMatchObject({ width: 0, opacity: 0, duration: 220 })
    expect(tabMid.width).toBeGreaterThan(0)
    expect(tabMid.width).toBeLessThan(tabEnd.width)
    expect(tabMid.opacity).toBeGreaterThan(0)
    expect(tabMid.opacity).toBeLessThan(1)
    expect(tabStart.x).toBeCloseTo(tabEnd.x, 2)
    await capture('tab-open-end')

    await row(third).click()
    const last = tab(third)
    await motionFrame(last, 60, 'width')
    await finishAnimations(last)
    const oldX = (await last.boundingBox())!.x
    await tab(second).locator('.tab-close-target').click()
    await expect(tab(second)).toHaveCount(0)
    await expect(page.getByRole('tab')).toHaveCount(2)
    const slideStart = await motionFrame(last, 0, 'transform')
    const slideMid = await motionFrame(last, 65, 'transform')
    await motionFrame(page.locator('.tabs'), 65, 'width')
    expect(slideStart.duration).toBe(220)
    expect(slideStart.x).toBeCloseTo(oldX, 2)
    expect(slideMid.x).toBeLessThan(oldX)
    expect(slideMid.x).toBeGreaterThan(tabEnd.x)
    await capture('tab-close-mid')
    await finishAnimations(page.locator('.tabs'))
    expect((await last.boundingBox())!.x).toBeCloseTo(tabEnd.x, 2)
    await expect(last.getByRole('tab')).toBeFocused()
    await expect(page.locator('.tabs > *')).toHaveCount(2)
    await capture('tab-close-end')

    await page.reload()
    await expect(page.getByRole('tab')).toHaveCount(2)
    expect(await page.locator('.tab-container').evaluateAll(tabs => tabs.some(tab => tab.getAnimations().some(animation => !(animation instanceof CSSTransition))))).toBe(false)
  })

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
