import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fork } from 'node:child_process'
import { createTsLoader } from './lib/load-typescript.mjs'

function fixture(t, workerPath = path.resolve('out/main/taskWorker.js')){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'sage-process-'))
  const file=path.join(root,'tasks.json')
  const load=createTsLoader()
  const store=load('src/main/database/tasks.ts')
  store.loadTaskStore(file)
  const {startTaskProcess}=load('src/main/runtime/taskProcess.ts')
  const worker=startTaskProcess(workerPath)
  t.after(()=>{ worker.close();fs.rmSync(root,{recursive:true,force:true,maxRetries:5}) })
  const state=load('src/main/runtime/taskWorkflow.ts').newWorkflow()
  const controller=new AbortController()
  let writes=0,round=0
  const host={
    signal:controller.signal,system:()=> 'rules',planPrompt:'fixture',acceptPlan:p=>p,
    needsEvidence:()=>false,limits:()=>({rounds:3,calls:3,searches:0,qualityRetries:0}),
    ready:async()=>{},event(){},recordTool(){},validateTool:()=>null,check:()=>[],deliver:async()=>{},
    save:async s=>worker.save(file,[{id:'t',_workflow:s}]),
    model:async (_m,_t,_n,_s,beat)=>{
      beat()
      if (++round===2) return {content:'',toolCalls:[{id:'c',type:'function',function:{name:'write_file',arguments:'{"n":1}'}}]}
      return {content:round===1?'plan':'verified',toolCalls:[]}
    },
    execute:async()=>{writes++;return 'ok'},
  }
  return {worker,state,host,controller,writes:()=>writes,reload:()=>store.loadTaskStore(file)[0]._workflow}
}

test('windowless worker owns workflow, checkpoint and alarm, rejects a duplicate run',async t=>{
  const f=fixture(t)
  const running=f.worker.run(f.state,f.host)
  await assert.rejects(f.worker.run(f.state,f.host),/正在执行/)
  assert.equal(await running,'verified')
  assert.equal(f.writes(),1)
  assert.equal(f.reload().receipts.c,'ok')
  assert.ok(f.reload().events.some(e=>e.kind==='tool'))
  await new Promise(resolve=>f.worker.arm(Date.now()+10,resolve))
})

test('death after durable intent blocks recovery without executing twice',async t=>{
  const f=fixture(t)
  f.host.execute=async()=>{f.worker.child.kill();return new Promise(()=>{})}
  await assert.rejects(f.worker.run(f.state,f.host),e=>e.code==='WORKER_LOST')
  const resumed=f.reload()
  assert.equal(resumed.pending.mutating,true)
  await assert.rejects(f.worker.run(resumed,f.host),e=>e.code==='UNCERTAIN_SIDE_EFFECT')
  assert.equal(f.writes(),0)
})

test('abort during planning prevents any tool dispatch',async t=>{
  const f=fixture(t)
  f.host.model=async()=>{f.controller.abort();return {content:'plan',toolCalls:[]}}
  await assert.rejects(f.worker.run(f.state,f.host))
  assert.equal(f.writes(),0)
})


test('old worker excludes a new release before migration, history and claimed slot survive handoff',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'sage-upgrade-'))
  const file=path.join(root,'tasks.json')
  const open=dir=>{
    const mocks=dir?{'node:child_process':{fork:(file,args,options)=>fork(file,args,{
      ...options,cwd:root,windowsHide:true,execPath:path.resolve(dir,'Sage.exe')
    })}}:{}
    const file=dir?path.resolve(dir,'resources/app.asar/out/main/taskWorker.js'):path.resolve('out/main/taskWorker.js')
    return createTsLoader(mocks)('src/main/runtime/taskProcess.ts').startTaskProcess(file,root)
  }
  const a=open(process.env.SAGE_TEST_PACKAGE_A), b=open(process.env.SAGE_TEST_PACKAGE_B)
  t.after(async()=>{await Promise.all([a,b].map(w=>new Promise(resolve=>{if(!w.child)return resolve();w.child.once('exit',resolve);w.close()})));fs.rmSync(root,{recursive:true,force:true,maxRetries:8})})
  const store=createTsLoader()('src/main/database/tasks.ts')
  console.log('worker SQLite',await a.probe())
  store.loadTaskStore(file)
  const state=createTsLoader()('src/main/runtime/taskWorkflow.ts').newWorkflow()
  state.eventSequence=1
  state.events=[{kind:'tool',status:'completed'}]
  const due=+new Date(2026,11,14,9)
  await a.save(file,[{id:'history',_workflow:state}])
  const start=async w=>{await w.probe();return store.loadTaskStore(file)}
  let runs=0
  const scheduler=()=>createTsLoader({
    electron:{app:{getPath:()=>root}},'../storage':{isRestorePending:()=>false},
    '../taskRunner':{hasScheduleInProgress:()=>false,createAndRunTask:()=>String(++runs)}
  })('src/main/runtime/automation.ts')
  const plan={name:'fixture',prompt:'fixture',time:'09:00',frequency:'daily',weekday:1}
  const slot=due
  const old=scheduler()
  old.updateSchedule({action:'save',plan},slot-1000)
  await assert.rejects(start(b),/已有后台进程/)
  old.dispatchDue(slot)
  await a.save(file,[{id:'history',_workflow:state},{id:'slot',scheduleId:'s',scheduledAt:due}])
  const exit=new Promise(resolve=>a.child.once('exit',resolve))
  a.close()
  await exit
  const rows=await start(b)
  console.log('successor SQLite',await b.probe())
  scheduler().dispatchDue(slot+1000)
  assert.equal(runs,1)
  const {default:Database}=await import('better-sqlite3')
  const db=new Database(path.join(root,'tasks.sqlite'),{readonly:true})
  try{assert.equal(db.prepare('SELECT count(*) FROM task_events WHERE run=?').pluck().get(state.runId),1)}
  finally{db.close()}
  assert.deepEqual(structuredClone(rows[0]._workflow.events),state.events)
  assert.equal(rows.filter(t=>t.scheduledAt===due).length,1)
})

test('worker dispatches the planned source read through the normal checkpoint before synthesis', async t => {
  // Exercise the current worker source even when out/ still contains an earlier build.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sage-source-worker-'))
  const entry = path.join(dir, 'worker.mjs')
  const loader = new URL('./lib/load-typescript.mjs', import.meta.url)
  fs.writeFileSync(entry, `import {createTsLoader} from ${JSON.stringify(loader.href)}
    createTsLoader()('src/main/taskWorker.ts')`)
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}))
  const f = fixture(t, entry)
  f.host.initialCalls = () => [{id:'initial',type:'function',function:{name:'fetch_url',arguments:'{"url":"https://github.com/trending?since=daily"}'}}]
  f.host.model = async messages => {
    const last = messages.at(-1)
    if (last.role === 'user') return {content:'plan',toolCalls:[]}
    assert.equal(last.role, 'tool')
    assert.equal(last.tool_call_id, 'initial')
    assert.equal(last.content, 'ok')
    return {content:'verified',toolCalls:[]}
  }
  assert.equal(await f.worker.run(f.state,f.host),'verified')
  assert.equal(f.writes(),1)
  assert.equal(f.reload().receipts.initial,'ok')
})
