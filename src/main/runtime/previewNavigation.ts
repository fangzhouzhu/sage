import type { WebContents, WebFrameMain } from 'electron'

function inPreview(frame: WebFrameMain | null | undefined) {
  // Same-document anchors can change the URL without a navigation event.
  for (let current = frame; current; current = current.parent) {
    if (/^about:srcdoc(?:[?#]|$)/i.test(current.url)) return true
  }
  return false
}

export function bindPreviewNavigation(owner: WebContents) {
  owner.on('will-frame-navigate', event => {
    if (inPreview(event.initiator) || inPreview(event.frame)) event.preventDefault()
  })
}
