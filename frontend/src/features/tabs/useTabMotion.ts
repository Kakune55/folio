import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'

const reducedMotion = '(prefers-reduced-motion: reduce)'
type StripSnapshot = { width: number; positions: Map<string, number> }

export function useTabMotion() {
  const tabsRef = useRef<HTMLDivElement>(null)
  const opening = useRef(new Set<string>())
  const closing = useRef<StripSnapshot | undefined>(undefined)
  const slides = useRef(new WeakMap<HTMLElement, Animation>())
  const stripResize = useRef<Animation | undefined>(undefined)
  const running = useRef(new Set<Animation>())

  const markNewTab = useCallback((path: string) => {
    if (!matchMedia(reducedMotion).matches) opening.current.add(path)
  }, [])

  const removeWithMotion = useCallback((path: string, remove: () => boolean) => {
    const strip = tabsRef.current
    if (!strip || matchMedia(reducedMotion).matches) return remove()
    const previous = closing.current
    const { left, width } = strip.getBoundingClientRect()
    // 相对标签栏可视区记录位置，也覆盖关闭时滚动范围缩小造成的 scrollLeft 钳制。
    const positions = new Map([...strip.querySelectorAll<HTMLElement>('[data-tab-path]')]
      .filter(tab => tab.dataset.tabPath !== path)
      .map(tab => [tab.dataset.tabPath!, tab.getBoundingClientRect().left - left]))
    closing.current = { width, positions }
    const removed = remove()
    if (!removed) closing.current = previous
    return removed
  }, [])

  useLayoutEffect(() => {
    const opened = opening.current, before = closing.current
    if (!opened.size && !before) return
    opening.current = new Set()
    closing.current = undefined
    const strip = tabsRef.current
    if (!strip || matchMedia(reducedMotion).matches) return
    const css = getComputedStyle(strip)
    const options = { duration: Number.parseFloat(css.getPropertyValue('--motion-base')), easing: css.getPropertyValue('--ease-out').trim(), fill: 'backwards' } as const
    const animate = (node: HTMLElement, frames: Keyframe[]) => {
      const animation = node.animate(frames, options)
      const active = running.current
      active.add(animation)
      const cleanup = () => active.delete(animation)
      void animation.finished.then(cleanup, cleanup)
      return animation
    }
    const tabs = [...strip.querySelectorAll<HTMLElement>('[data-tab-path]')]
    if (before || opened.size) stripResize.current?.cancel()
    if (before) {
      for (const tab of tabs) slides.current.get(tab)?.cancel()
    }
    const { left, width: stripWidth } = strip.getBoundingClientRect()
    const positions = tabs.map(tab => ({ tab, rect: tab.getBoundingClientRect(), path: tab.dataset.tabPath! }))
    // 标签栏未撑满时也同步收缩可视区，避免右侧标签在补间或恢复焦点时被裁切、滚动。
    if (before && tabs.length > 0 && before.width > stripWidth) {
      stripResize.current = animate(strip, [{ width: `${before.width}px` }, { width: `${stripWidth}px` }])
    }
    for (const { tab, rect, path } of positions) {
      const old = before?.positions.get(path)
      const dx = old === undefined ? 0 : old - (rect.left - left)
      if (dx) slides.current.set(tab, animate(tab, [{ transform: `translateX(${dx}px)` }, { transform: 'none' }]))
      if (opened.has(path) && rect.width > 0) {
        const width = `${rect.width}px`
        animate(tab, [
          { width: '0px', minWidth: '0px', borderRightWidth: '0px', opacity: 0, overflow: 'clip' },
          { width, minWidth: width, borderRightWidth: getComputedStyle(tab).borderRightWidth, opacity: 1, overflow: 'clip' },
        ])
      }
    }
  })

  useEffect(() => {
    const media = matchMedia(reducedMotion), active = running.current
    const cancel = () => { for (const animation of active) animation.cancel() }
    const change = () => { if (media.matches) cancel() }
    media.addEventListener('change', change)
    return () => { media.removeEventListener('change', change); cancel() }
  }, [])

  return { tabsRef, markNewTab, removeWithMotion }
}
