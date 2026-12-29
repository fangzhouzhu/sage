import React, { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import AppIcon from './AppIcon'
import SiteIcon from './SiteIcon'
import styles from './ReplyLink.module.css'

export const ReplySource = React.createContext<((address: string) => void) | undefined>(undefined)

type Preview = Awaited<ReturnType<typeof window.electronAPI.previewLink>>
const cache = new Map<string, NonNullable<Preview>>()

export default function ReplyLink({ href, children, siteIcon }: { href: string; children: React.ReactNode; siteIcon?: boolean }) {
  const source = useContext(ReplySource)
  let url: URL
  try { url = new URL(href) } catch { return <>{children}</> }
  if (url.protocol === 'mailto:') return <a href={href} target="_blank" rel="noreferrer">{children}</a>
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return <>{children}</>
  return <WebLink key={url.href} url={url} source={source}>
    {siteIcon && <SiteIcon origin={url.origin} />}{children}
  </WebLink>
}

function WebLink({ url, source, children }: {
  url: URL; source?: (url: string) => void; children: React.ReactNode
}) {
  const anchor = useRef<HTMLAnchorElement>(null)
  const card = useRef<HTMLSpanElement>(null)
  const timer = useRef<number>()
  const [open, setOpen] = useState(false)
  const [preview, setPreview] = useState<Preview>()
  const address = url.href
  const hide = React.useCallback(() => {
    clearTimeout(timer.current)
    setOpen(false)
  }, [])
  const schedule = (show: boolean) => {
    clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setOpen(show), show ? 380 : 160)
  }

  useEffect(() => () => clearTimeout(timer.current), [])
  useEffect(() => {
    if (!open) return
    let current = true
    const cached = cache.get(address)
    if (cached) setPreview(cached)
    else if (!window.electronAPI?.previewLink) setPreview(null)
    else {
      setPreview(undefined)
      window.electronAPI.previewLink(address).then(result => {
        if (!current) return
        if (result) {
          if (cache.size >= 24) cache.delete(cache.keys().next().value!)
          cache.set(address, result)
        }
        setPreview(result)
      }).catch(() => { if (current) setPreview(null) })
    }
    const dismiss = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      if (card.current?.contains(document.activeElement)) anchor.current?.focus({ preventScroll: true })
      hide()
    }
    document.addEventListener('keydown', dismiss, true)
    const scroll = (event: Event) => {
      if (!(event.target instanceof Node) || !card.current?.contains(event.target)) hide()
    }
    window.addEventListener('scroll', scroll, true)
    window.addEventListener('resize', hide)
    return () => {
      current = false
      document.removeEventListener('keydown', dismiss, true)
      window.removeEventListener('scroll', scroll, true)
      window.removeEventListener('resize', hide)
    }
  }, [open, address, hide])

  useLayoutEffect(() => {
    const panel = card.current
    if (!open || !panel || !anchor.current) return
    panel.setAttribute('popover', 'manual')
    panel.showPopover()
    const rect = anchor.current.getBoundingClientRect()
    const below = innerHeight - rect.bottom - 12
    const above = rect.top - 12
    const up = below < panel.offsetHeight && above > below
    panel.style.maxHeight = Math.max(0, up ? above : below) + 'px'
    panel.style.left = Math.max(8, Math.min(rect.left, innerWidth - panel.offsetWidth - 8)) + 'px'
    panel.style.top = (up ? rect.top - panel.offsetHeight - 4 : rect.bottom + 4) + 'px'
  }, [open, preview])

  const follow = (event: React.MouseEvent) => {
    hide()
    if (!source || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    anchor.current?.focus({ preventScroll: true })
    source(address)
  }
  return <span onMouseEnter={() => schedule(true)} onMouseLeave={() => {
    if (!card.current?.contains(document.activeElement)) schedule(false)
  }} onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget)) hide()
  }}>
    <a ref={anchor} href={address} target="_blank" rel="noopener noreferrer" onClick={follow}
      onFocus={event => { if (event.target.matches(':focus-visible')) schedule(true) }}>{children}</a>
    {open && <span ref={card} className={styles.card} role="group" aria-label="网页预览">
      <span className={styles.bar}>
        <SiteIcon origin={url.origin} /><bdi>{url.host}</bdi>
        <a href={address} target="_blank" rel="noopener noreferrer" aria-label="在外部浏览器打开" onClick={hide}>
          打开 <AppIcon name="openExternal" size={14} />
        </a>
      </span>
      <a href={address} target="_blank" rel="noopener noreferrer" onClick={follow} className={styles.body}>
        {preview?.image ? <img src={preview.image} alt="" /> :
          <span className={styles.placeholder} role="status">
            {preview === undefined ? '正在加载预览…' : '暂无网页缩略图'}
          </span>}
        <strong>{preview?.title || anchor.current?.textContent || url.host}</strong>
      </a>
    </span>}
  </span>
}
