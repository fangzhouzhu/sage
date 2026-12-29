import { requestReportImage } from './reportImageRequest'
import { htmlAttribute } from './reportImages'

const iconLimit = 128 * 1024
const headLimit = 32 * 1024
const pending = new Map<string, Promise<string | null>>()

function iconType(bytes: Buffer) {
  if (bytes.length < 12) return
  if (bytes.readUInt32BE() === 0x00000100 && bytes.readUInt16LE(4)) return 'image/x-icon'
  if (bytes.readUInt32BE() === 0x89504e47 && bytes.readUInt32BE(4) === 0x0d0a1a0a) return 'image/png'
  if (bytes.readUInt16BE() === 0xffd8 && bytes[2] === 0xff) return 'image/jpeg'
  if (/^GIF8[79]a/.test(bytes.toString('ascii', 0, 6))) return 'image/gif'
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp'
  const text = bytes.toString('utf8')
  if (/^\s*(?:<\?xml[^>]*>\s*)?<svg[\s>]/i.test(text) &&
    !/<(?:script|foreignObject|animate\w*|set)\b|\son\w+\s*=|href\s*=\s*["'](?!#)/i.test(text)) return 'image/svg+xml'
}

async function loadIcon(origin: string) {
  try {
    const root = new URL(origin)
    if (root.origin !== origin || !/^https?:$/.test(root.protocol) || root.port) return null
    // One deadline and request budget across redirects and the optional <link> lookup.
    const signal = AbortSignal.timeout(3500)
    let remaining = 4
    const seen = new Set<string>()
    async function read(url: URL, head = false): Promise<{ url: URL; data: Buffer } | undefined> {
      while (remaining-- > 0) {
        signal.throwIfAborted()
        url.hash = ''
        if (url.port || url.href.length > 2048 || seen.has(url.href) ||
          (root.protocol === 'https:' && url.protocol !== 'https:')) throw new Error('Invalid icon URL')
        seen.add(url.href)
        const response = await requestReportImage(url.href, {
          accept: head ? 'text/html' : 'image/*', 'user-agent': 'Sage Site Icon',
        }, signal)
        const reader = response.body?.getReader()
        try {
          const location = response.headers.get('location')
          if (location && [301, 302, 303, 307, 308].includes(response.status)) {
            url = new URL(location, url)
            continue
          }
          if (response.status === 404 || response.status === 410) return
          if (!response.ok || !reader) throw new Error('Icon unavailable')
          const html = /^text\/html\b/i.test(response.headers.get('content-type') ?? '')
          if (html !== head) return
          if (!head && Number(response.headers.get('content-length')) > iconLimit) throw new Error('Oversized icon')
          const chunks: Uint8Array[] = []
          let size = 0
          let tail = ''
          while (true) {
            const { done, value } = await reader.read()
            if (done) break
            if (!head && size + value.length > iconLimit) throw new Error('Oversized icon')
            chunks.push(head ? value.subarray(0, headLimit - size) : value)
            size += value.length
            if (head) {
              tail += Buffer.from(chunks.at(-1)!).toString('latin1')
              if (size >= headLimit || /<\/head\s*>/i.test(tail)) break
              tail = tail.slice(-12)
            }
          }
          return { url, data: Buffer.concat(chunks) }
        } finally {
          await reader?.cancel().catch(() => {})
        }
      }
    }

    const icon = async (url: URL) => {
      const result = await read(url)
      const type = result && iconType(result.data)
      return type ? 'data:' + type + ';base64,' + result.data.toString('base64') : null
    }
    const standard = await icon(new URL('/favicon.ico', root))
    if (standard) return standard
    // Never send the search result path, query, cookies or referrer to discover an icon.
    const page = await read(root, true)
    if (!page) return null
    const head = page.data.toString('utf8').split(/<\/head\s*>/i, 1)[0]
    for (const [tag] of head.matchAll(/<link\b[^<>]*>/gi)) {
      if (!/(?:^|\s)icon(?:\s|$)/i.test(htmlAttribute(tag, 'rel'))) continue
      const raw = htmlAttribute(tag, 'href')
      if (!raw) continue
      const url = new URL(raw, page.url)
      if (!seen.has(url.href)) return await icon(url)
    }
  } catch { /* Site metadata must never surface a chat error. */ }
  return null
}

export function siteIcon(origin: string) {
  if (typeof origin !== 'string' || origin.length > 512) return null
  const existing = pending.get(origin)
  if (existing) return existing
  if (pending.size >= 4) return null
  const job = loadIcon(origin).finally(() => pending.delete(origin))
  pending.set(origin, job)
  return job
}
