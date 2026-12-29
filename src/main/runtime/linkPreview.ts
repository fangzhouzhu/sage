import { requestReportImage } from './reportImageRequest'
import { previewLocalHtml } from './browserCheck'
import MarkdownIt from 'markdown-it'

const markdown = new MarkdownIt()
const maxBytes = 256 * 1024
let active: AbortController | undefined

// Hover never uses the workbench cookie jar. Pin DNS on each hop and render
// only the bounded HTML in the existing offline, script-free screenshotter.
async function readPage(address: string, signal: AbortSignal) {
  let url = new URL(address)
  for (let hop = 0; hop <= 3; hop++) {
    signal.throwIfAborted()
    if (url.port || url.href.length > 4096) return
    const response = await requestReportImage(url.href, { accept: 'text/html', 'user-agent': 'Sage Link Preview' }, signal)
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location')
      await response.body?.cancel()
      if (!location) return
      url = new URL(location, url)
      continue
    }
    if (!response.ok || !/^text\/html\b/i.test(response.headers.get('content-type') ?? '')) {
      await response.body?.cancel()
      return
    }
    const reader = response.body?.getReader()
    if (!reader) return
    const chunks: Uint8Array[] = []
    let size = 0
    try {
      while (size < maxBytes) {
        const { done, value } = await reader.read()
        if (done) break
        chunks.push(value.subarray(0, maxBytes - size))
        size += value.length
      }
      return Buffer.concat(chunks).toString('utf8')
    } finally {
      await reader.cancel().catch(() => {})
    }
  }
}

export async function previewLink(address: string) {
  if (typeof address !== 'string' || address.length > 4096) return null
  active?.abort()
  const controller = new AbortController()
  active = controller
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(6000)])
  try {
    const html = await readPage(address, signal)
    if (!html || signal.aborted) return null
    const raw = html.match(/<title\b[^>]*>([^<]{1,1024})<\/title>/i)?.[1] ?? ''
    const title = markdown.utils.unescapeAll(raw).replace(/\s+/g, ' ').trim().slice(0, 200)
    let image = ''
    await previewLocalHtml(html, signal, jpeg => { image = jpeg }, 600).catch(() => {})
    return title || image ? { title, image } : null
  } catch {
    return null
  } finally {
    if (active === controller) active = undefined
  }
}
