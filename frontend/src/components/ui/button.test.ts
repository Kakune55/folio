import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test } from 'vitest'
import { Button } from './button'

test('主按钮可与图标尺寸和禁用状态组合，不改变默认按钮样式', () => {
  expect(renderToStaticMarkup(createElement(Button, { variant: 'primary', size: 'icon', disabled: true })))
    .toBe('<button class="button button-primary button-icon" disabled=""></button>')
  expect(renderToStaticMarkup(createElement(Button))).toBe('<button class="button button-ghost"></button>')
})
