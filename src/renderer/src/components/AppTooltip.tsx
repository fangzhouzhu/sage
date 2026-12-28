import { useEffect, useRef } from 'react'
import styles from './AppTooltip.module.css'
import { fullConversationTitle } from '../types/conversation'

export default function AppTooltip() {
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const tooltip = ref.current
    if (!tooltip) return
    tooltip.setAttribute('popover', 'manual')
    let anchor: HTMLElement | null = null
    let title = ''
    let timer: ReturnType<typeof setTimeout> | undefined

    const hide = () => {
      clearTimeout(timer)
      tooltip.hidePopover()
      if (anchor?.getAttribute('title') === '') anchor.setAttribute('title', title)
      anchor = null
    }

    const show = (target: EventTarget | null, delay: number) => {
      const candidate = target instanceof Element ? target.closest('[title], [data-tooltip-overflow]') : null
      if (candidate === anchor && candidate?.getAttribute('title') === '') return
      hide()
      if (!(candidate instanceof HTMLElement) || candidate.matches('iframe, webview')) return
      const overflowOnly = candidate.hasAttribute('data-tooltip-overflow')
      if (overflowOnly && candidate.scrollWidth <= candidate.clientWidth) return
      const value = overflowOnly ? candidate.textContent : candidate.getAttribute('title')
      if (!value?.trim()) return
      anchor = candidate
      title = value
      // An empty title also prevents the browser from showing an inherited tooltip.
      if (!overflowOnly) candidate.setAttribute('title', '')
      timer = setTimeout(async () => {
        const chat = candidate.dataset.titleChat
        let content = value
        if (chat) {
          try {
            content = fullConversationTitle(value, await window.electronAPI.storage.firstUserText(chat))
          } catch { /* Keep the saved title when history is unavailable. */ }
          if (anchor !== candidate || candidate.dataset.titleChat !== chat) return
        }
        if (!candidate.isConnected || (overflowOnly ? candidate.textContent !== value : candidate.getAttribute('title') !== '')) { hide(); return }
        const rect = candidate.getBoundingClientRect()
        if (!rect.width || !rect.height) { hide(); return }
        tooltip.textContent = content
        tooltip.showPopover()
        const above = rect.top - 8
        const below = innerHeight - rect.bottom - 8
        const available = Math.max(above, below)
        const maxHeight = candidate.hasAttribute('data-conversation-tooltip') ? Math.min(240, available) : available
        tooltip.style.maxHeight = maxHeight + 'px'
        tooltip.scrollTop = 0
        const scrollable = tooltip.scrollHeight > tooltip.clientHeight
        tooltip.style.pointerEvents = scrollable ? 'auto' : 'none'
        const { width, height } = tooltip.getBoundingClientRect()
        const left = Math.max(8, Math.min(rect.left + (rect.width - width) / 2, innerWidth - width - 8))
        const gap = !scrollable && height + 8 <= available ? 8 : 0
        const top = height + gap <= below ? rect.bottom + gap : rect.top - height - gap
        tooltip.style.transform = 'translate(' + Math.round(left) + 'px, ' + Math.round(top) + 'px)'
      }, delay)
    }

    const pointerOver = (event: PointerEvent) => {
      if (event.target === tooltip) return
      if (event.pointerType !== 'touch') show(event.target, 420)
    }
    const pointerOut = (event: PointerEvent) => {
      if (event.relatedTarget === tooltip) return
      if (event.target === tooltip && event.relatedTarget instanceof Node && anchor?.contains(event.relatedTarget)) return
      if (event.target === tooltip) { hide(); return }
      if (anchor && event.target instanceof Node && anchor.contains(event.target) &&
        !(event.relatedTarget instanceof Node && anchor.contains(event.relatedTarget))) hide()
    }
    const focusIn = (event: FocusEvent) => {
      if (event.target instanceof HTMLElement && event.target.matches(':focus-visible')) {
        show(event.target.querySelector(':scope > [data-tooltip-overflow]') ?? event.target, 500)
      }
    }
    const keyDown = (event: KeyboardEvent) => { if (event.key === 'Escape') hide() }
    const listeners = new AbortController()
    const options = { capture: true, signal: listeners.signal }
    document.addEventListener('pointerover', pointerOver, options)
    document.addEventListener('pointerout', pointerOut, options)
    const hideOutside = (event: Event) => { if (event.target !== tooltip) hide() }
    document.addEventListener('pointerdown', hideOutside, options)
    document.addEventListener('focusin', focusIn, options)
    document.addEventListener('focusout', hide, options)
    window.addEventListener('keydown', keyDown, options)
    window.addEventListener('scroll', hideOutside, options)
    window.addEventListener('resize', hide, options)
    window.addEventListener('blur', hide, options)
    return () => { listeners.abort(); hide() }
  }, [])

  return <div ref={ref} className={styles.tooltip} role="tooltip" />
}
