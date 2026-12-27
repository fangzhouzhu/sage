import {channel} from 'node:diagnostics_channel'
import {randomUUID} from 'node:crypto'
import type {CompatibleResponseMetadata} from '../openaiCompatible'

const events=channel('sage.kernel.model')
type Report={metadata?:CompatibleResponseMetadata;finishReason?:string;toolCalls?:unknown[]}
export async function observeModel<T>(provider:string,model:string,signal:AbortSignal|undefined,
  run:(delta:(text:string)=>void,report:(value:Report)=>void)=>Promise<T>){
  const id=randomUUID(), start=Date.now()
  const publish=(status:string,info:object={})=>events.publish({id,provider,model,status,timestamp:Date.now(),...info})
  const delta=(text:string)=>{signal?.throwIfAborted();publish('delta',{characters:text.length})}
  let report:Report={}
  publish('started')
  try{
    signal?.throwIfAborted()
    const result=await run(delta,value=>{report=value})
    signal?.throwIfAborted()
    if(typeof result==='object' && result)report=result as Report
    const m=report.metadata
    publish('completed',{durationMs:Date.now()-start,actualModel:m?.actualModel,finishReason:report.finishReason,
      calls:report.toolCalls?.length,inputTokens:m?.inputTokens,outputTokens:m?.outputTokens,totalTokens:m?.totalTokens})
    return result
  }catch(error){
    publish(signal?.aborted?'cancelled':'failed',{durationMs:Date.now()-start})
    throw error
  }
}
