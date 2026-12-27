import { app } from 'electron'
import { z } from 'zod'
import { execFile } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join, isAbsolute } from 'node:path'
import { tmpdir } from 'node:os'
import type {Confirm} from './gitService'
import { getToolPermissions, isProjectOperationAllowed } from './toolPermissions'
import { assertWorkspaceAccess, projectExecution } from './workspaces'
import { currentProjectRoot } from './projectContext'

const safe=z.string().min(1).max(200).refine(v=>! /[\x00-\x1f]|password|token|secret|api.?key|otp|captcha|login|sign in|credit|payment|密码|验证码|支付|转账|登录|密钥|凭据|发送|提交|购买|sk-|[0-9]{12}/i.test(v))
const step=z.discriminatedUnion('action',[
  z.object({action:z.literal('observe')}).strict(),
  z.object({action:z.literal('fill'),target:safe,value:safe}).strict(),
  z.object({action:z.literal('click'),target:safe,value:safe}).strict(),
  z.object({action:z.literal('expect'),target:safe,value:safe}).strict()
])
const steps=z.array(step).min(1).max(15).refine(list=>list.at(-1)?.action==='expect')
const schema=z.discriminatedUnion('kind',[
  z.object({kind:z.literal('web'),url:z.string().max(512),steps}).strict(),
  z.object({kind:z.literal('window'),pid:z.number().int().positive(),steps}).strict()
])
type Step=z.infer<typeof step>

function launch(file:string,args:string[],input:string,signal:AbortSignal){
  return new Promise<string>((resolve,reject)=>{
    const child=execFile(file,args,{signal,timeout:10000,windowsHide:true,
      env:{SystemRoot:process.env.SystemRoot,TEMP:tmpdir(),TMP:tmpdir()}},(error,out)=>{
      if(error)reject(Error('窗口不可操作、已更换或验证失败。请核对结果，勿自动重试。'))
      else resolve(out.trim())
    })
    child.stdin?.on('error',()=>{}).end(Buffer.from(input).toString('base64')+'\n')
  })
}
async function windows(exe:string,pid:number,signal:AbortSignal){
  if(process.platform!=='win32'||!isAbsolute(exe)||exe.startsWith('\\')||!exe.endsWith('.exe'))throw Error('仅支持已指定的 Windows 本机应用。')
  const dir=mkdtempSync(join(tmpdir(),'sage-window-'))
  const helper=join(dir,'WindowStep.exe')
  const close=()=>rmSync(dir,{recursive:true,force:true,maxRetries:3})
  const resources=app.isPackaged?process.resourcesPath:join(app.getAppPath(),'build')
  try{
    await launch(join(process.env.SystemRoot!,'Microsoft.NET/Framework64/v4.0.30319/csc.exe'),
      ['/nologo','/target:exe','/out:'+helper,join(resources,'sandbox/WindowStep.cs')],'',signal)
  }catch(e){close();throw e}
  let key='first'
  return {close,async run(s:Step,path:string){
    if(s.action!=='observe'&&!/^[1-9]\d{0,4}$/.test(s.target))throw Error('请输入原生控件编号。')
    key=await launch(helper,[String(pid),exe,key,s.action,s.action==='observe'?'0':s.target,path],
      s.action==='observe'?'':s.value,signal)
    return '已核对窗口与进程'
  }}
}

