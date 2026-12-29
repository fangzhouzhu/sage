import type { WebContents } from 'electron'
import { isWindowZoom } from '../../shared/appearance'

// A focused webview receives keyboard input instead of its host. Apply one
// shared zoom step to the shell and all tabs, including background tabs.
export function bindWindowZoom(owner: WebContents, onZoom: (factor: number) => void) {
  const tabs = new Set<WebContents>()
  let percent = 100
  function apply(next: number) {
    percent = next
    for (const tab of tabs) {
      if (!tab.isDestroyed()) tab.setZoomFactor(percent / 100)
    }
    onZoom(percent / 100)
  }
  owner.ipc.on('window:set-zoom', (event, value: unknown) => {
    if (event.senderFrame === owner.mainFrame && isWindowZoom(value)) apply(value)
  })
  function attach(contents: WebContents) {
    tabs.add(contents)
    contents.once('destroyed', () => tabs.delete(contents))
    const sync = () => {
      if (!contents.isDestroyed() && Math.abs(contents.getZoomFactor() - percent / 100) > 0.001) {
        contents.setZoomFactor(percent / 100)
      }
    }
    contents.on('did-finish-load', sync)
    contents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown' || input.alt || input.isComposing ||
        !(input.control || (process.platform === 'darwin' && input.meta))) return
      let next: number
      if (input.key === '+' || input.key === '=' || input.code === 'NumpadAdd') next = percent + 10
      else if (input.key === '-' || input.code === 'NumpadSubtract') next = percent - 10
      else if (input.key === '0' || input.code === 'Numpad0') next = 100
      else return
      event.preventDefault()
      if (!isWindowZoom(next) || owner.isDestroyed()) return
      apply(next)
      owner.send('window:zoom-changed', next)
    })
  }
  attach(owner)
  owner.on('did-attach-webview', (_event, guest) => attach(guest))
}
