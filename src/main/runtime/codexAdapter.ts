import { spawn } from 'node:child_process'
import { isAbsolute } from 'node:path'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// One ephemeral turn. Only explicitly supplied text crosses this boundary.
// A dedicated, operator-managed CODEX_HOME supplies the server's own configuration.
export function codexReview(prompt:string, signal:AbortSignal, emit:(text:string)=>void,
  launch=spawn, exe=process.env.SAGE_CODEX_BIN, home=process.env.SAGE_CODEX_HOME) {
  signal.throwIfAborted()
  if (!exe || !home || !isAbsolute(exe) || !isAbsolute(home) || !prompt.trim() || prompt.length>24000)
    throw Error('请配置独立的 SAGE_CODEX_BIN 和 SAGE_CODEX_HOME，并在 /codex 后输入审查内容。')
  const cwd=mkdtempSync(join(tmpdir(),'sage-review-'))
  const child=launch(exe,['app-server','--listen','stdio://'],{cwd,windowsHide:true,
    env:{CODEX_HOME:home,PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,TEMP:cwd,TMP:cwd,HOME:cwd,USERPROFILE:cwd}})
  child.stderr.resume()
  child.once('close',()=>{try{rmSync(cwd,{recursive:true,force:true,maxRetries:3})}catch{/* locked temporary workspace */}})
  return new Promise<void>((resolve,reject)=>{
    let buffer='', thread='', turn='', stage=1, size=0, done=false
    const send=(msg:unknown)=>child.stdin.write(JSON.stringify(msg)+'\n')
    function finish(error?:Error) {
      if(done)return
      done=true
      clearTimeout(timer)
      signal.removeEventListener('abort',abort)
      child.stdin.end()
      child.kill()
      if(error)reject(error)
      else resolve()
    }
    function abort(){
      if(thread && turn)send({id:4,method:'turn/interrupt',params:{threadId:thread,turnId:turn}})
      finish(Error('Codex 审查已停止。'))
    }
    const fail=()=>finish(Error('Codex App Server 未完成审查，请检查独立配置和协议版本。'))
    const timer=setTimeout(abort,180000)
    signal.addEventListener('abort',abort,{once:true})
    child.once('error',fail).once('close',fail)
    child.stdin.once('error',fail)
    child.stdout.setEncoding('utf8')
    child.stdout.on('data',(chunk:string)=>{
      if(done)return
      buffer+=chunk
      if(buffer.length>2_000_000)return fail()
      while(!done && buffer.includes('\n')){
        const i=buffer.indexOf('\n'), line=buffer.slice(0,i)
        buffer=buffer.slice(i+1)
        try{
          const {id,method,params:p,result,error}=JSON.parse(line)
          if(method && id!=null){
            if(['item/commandExecution/requestApproval','item/fileChange/requestApproval'].includes(method))
              send({id,result:{decision:'decline'}})
            else send({id,error:{code:-32601,message:'Not supported'}})
          } else if(id!=null){
            if(id!==stage++ || error || !result)return fail()
            if(id===1 && result.userAgent){
              send({method:'initialized'})
              send({id:2,method:'thread/start',params:{cwd,ephemeral:true,approvalPolicy:'untrusted',sandbox:'read-only',
                config:{web_search:'disabled',mcp_servers:{}},developerInstructions:'Review only the supplied text. Do not use tools.'}})
            } else if(id===2 && result.thread?.id){
              thread=result.thread.id
              send({id:3,method:'turn/start',params:{threadId:thread,input:[{type:'text',text:prompt,text_elements:[]}]}})
            } else if(id===3 && result.turn?.id)turn=result.turn.id
            else return fail()
          } else if(thread && turn && p?.threadId===thread){
            if(method==='item/agentMessage/delta' && p.turnId===turn && typeof p.delta==='string'){
              size+=p.delta.length
              if(size>128000)return fail()
              emit(p.delta)
            }
            if(method==='turn/completed' && p.turn?.id===turn){
              if(p.turn.status==='completed' && size)finish()
              else fail()
            }
          }
        }catch{return fail()}
      }
    })
    send({id:1,method:'initialize',params:{clientInfo:{name:'sage_review',title:'Sage',version:'1.0.0'},capabilities:{experimentalApi:false}}})
  })
}
