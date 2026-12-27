import {spawnSync} from 'node:child_process'
import {createRequire} from 'node:module'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import assert from 'node:assert/strict'

const require=createRequire(import.meta.url)
const root=fs.mkdtempSync(path.join(os.tmpdir(),'sage-entry-'))
const runner=path.join(root,'entry.cjs')
const entry=path.resolve(require('../package.json').main)
try{
  fs.writeFileSync(runner,`
const {app,BrowserWindow,session,dialog}=require('electron')
const assert=require('node:assert/strict')
const path=require('node:path')
const fs=require('node:fs')
for(const key of ['home','appData','userData','sessionData','temp','documents','desktop','downloads'])app.setPath(key,__dirname)
app.disableHardwareAcceleration()
app.setAppPath(${JSON.stringify(process.cwd())})
app.requestSingleInstanceLock=()=>true
dialog.showErrorBox=(title)=>{console.error(title);app.exit(2)}
BrowserWindow.prototype.show=function(){}
require('node:http').Server.prototype.listen=function(){return this}
global.fetch=async()=>Response.json({models:[]})
require('node:net').Socket.prototype.connect=function(){throw Error('offline')}
app.whenReady().then(()=>session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(_,done)=>done({cancel:true})))
app.once('browser-window-created',(_,win)=>{
  win.webContents.once('did-finish-load',async()=>{
    try{
      assert.equal(app.getPath('userData'),__dirname)
      assert.ok(fs.existsSync(path.join(__dirname,'worker.lock.sqlite')))
      const result=await win.webContents.executeJavaScript('(async()=>[typeof require,(await window.electronAPI.automation.list()).length,!!document.querySelector("#root")])()')
      assert.deepEqual(result,['undefined',0,true])
      win.close()
      await new Promise(r=>setTimeout(r,200))
      assert.equal(win.isDestroyed(),false)
      assert.equal(win.isVisible(),false)
      const Database=require(${JSON.stringify(require.resolve('better-sqlite3'))})
      const db=new Database(path.join(__dirname,'worker.lock.sqlite'),{timeout:0})
      try{assert.throws(()=>db.exec('BEGIN EXCLUSIVE'),/locked/)}finally{db.close()}
      console.log('Isolated entry, sandbox, schedule IPC and hidden-window worker lease passed')
      app.quit()
    }catch(e){console.error(e.message);app.exit(3)}
  })
})
require(${JSON.stringify(entry)})
`)
  const env={HOME:root,USERPROFILE:root,APPDATA:root,LOCALAPPDATA:root,TEMP:root,TMP:root,
    SystemRoot:process.env.SystemRoot,PATH:process.env.PATH,DISPLAY:process.env.DISPLAY,XAUTHORITY:process.env.XAUTHORITY}
  const result=spawnSync(require('electron'),['--user-data-dir='+root,runner],{cwd:root,env,windowsHide:true,stdio:'inherit',timeout:45000})
  if(result.error)throw result.error
  assert.equal(result.status,0)
}finally{fs.rmSync(root,{recursive:true,force:true,maxRetries:6})}
