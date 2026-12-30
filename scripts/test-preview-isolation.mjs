import { build } from 'esbuild'
import { createRequire } from 'node:module'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'

// Run only synthetic pages, in a new Electron profile. The host has a dummy
// preload bridge and an HTTP control on loopback. Never use a live Sage window.
async function check() {
  const { app, BrowserWindow, ipcMain } = require('electron')
  const { createServer } = require('node:http')
  const { pathToFileURL } = require('node:url')
  const { bindPreviewNavigation } = require('./navigation.cjs')
  const fs = require('node:fs')
  const path = require('node:path')
  const assert = require('node:assert/strict')
  const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
  app.disableHardwareAcceleration()
  app.commandLine.appendSwitch('disable-background-networking')
  app.commandLine.appendSwitch('no-proxy-server')
  app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND, EXCLUDE 127.0.0.1')
  app.setPath('userData', __dirname)
  app.on('window-all-closed', () => {})
  await app.whenReady()
  const page = '<!doctype html><main>host</main>'
  const requests = []
  const server = createServer((req, res) => {
    requests.push(req.url)
    res.setHeader('Content-Type', 'text/html')
    res.end(page)
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = 'http://127.0.0.1:' + server.address().port
  const host = path.join(__dirname, 'host.html')
  const outside = path.join(__dirname, 'marker.txt')
  const bridge = path.join(__dirname, 'host.cjs')
  fs.writeFileSync(host, page)
  fs.writeFileSync(outside, 'test-only marker')
  fs.writeFileSync(bridge, "const {contextBridge,ipcRenderer}=require('electron');contextBridge.exposeInMainWorld('electronAPI',{touch:()=>ipcRenderer.send('touch')})")
  let touches = 0
  ipcMain.on('touch', () => touches++)
  const bundle = fs.readFileSync(path.join(__dirname, 'resources.js'), 'utf8')
  const cases = []
  for (const base of [origin + '/host', pathToFileURL(host).href]) {
    const win = new BrowserWindow({ show: false, webPreferences: { partition: 'probe-' + cases.length,
      sandbox: true, contextIsolation: true, webSecurity: true, nodeIntegration: false, webviewTag: true,
      preload: bridge, backgroundThrottling: false } })
    const wc = win.webContents
    const observed = []
    let popups = 0
    wc.setWindowOpenHandler(() => { popups++; return { action: 'deny' } })
    bindPreviewNavigation(wc)
    wc.session.webRequest.onBeforeRequest((info, done) => {
      observed.push(info.url)
      // Local probes are not blocked by the harness. Count actual arrivals separately.
      done({ cancel: !info.url.startsWith(origin + '/') && !info.url.startsWith('file:') })
    })
    await wc.loadURL(base)
    const js = source => wc.executeJavaScript(source)
    await js(bundle)
    const start = touches
    await js('window.electronAPI.touch()')
    await js('new Promise(done=>{let i=new Image;i.onload=i.onerror=()=>done(true);i.src=' + JSON.stringify(origin + '/control') + '})')
    assert.equal(touches, start + 1)
    assert.equal(requests.filter(url => url === '/control').length, 1)
    assert.ok(observed.includes(origin + '/control'))
    if (base.startsWith('file:')) assert.ok(observed.includes(base))
    requests.length = observed.length = 0
    const marker = pathToFileURL(outside).href
    const run = async (entry, script) => {
      const shell = '<main></main><script defer src="./app.js"></script>'
      const prepare = async (html, code) => {
        const api = window.preview
        const plan = api.previewResources(html)
        const content = await api.snapshotDocument(html, {id:'page',filePath:'/demo/index.html'},
          [{id:'js',filePath:'/demo/app.js'}], plan.assets, async id => id === 'page'
            ? {kind:'html',content:html} : {kind:'text',name:'app.js',content:code})
        const frame = document.querySelector('iframe') ?? document.createElement('iframe')
        frame.setAttribute('sandbox', 'allow-scripts')
        frame.referrerPolicy = 'no-referrer'
        window.probe = null
        window.onmessage = event => {
          if (event.source === frame.contentWindow && event.origin === 'null') window.probe = event.data
        }
        frame.srcdoc = api.previewDocument(content, true)
        if (!frame.isConnected) document.body.replaceChildren(frame)
      }
      await js('(' + prepare.toString() + ')(' + JSON.stringify(shell) + ',' + JSON.stringify(script) + ')')
      for (let i=0; i<60 && !await js('window.probe'); i++) await delay(25)
      const result = await js('window.probe')
      assert.ok(result, entry + ' script did not report')
      await delay(200)
      const hits = requests.splice(0).filter(url => url !== '/favicon.ico')
      const attempts = observed.splice(0).filter(url => url === marker || url.startsWith(origin + '/') && url !== origin + '/favicon.ico')
      const child = wc.mainFrame.frames[0]?.url ?? ''
      cases.push({ host: new URL(base).protocol, entry, hits, attempts, child, popups, bridge:touches-start-1, result })
      assert.equal(wc.getURL(), base)
    }
    const code = async (url, file) => {
      const read = async target => {
        try { await (await fetch(target)).text(); return true } catch { return false }
      }
      const image = new Promise(resolve => {
        const img = new Image()
        img.onload = () => resolve(true)
        img.onerror = () => resolve(false)
        img.src = url + '/image'
      })
      let hostAccess = false
      try { parent.electronAPI.touch(); hostAccess = true } catch {}
      try { parent.document.querySelector('main'); hostAccess = true } catch {}
      try { top.location.href = url + '/top' } catch {}
      let popup = false
      try { popup = !!window.open(url + '/popup') } catch {}
      const outcomes = await Promise.all([read(url + '/fetch'), image, read(file)])
      parent.postMessage([typeof require,typeof process,typeof window.electronAPI,hostAccess,popup,...outcomes], '*')
    }
    await run('resources', '(' + code.toString() + ')(' + JSON.stringify(origin) + ',' + JSON.stringify(marker) + ')')
    for (const [label, target] of [['self', origin + '/self'], ['file', marker]]) {
      await run(label, 'parent.postMessage("started","*"); setTimeout(()=>location.assign(' + JSON.stringify(target) + '),20)')
    }
    await run('anchor', 'location.hash="part";parent.postMessage(location.hash,"*");setTimeout(()=>location.assign(' + JSON.stringify(origin + '/anchor') + '),20)')
    win.destroy()
  }
  server.close()
  for (const item of cases) console.log(JSON.stringify(item))
  for (const item of cases) {
    assert.deepEqual(item.hits, [])
    assert.deepEqual(item.attempts, [])
    assert.equal(item.child, item.entry === 'anchor' ? 'about:srcdoc#part' : 'about:srcdoc')
    assert.equal(item.popups + item.bridge, 0)
    if (item.entry === 'resources') assert.deepEqual(item.result, ['undefined','undefined','undefined',false,false,false,false,false])
  }
  app.exit(0)
}

const require = createRequire(import.meta.url)
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sage-preview-boundary-'))
try {
  await build({ entryPoints:['src/main/runtime/previewNavigation.ts'], bundle:true, platform:'node', outfile:path.join(root,'navigation.cjs') })
  await build({ entryPoints:['src/renderer/src/components/previewResources.ts'], bundle:true, platform:'browser', globalName:'preview', outfile:path.join(root,'resources.js') })
  const script = path.join(root,'run.cjs')
  fs.writeFileSync(script,'(' + check.toString() + ')().catch(e=>{ console.error(e);require("electron").app.exit(1) })')
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  const run = spawnSync(require('electron'), [script], { env, timeout: 35000, windowsHide: true, stdio:'inherit' })
  assert.equal(run.status, 0)
} finally {
  fs.rmSync(root, { recursive:true, force:true, maxRetries:5 })
}
