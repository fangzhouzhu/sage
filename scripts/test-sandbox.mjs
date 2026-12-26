import { createRequire } from 'node:module'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'

const require = createRequire(import.meta.url)
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'sage-preload-'))
const preload = path.resolve('out/preload/index.js')
const runner = path.join(profile, 'probe.cjs')
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
try {
  assert.ok(fs.existsSync(preload), 'Run npm run build first')
  fs.writeFileSync(runner, `
    const { app, BrowserWindow, ipcMain, session } = require('electron')
    const assert = require('node:assert/strict')
    app.setPath('userData', __dirname)
    app.setPath('sessionData', __dirname)
    app.disableHardwareAcceleration()
    app.whenReady().then(async () => {
      session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']}, (request,done)=>done({cancel:true}))
      ipcMain.handle('automation:list', () => [{ id:'fixture' }])
      const win = new BrowserWindow({ show:false, webPreferences:{ preload:${JSON.stringify(preload)}, sandbox:true,
        contextIsolation:true, nodeIntegration:false, webviewTag:true } })
      await win.loadURL('data:text/html,<main>Sage</main>')
      const result = await win.webContents.executeJavaScript(
        '(async()=>[typeof require,typeof process,(await window.electronAPI.automation.list())[0].id])()')
      assert.deepEqual(result,['undefined','undefined','fixture'])
      console.log('Sandboxed production preload and mock IPC passed', process.versions.electron)
      app.exit(0)
    }).catch(error=>{ console.error(error);app.exit(1) })
  `)
  const child = spawnSync(require('electron'), ['--user-data-dir=' + profile,runner], {env,windowsHide:true,stdio:'inherit',timeout:30000})
  if (child.error) throw child.error
  assert.equal(child.status,0)
} finally {
  fs.rmSync(profile,{recursive:true,force:true,maxRetries:5})
}