async function web(url:URL,signal:AbortSignal){
  const {chromium}=await import('playwright-core')
  const env=Object.fromEntries(['PATH','TEMP','TMP','SystemRoot','ProgramFiles','ProgramFiles(x86)','LOCALAPPDATA','APPDATA','HOME','DISPLAY','XAUTHORITY'].flatMap(k=>process.env[k]?[[k,process.env[k]!]]:[]))
  const browser=await chromium.launch({env,channel:process.platform==='win32'?'msedge':'chrome',chromiumSandbox:true,headless:true,timeout:15000})
  const close=()=>browser.close().catch(()=>{})
  const abort=()=>{void close()}
  signal.addEventListener('abort',abort,{once:true})
  try{
    signal.throwIfAborted()
    const local=url.hostname==='127.0.0.1'
    const context=await browser.newContext({acceptDownloads:false,serviceWorkers:'block',javaScriptEnabled:local,permissions:[]})
    await context.routeWebSocket('**/*',socket=>socket.close())
    let violation=false
    const page=await context.newPage()
    context.on('page',p=>{if(p!==page){violation=true;void p.close().catch(()=>{})}})
    await context.route('**/*',async route=>{
      const r=route.request()
      if(signal.aborted||r.url()!==url.href||r.method()!=='GET'||r.resourceType()!=='document'||r.redirectedFrom()||r.frame()!==page.mainFrame()){
        if(r.isNavigationRequest()||r.method()!=='GET')violation=true
        return route.abort()
      }
      try{
        const res=await route.fetch({maxRedirects:0,timeout:5000})
        if(!res.ok()||!res.headers()['content-type']?.includes('text/html'))return route.abort()
        await route.fulfill({body:await res.body(),contentType:'text/html; charset=utf-8',headers:{
          'Content-Security-Policy':"default-src 'none'; form-action 'none'; base-uri 'none'; style-src 'unsafe-inline'; script-src "+(local?"'unsafe-inline'":"'none'")
        }})
      }catch{await route.abort().catch(()=>{})}
    })
    page.setDefaultTimeout(3000)
    await page.goto(url.href,{waitUntil:'domcontentloaded',timeout:10000})
    const check=async()=>{
      signal.throwIfAborted()
      if(violation||page.url()!==url.href||await page.locator('input[type=password],input[type=file],iframe,[autocomplete*=password],[autocomplete=one-time-code]').count())
        throw Error('页面越界或含敏感输入，已停止。')
    }
    return {close:async()=>{signal.removeEventListener('abort',abort);await close()},async run(s:Step,path:string){
      await check()
      if(s.action!=='observe'){
        if(!/^#[a-zA-Z][\w-]{0,60}$/.test(s.target))throw Error('仅允许明确的元素 ID。')
        const item=page.locator(s.target)
        if(s.action==='fill'){
          const field=page.locator(s.target+':is(input[type=text],input:not([type]),textarea):not([autocomplete]):not([readonly])')
          await field.fill(s.value)
          if(await field.inputValue()!==s.value)throw Error('输入未生效。')
        }else if(s.action==='click'){
          const button=page.locator('button[type=button]'+s.target)
          if((await button.innerText()).trim()!==s.value)throw Error('按钮文字不符。')
          await button.click()
        }else if(!(await item.isVisible())||(await item.innerText()).trim()!==s.value)throw Error('页面结果不符。')
      }
      await check()
      await page.screenshot({path,mask:[page.locator('input,textarea')]})
      return '可见结构 · '+await page.locator('button').count()+' 个按钮，'+await page.locator('input,textarea').count()+' 个输入框'
    }}
  }catch{await close();throw Error('独立浏览器无法打开授权页面。')}
}

export async function operate(raw:string,directory:string,approve:Confirm,signal:AbortSignal,record:(n:number,ok:boolean)=>void){
  const parsed=schema.safeParse(JSON.parse(raw))
  if(!parsed.success)throw Error('操作方案无效或包含敏感内容。最后一步须为 expect。')
  const spec=parsed.data
  const root=currentProjectRoot()
  const guard=()=>{
    signal.throwIfAborted()
    if(!root||projectExecution(root)!=='host'||!isProjectOperationAllowed('host')||!getToolPermissions().allowWrite||
      (spec.kind==='web'&&!getToolPermissions().allowNetwork))throw Error('缺少项目宿主、写入或网络权限。')
    assertWorkspaceAccess(root)
  }
  guard()
  const url=spec.kind==='web'?new URL(spec.url):null
  const exe=process.env.SAGE_WINDOW_APP??''
  if(url&&(url.origin!==process.env.SAGE_WEB_ORIGIN||url.username||url.password||url.search||url.hash||
    !(url.protocol==='https:'||url.protocol==='http:'&&url.hostname==='127.0.0.1'&&url.port)))throw Error('未授权此来源。')
  if(spec.kind==='window'){
    const ids=(process.env.SAGE_WINDOW_CONTROLS??'').split(',')
    if(!exe||spec.steps.some(s=>s.action!=='observe'&&!ids.includes(s.target)))throw Error('未配置可操作应用或控件。')
  }
  const label=spec.kind==='window'?exe+' PID '+spec.pid:url!.href
  const stop=AbortSignal.any([signal,AbortSignal.timeout(120000)])
  const confirm=async(preview:string)=>{
    stop.throwIfAborted()
    if(!await approve({toolName:'operate',args:{kind:spec.kind},preview:label+'\n'+preview+'\n截图会保存到 '+directory}))throw Error('已拒绝操作。')
    stop.throwIfAborted();guard()
  }
  await confirm('仅在无隐私、无账户的专用页面或窗口使用。确认授权观察和截图。')
  const session=spec.kind==='window'?await windows(exe,spec.pid,stop):await web(url!,stop)
  const records:{step:number;action:string;passed:boolean;detail:string}[]=[]
  try{
    mkdirSync(directory,{recursive:true})
    const list:Step[]=[{action:'observe'},...spec.steps]
    for(const [i,s] of list.entries()){
      guard();stop.throwIfAborted()
      if(s.action==='fill'||s.action==='click')await confirm('确认单步操作，可能改变应用数据。禁止交易、发送和敏感设置。\n'+JSON.stringify(s))
      let detail='',passed=false
      try{
        detail=await session.run(s,join(directory,i+'.png'))
        stop.throwIfAborted()
        passed=true
      }finally{
        records.push({step:i,action:s.action,passed,detail})
        record(i+1,passed)
        writeFileSync(join(directory,'checks.json'),JSON.stringify(records))
      }
    }
    return '验证通过 · '+records.length+' 步，'+records[0].detail+'\n证据目录 '+directory
  }finally{await session.close()}
}
