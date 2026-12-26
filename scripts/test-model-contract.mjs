import test from 'node:test'
import assert from 'node:assert/strict'
import { createTsLoader } from './lib/load-typescript.mjs'
const load = createTsLoader({}, { TextDecoder })
const { standardTurn } = load('src/main/runtime/standardModel.ts')
const { nativeOllama } = load('src/main/runtime/nativeOllama.ts')
const signal = new AbortController().signal
const tools = [{type:'function', function:{name:'calculator',description:'calculate',parameters:{type:'object',properties:{}}}}]
const call = {type:'function',id:'one',function:{name:'calculator',arguments:'{}'}}
const input = [{role:'user',content:[{type:'text',text:'test'},{type:'image_url',image_url:{url:'data:image/png;base64,YQ=='}}]}]

test('AI SDK adapter transports image, tool definition, ID, receipt and usage without executing tools', async () => {
  const requests = []
  let finish_reason = 'tool_calls'
  const transport = async (url,init) => {
    requests.push({url, body:JSON.parse(init.body), redirect:init.redirect})
    return Response.json({model:'actual',id:'answer',created:123,usage:{prompt_tokens:2,completion_tokens:3,total_tokens:5},
      choices:[{index:0,finish_reason,message:{role:'assistant',content:'answer',tool_calls:[call]}}]})
  }
  const run = messages => standardTurn('http://localhost:11434/v1','local',messages,tools,signal,transport)
  const result = await run(input)
  assert.equal(result.metadata.actualModel,'actual')
  assert.equal(result.metadata.totalTokens,5)
  assert.equal(result.toolCalls[0].id,'one')
  assert.equal(requests[0].redirect,'error')
  assert.equal(requests[0].url,'http://localhost:11434/v1/chat/completions')
  assert.equal(requests[0].body.messages[0].content[1].image_url.url,input[0].content[1].image_url.url)
  assert.equal(requests[0].body.tools[0].function.name,'calculator')
  await run([...input,{role:'assistant',tool_calls:result.toolCalls},{role:'tool',tool_call_id:'one',content:'323'}])
  assert.equal(requests[1].body.messages.at(-1).tool_call_id,'one')
  finish_reason='length'
  await assert.rejects(run(input),/不完整/)
  await assert.rejects(standardTurn('http://localhost','local',input,tools,AbortSignal.abort(),transport))
  assert.equal(requests.length,3)
})

test('native project stream preserves options, rejects disconnected calls and exposes only visible deltas',async()=>{
  const emitted=[]
  const first=JSON.stringify({message:{content:'hi',thinking:'hidden',tool_calls:[{...call,function:{name:'calculator',arguments:{}}}]}})
  const run=tail=>nativeOllama('http://localhost','m',input,tools,4096,512,signal,(_,text)=>emitted.push(text),async (_,init)=>{
    assert.equal(JSON.parse(init.body).options.num_ctx,4096)
    return new Response(first+'\n'+tail)
  })
  const result=await run(JSON.stringify({model:'actual',done:true,done_reason:'stop',prompt_eval_count:1,eval_count:2}))
  assert.equal(result.toolCalls[0].id,'one')
  assert.equal(result.metadata.totalTokens,3)
  assert.deepEqual(emitted,['hi'])
  await assert.rejects(run(''),/未完成/)
})

test('legacy overlap and paragraph boundaries retain source lines',async()=>{
  const {TextChunks}=load('src/main/runtime/textChunks.ts')
  const chunks=await new TextChunks({chunkSize:6,chunkOverlap:2}).createDocuments(['abcdefgh\n\nxyz'],[{source:'test'}])
  assert.deepEqual(Array.from(chunks,c=>[c.pageContent,c.metadata.loc.lines.from]),[['abcdef',1],['efgh',1],['xyz',3]])
})

test('outbound task budget preserves objective, decisions, source and paired calls without changing the stored transcript',()=>{
  const {turnContext} = load('src/main/runtime/modelContext.ts')
  const goal={role:'user',content:'必须只读，核对来源'}
  const messages=[{role:'system',content:'rules'},goal,{role:'assistant',tool_calls:[call]},
    {role:'tool',tool_call_id:'one',content:'x'.repeat(90000)+'\n来源 https://example.org/a\n决定 保留核验记录'}]
  const view=turnContext(messages,'local',true,tools,8192,goal)
  assert.equal(messages.at(-1).content.length>90000,true)
  assert.ok(view.includes(goal))
  assert.equal(view.at(-2).tool_calls[0].id,view.at(-1).tool_call_id)
  assert.ok(view.at(-1).content.length<500)
  assert.match(view.at(-1).content,/来源 https:.*example.org/)
  assert.match(view.at(-1).content,/保留核验记录/)
})