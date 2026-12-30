import type { CodeChange } from '../../../shared/codeChanges'
import { fileExtension, pathKey, type FilePreview } from '../../../shared/preview'

const folderOf = (file: CodeChange) => pathKey(file.filePath).replace(/[^/]+$/, '')
const available = (file: CodeChange) => !file.reverted && file.operation !== 'deleted'

// Keep independent deliverables and edits visible. Only group new web support
// files when this same turn also produced a page in their directory.
export function groupWebFiles(files: CodeChange[]) {
  const folders = new Set(files.filter(file => available(file) && /^\.html?$/.test(fileExtension(file.filePath))).map(folderOf))
  const primary: CodeChange[] = []
  const supporting: CodeChange[] = []
  for (const file of files) {
    const name = pathKey(file.filePath).split('/').pop()!
    const related = folders.has(folderOf(file)) && available(file) && file.operation !== 'edited'
      && /^(?:.+\.(?:css|js)|readme\.md)$/i.test(name)
    if (related) supporting.push(file)
    else primary.push(file)
  }
  return { primary, supporting }
}

export function previewDocument(content: string, interactive: boolean) {
  // The sandbox also gives each document an opaque origin. Never run scripts in the chat.
  const policy = "default-src 'none'; base-uri 'none'; form-action 'none'; img-src data: blob:; media-src data: blob:; style-src 'unsafe-inline'; font-src data:;" +
    (interactive ? " script-src 'unsafe-inline';" : '')
  const escape = interactive
    ? '<script>addEventListener("keydown", e => { if (e.key === "Escape" && !e.defaultPrevented) parent.postMessage("sage-preview-escape", "*") })</script>'
    : ''
  return '<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="' + policy + '">' + escape + content
}

type Asset = { name: string; tag: 'style' | 'script' }
type Plan = { assets?: Asset[]; reason?: string }

// Only inspect inert markup. Never resolve a URL in the renderer or send
// a document-supplied path to the filesystem.
export function previewResources(html: string, stylesOnly = false): Plan | null {
  if (!/<(?:link|script)\b/i.test(html)) return null
  const template = document.createElement('template')
  template.innerHTML = html
  const doc = template.content
  const refs = Array.from(doc.querySelectorAll('link[rel~="stylesheet" i][href]' + (stylesOnly ? '' : ',script[src]')))
  if (!refs.length) return null
  if (doc.querySelector('base,meta[http-equiv="Content-Security-Policy" i]') || (!stylesOnly && doc.querySelector('script:not([src])')) || refs.length > 12)
    return { reason: '此页的安全策略、脚本组合或资源数量超出隔离预览支持范围。' }
  const assets: Asset[] = []
  for (const ref of refs) {
    const script = ref.localName === 'script'
    const name = (ref.getAttribute(script ? 'src' : 'href') ?? '').replace(/^\.\//, '')
    if (!/^[\p{L}\p{N}_-][\p{L}\p{N}_. -]*$/u.test(name) || !(script ? /\.js$/i : /\.css$/i).test(name))
      return { reason: '仅支持同目录的 CSS 和普通 JavaScript，不加载跨目录或远程资源。' }
    const allowed = script ? ['src', 'defer'] : ['rel', 'href']
    if (ref.namespaceURI !== 'http://www.w3.org/1999/xhtml' || ref.getAttributeNames().some(key => !allowed.includes(key)) ||
        (!script && ref.getAttribute('rel')?.toLowerCase() !== 'stylesheet'))
      return { reason: '仅支持普通样式表和经典脚本，不支持模块、异步脚本或额外加载属性。' }
    assets.push({ name, tag: script ? 'script' : 'style' })
  }
  return { assets }
}

// Read only snapshots from the same assistant turn. changes.preview checks
// the workspace grant again in the main process, including for old records.
type ReadSnapshot = (id: string) => Promise<FilePreview>
async function readAssets(html: string, entry: CodeChange, siblings: CodeChange[], assets: Asset[], read: ReadSnapshot) {
  const folder = folderOf(entry)
  const sources = []
  let size = html.length
  for (const { name, tag } of assets) {
    const file = siblings.find(item => pathKey(item.filePath) === pathKey(folder + name))
    if (!file || !available(file))
      throw new Error('本轮缺少同目录资源 ' + name + '，未加载资源。')
    const asset = await read(file.id)
    if (asset.name !== name || asset.kind !== 'text' || !asset.content?.trim())
      throw new Error('无法读取生成版本中的 ' + name + '。')
    size += asset.content.length
    if (size > 2_000_000) throw new Error('页面及资源过大，无法隔离预览。')
    if (tag === 'style' && /@import\b|url\s*\(/i.test(asset.content))
      throw new Error('不支持引用其他资源的样式表。')
    sources.push({ tag, text: asset.content })
  }
  return sources
}

export async function thumbnailDocument(entry: CodeChange, siblings: CodeChange[], read: ReadSnapshot) {
  const { kind, content } = await read(entry.id)
  if (kind !== 'html' || !content?.trim() || !available(entry)) throw new Error('网页快照不可用。')
  const plan = previewResources(content, true)
  if (plan?.reason) throw new Error(plan.reason)
  const styles = await readAssets(content, entry, siblings, plan?.assets ?? [], read)
  // Build the static copy in a document without a browsing context. Remove
  // scripts and replace links before the sandbox sees any resource requests.
  const doc = document.implementation.createHTMLDocument('')
  doc.documentElement.innerHTML = content
  doc.querySelectorAll('script').forEach(script => script.remove())
  doc.querySelectorAll('link[rel~="stylesheet" i][href]').forEach((link, i) => {
    const style = doc.createElement('style')
    style.textContent = styles[i].text.replaceAll('<', '\\3c ')
    link.replaceWith(style)
  })
  return previewDocument(doc.documentElement.outerHTML, false)
}

export async function snapshotDocument(html: string, entry: CodeChange, siblings: CodeChange[], assets: Asset[],
  read: ReadSnapshot) {
  const current = await read(entry.id)
  if (current.kind !== 'html' || current.content !== html || !available(entry))
    throw new Error('当前文件与生成版本不一致，未加载其他资源。')
  const sources = await readAssets(html, entry, siblings, assets, read)
  // Text nodes are created only inside the existing opaque-origin iframe.
  // Escape every "<" so snapshot text cannot terminate the bootstrap tag.
  const json = JSON.stringify(sources).replace(/</g, '\\u003c')
  return '<script>document.addEventListener("readystatechange",()=>{if(document.readyState!=="interactive")return;for(const a of ' + json +
    '){const n=document.createElement(a.tag);n.textContent=a.text;document.head.append(n)}},{once:true})</script>' + html
}
