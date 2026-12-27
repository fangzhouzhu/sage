import {fork} from 'node:child_process'
import {createRequire} from 'node:module'
import {mkdtempSync,rmSync} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {once} from 'node:events'
const dir=process.argv[2]
const exe=dir?path.resolve(dir,'Sage.exe'):createRequire(import.meta.url)('electron')
const file=dir?path.resolve(dir,'resources/app.asar/out/main/taskWorker.js'):path.resolve('out/main/taskWorker.js')
const root=mkdtempSync(path.join(os.tmpdir(),'sage-native-'))
const worker=fork(file,[root],{cwd:root,execPath:exe,execArgv:[],windowsHide:true,
  env:{SystemRoot:process.env.SystemRoot,TEMP:root,TMP:root,ELECTRON_RUN_AS_NODE:'1'}})
const exit=once(worker,'exit')
const timer=setTimeout(()=>worker.kill(),15000)
try{
  worker.send({op:'probe',id:'probe'})
  const [reply]=await Promise.race([once(worker,'message'),exit])
  if(!reply?.data)throw Error(reply?.error || 'worker failed')
  console.log(dir?'packaged':'development','worker SQLite',reply.data)
} finally {
  if(worker.connected)worker.disconnect()
  await exit
  clearTimeout(timer)
  rmSync(root,{recursive:true,force:true,maxRetries:4})
}
