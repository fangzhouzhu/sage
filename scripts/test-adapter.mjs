import {test} from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {PassThrough} from 'node:stream'
import {channel} from 'node:diagnostics_channel'
import {createTsLoader} from './lib/load-typescript.mjs'
const load=createTsLoader()
const {codexReview}=load('src/main/runtime/codexAdapter.ts')

for(const cancel of [false,true]) test('explicit review handshake, independent approvals, cancel='+cancel,async()=>{
  const c=new AbortController(), sent=[]
  const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),
    kill(){child.emit('close')}})
  const receive=m=>child.stdout.write(JSON.stringify(m)+'\n')
  child.stdin.on('data',chunk=>sent.push(JSON.parse(chunk)))
  let output=''
  const run=codexReview('fixture',c.signal,text=>output+=text,(_exe,args,opts)=>{
    assert.equal(opts.env.OPENAI_API_KEY,undefined)
    return child
  },process.execPath,process.cwd())
  receive({id:1,result:{userAgent:'fixture'}})
  receive({id:2,result:{thread:{id:'A'}}})
  receive({id:3,result:{turn:{id:'B'}}})
  assert.equal(sent[2].params.sandbox,'read-only')
  assert.equal(sent[3].params.input[0].text,'fixture')
  receive({id:9,method:'item/commandExecution/requestApproval'})
  assert.equal(sent.at(-1).result.decision,'decline')
  receive({method:'item/agentMessage/delta',params:{threadId:'other',turnId:'B',delta:'wrong'}})
  receive({method:'item/agentMessage/delta',params:{threadId:'A',turnId:'B',delta:'ok'}})
  assert.equal(output,'ok')
  if(cancel){
    c.abort()
    await assert.rejects(run,/停止/)
    assert.equal(sent.at(-1).method,'turn/interrupt')
  }else{
    receive({method:'turn/completed',params:{threadId:'A',turn:{id:'B',status:'completed'}}})
    await run
  }
})

test('model events retain measured usage but never response bodies or thrown messages',async()=>{
  const {observeModel}=load('src/main/runtime/modelEvents.ts')
  const bus=channel('sage.kernel.model'), rows=[], push=row=>rows.push(row)
  bus.subscribe(push)
  try{
    await observeModel('fixture','requested',undefined,async delta=>{
      delta('private')
      return {content:'private',metadata:{actualModel:'actual',totalTokens:31}}
    })
    await assert.rejects(observeModel('fixture','requested',undefined,async()=>{throw Error('private')}))
    assert.equal(rows[2].actualModel,'actual')
    assert.equal(rows[2].totalTokens,31)
    assert.equal(rows.at(-1).status,'failed')
    assert.ok(!JSON.stringify(rows).includes('private'))
  }finally{bus.unsubscribe(push)}
})
