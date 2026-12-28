import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import styles from './SelectionActions.module.css'

export default function SelectionActions({ scroll, onQuote }: {
  scroll: React.RefObject<HTMLDivElement>
  onQuote: (quote: string, side: boolean) => void
}) {
  const menu = useRef<HTMLDivElement>(null)
  const [selection, setSelection] = useState<{ text: string; rect: DOMRect } | null>(null)

  useEffect(() => {
    const root = scroll.current
    if (!root) return
    let dragging = false
    const hide = () => setSelection(null)
    const update = () => {
      if (dragging || menu.current?.contains(document.activeElement)) return
      const selected = window.getSelection()
      if (!selected?.rangeCount || selected.isCollapsed) return hide()
      const range = selected.getRangeAt(0)
      if (!root.contains(range.commonAncestorContainer)) return hide()
      const element = range.commonAncestorContainer instanceof Element
        ? range.commonAncestorContainer : range.commonAncestorContainer.parentElement
      if (!element?.closest('[data-chat-text], .markdown-body') ||
          element.closest('button, textarea, input, dialog, [contenteditable]')) return hide()
      const text = selected.toString().trim()
      const rect = range.getBoundingClientRect()
      if (!text || !rect.height) return hide()
      setSelection({ text, rect })
    }
    const down = (event: PointerEvent) => {
      if (menu.current?.contains(event.target as Node)) return
      dragging = event.button === 0 && root.contains(event.target as Node)
      hide()
    }
    const up = () => {
      if (!dragging) return
      dragging = false
      update()
    }
    const keyboard = (event: KeyboardEvent) => {
      if (!menu.current || event.defaultPrevented) return
      const focused = menu.current.contains(document.activeElement)
      if (event.key === 'Escape') {
        event.preventDefault()
        hide()
        if (focused) root.focus({ preventScroll: true })
      } else if (event.key === 'Tab' && !focused && !event.shiftKey) {
        event.preventDefault()
        menu.current.querySelector('button')?.focus()
      }
    }
    const leave = (event: FocusEvent) => {
      if (!menu.current?.contains(event.target as Node)) hide()
    }
    document.addEventListener('selectionchange', update)
    document.addEventListener('pointerdown', down)
    document.addEventListener('pointerup', up)
    document.addEventListener('pointercancel', up)
    document.addEventListener('keydown', keyboard)
    document.addEventListener('focusin', leave)
    root.addEventListener('scroll', hide, true)
    window.addEventListener('resize', hide)
    return () => {
      document.removeEventListener('selectionchange', update)
      document.removeEventListener('pointerdown', down)
      document.removeEventListener('pointerup', up)
      document.removeEventListener('pointercancel', up)
      document.removeEventListener('keydown', keyboard)
      document.removeEventListener('focusin', leave)
      root.removeEventListener('scroll', hide, true)
      window.removeEventListener('resize', hide)
    }
  }, [scroll])

  useLayoutEffect(() => {
    if (!selection || !menu.current || !scroll.current) return
    const { rect } = selection
    const bounds = scroll.current.getBoundingClientRect()
    const { offsetWidth: width, offsetHeight: height } = menu.current
    const left = Math.min(bounds.right - width - 4, rect.left + (rect.width - width) / 2)
    const above = rect.top - height - 6
    menu.current.style.left = Math.max(bounds.left + 4, left) + 'px'
    menu.current.style.top = (above >= bounds.top ? above : Math.min(rect.bottom + 6, bounds.bottom - height - 4)) + 'px'
  }, [selection, scroll])

  if (!selection) return null
  const quote = (side: boolean) => {
    window.getSelection()?.removeAllRanges()
    setSelection(null)
    onQuote(selection.text.replace(/^/gm, '> ') + '\n\n', side)
  }
  return createPortal(
    <div ref={menu} role="group" aria-label="引用选中文本" className={styles.menu}
      onMouseDown={event => event.preventDefault()}
      onKeyDown={event => {
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
          event.preventDefault()
          const buttons = event.currentTarget.querySelectorAll('button')
          buttons[document.activeElement === buttons[0] ? 1 : 0].focus()
        }
      }}>
      <button type="button" onClick={() => quote(false)}>添加到对话</button>
      <button type="button" onClick={() => quote(true)}>在侧边聊天中提问</button>
    </div>, document.body)
}
