import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createTsLoader } from './lib/load-typescript.mjs'
const {taskSpec,verifySpec}=createTsLoader()('src/main/runtime/taskSpec.ts')
test('required JSON is parsed and shape checked independently of model claims',()=>{
  const task={prompt:'仅输出 JSON 数组',result:'已完成',outputFiles:[]}
  for(const result of ['已完成','{}','[']) assert.equal(verifySpec({...task,result})[0].ok,false)
  assert.equal(verifySpec({...task,result:'[1]'})[0].ok,true)
})
test('partial delivery is distinct from success, pending effects cannot retry',()=>{
  const task={prompt:'检索法律法规',result:'完成',status:'completed',verification:{passed:false},outputFiles:[]}
  const spec=taskSpec(task)
  assert.equal(spec.status,'partial')
  assert.equal(spec.steps.at(-1).dependsOn[0],'delivering')
  assert.equal(verifySpec(task)[0].ok,false)
  const blocked={...task,status:'blocked',workflow:{recoverable:true},_workflow:{pending:{mutating:true}}}
  assert.equal(taskSpec(blocked).retryable,false)
})


test('a claim about moving a file must have a matching completed tool receipt',()=>{
  const task={prompt:'移动文件：a 到 b',result:'文件移动成功：a -> b',outputFiles:[]}
  assert.equal(verifySpec(task)[0].ok,false)
  task._workflow={steps:[{name:'move_file',status:'completed',callId:'m'}],receipts:{m:task.result}}
  assert.equal(verifySpec(task)[0].ok,true)
  task._workflow.steps[0].status='denied'
  assert.equal(verifySpec(task)[0].ok,false)
})
