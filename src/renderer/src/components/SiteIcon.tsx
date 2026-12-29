import React, { useEffect, useRef, useState } from 'react'
import AppIcon from './AppIcon'
import styles from './ReplyLink.module.css'

type Icon = string | null
type Listener = (icon: Icon) => void
type Job = { listeners: Set<Listener>; started: boolean }

const jobs = new Map<string, Job>()
const cache = new Map<string, { icon: Icon; expires: number }>()
const visibility = new WeakMap<Element, (visible: boolean) => void>()
let observer: IntersectionObserver | undefined
let active = 0
let cacheSize = 0

function cached(origin: string) {
  const hit = cache.get(origin)
  if (hit && hit.expires > Date.now()) return hit.icon
}

function remember(origin: string, icon: Icon) {
  cacheSize -= cache.get(origin)?.icon?.length ?? 0
  cache.delete(origin)
  cacheSize += icon?.length ?? 0
  cache.set(origin, { icon, expires: Date.now() + (icon ? 3600000 : 120000) })
  while (cache.size > 128 || cacheSize > 2 * 1024 * 1024) {
    const oldest = cache.keys().next().value!
    cacheSize -= cache.get(oldest)?.icon?.length ?? 0
    cache.delete(oldest)
  }
}

async function load(origin: string): Promise<Icon> {
  try {
    const icon = await window.electronAPI?.siteIcon?.(origin)
    if (!icon) return null
    // Decode once before publishing. Broken files never display a broken image.
    const image = new Image()
    image.src = icon
    await image.decode()
    return icon
  } catch { return null }
}

function pump() {
  for (const [origin, job] of jobs) {
    if (active >= 4) break
    if (job.started) continue
    active++
    job.started = true
    void load(origin).then(icon => {
      active--
      jobs.delete(origin)
      remember(origin, icon)
      job.listeners.forEach(notify => notify(icon))
      pump()
    })
  }
}

function subscribe(origin: string, notify: Listener) {
  const hit = cached(origin)
  if (hit !== undefined) {
    notify(hit)
    return
  }
  let job = jobs.get(origin)
  if (!job) {
    job = { listeners: new Set(), started: false }
    jobs.set(origin, job)
  }
  job.listeners.add(notify)
  pump()
  return () => {
    job.listeners.delete(notify)
    if (!job.started && !job.listeners.size) jobs.delete(origin)
  }
}

// WebLink is keyed by URL. Preview headers and result pills share this queue.
export default function SiteIcon({ origin }: { origin: string }) {
  const slot = useRef<HTMLSpanElement>(null)
  const [icon, setIcon] = useState(() => cached(origin))
  useEffect(() => {
    if (icon !== undefined) return
    const target = slot.current!
    let unsubscribe: (() => void) | undefined
    observer ??= new IntersectionObserver(entries => {
      for (const entry of entries) visibility.get(entry.target)?.(entry.isIntersecting)
    })
    visibility.set(target, visible => {
      unsubscribe?.()
      unsubscribe = visible ? subscribe(origin, setIcon) : undefined
    })
    observer.observe(target)
    return () => {
      observer?.unobserve(target)
      visibility.delete(target)
      unsubscribe?.()
    }
  }, [origin, icon])
  return <span className={styles.siteIcon} ref={slot} aria-hidden="true">
    {icon ? <img src={icon} width="16" height="16" alt="" decoding="async" draggable={false}
      onError={() => { remember(origin, null); setIcon(null) }} /> :
      icon === null && <AppIcon name="globe" size={14} />}
  </span>
}
