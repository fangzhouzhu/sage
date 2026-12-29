import React, { useLayoutEffect, useRef, useState } from 'react'
import styles from './Workbench.module.css'

export default function PanelResize({ side, label, min, max, initial }: {
  side: 'left' | 'right'; label: string; min: number; max?: number; initial: number
}) {
  const key = 'sage-panel-' + side
  const handle = useRef<HTMLDivElement>(null)
  const start = useRef<{ x: number; width: number }>()
  const [limit, setLimit] = useState(max ?? initial)
  const [preferred, setPreferred] = useState(() => {
    try { return Number(localStorage.getItem(key)) || initial }
    catch { return initial }
  })
  const clamp = (value: number) => Math.max(min, Math.min(limit, Math.round(value)))
  const width = clamp(preferred)
  const direction = side === 'left' ? 1 : -1

  useLayoutEffect(() => {
    const split = handle.current?.parentElement?.parentElement
    if (max !== undefined || !split) return
    // Reserve half of a narrow workspace, or 500px on a wide desktop, for chat.
    const update = () => {
      const available = split.clientWidth
      setLimit(Math.max(min, available - Math.min(500, Math.ceil(available / 2))))
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(split)
    return () => observer.disconnect()
  }, [max, min])

  useLayoutEffect(() => {
    handle.current?.parentElement?.style.setProperty('--panel-width', width + 'px')
  }, [width])

  function save(value: number) {
    setPreferred(value)
    try { localStorage.setItem(key, String(value)) } catch { /* Retain this session's width. */ }
  }
  return <div ref={handle} role="separator" tabIndex={0} aria-label={label} title={label + ' · 拖动调整，双击重置'}
    aria-orientation="vertical" aria-valuemin={min} aria-valuemax={limit} aria-valuenow={width}
    className={styles.resize} data-side={side}
    onPointerDown={e => {
      if (e.button !== 0 || !e.isPrimary) return
      // The sidebar edge follows the cursor. The workspace keeps the grab
      // offset so its wider handle doesn't jump on the first movement.
      const x = side === 'left' ? e.currentTarget.parentElement!.getBoundingClientRect().left + width : e.clientX
      start.current = { x, width }
      e.currentTarget.setPointerCapture(e.pointerId)
    }}
    onPointerMove={e => {
      if (!start.current || !e.currentTarget.hasPointerCapture(e.pointerId)) return
      setPreferred(clamp(start.current.width + direction * (e.clientX - start.current.x)))
    }}
    onLostPointerCapture={() => {
      if (start.current && width !== start.current.width) save(width)
      start.current = undefined
    }}
    onDoubleClick={() => save(initial)}
    onKeyDown={e => {
      switch (e.key) {
        case 'ArrowLeft': save(clamp(width - 16 * direction)); break
        case 'ArrowRight': save(clamp(width + 16 * direction)); break
        case 'Home': save(min); break
        case 'End': save(limit); break
        default: return
      }
      e.preventDefault()
    }} />
}
