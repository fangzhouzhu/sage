import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createTsLoader } from './lib/load-typescript.mjs'

function store(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'sage-task-db-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  return {file:path.join(root,'tasks.json'),...createTsLoader()('src/main/database/tasks.ts')}
}

test('imports backup once, survives interrupted intent, rolls back bad batch and never resurrects deleted tasks', t=>{
  const {file,loadTaskStore,commitTasks}=store(t)
  const task={id:'task',scheduleId:'daily',steps:[],status:'running'}
  fs.writeFileSync(file,'{')
  fs.writeFileSync(file+'.bak',JSON.stringify([task]))
  assert.equal(loadTaskStore(file)[0].scheduleId,'daily')
  assert.equal(fs.readFileSync(file,'utf8'),'{')
  task._workflow={runId:'run',phase:'working',version:2,pending:{id:'c',name:'write_file',mutating:true},receipts:{}}
  commitTasks(file,[task])
  assert.equal(loadTaskStore(file)[0]._workflow.pending.mutating,true)
  delete task._workflow.pending
  task._workflow.receipts.c='ok'
  assert.throws(()=>commitTasks(file,[task,task]))
  assert.equal(loadTaskStore(file)[0]._workflow.pending.id,'c')
  commitTasks(file,[task])
  assert.equal(loadTaskStore(file)[0]._workflow.receipts.c,'ok')
  commitTasks(file,[])
  assert.equal(loadTaskStore(file).length,0)
})

test('unreadable legacy task source cannot silently become an empty database',t=>{
  const {file,loadTaskStore}=store(t)
  fs.writeFileSync(file,'{')
  assert.throws(()=>loadTaskStore(file))
  fs.writeFileSync(file,'[{"id":"repaired"}]')
  assert.equal(loadTaskStore(file)[0].id,'repaired')
})
