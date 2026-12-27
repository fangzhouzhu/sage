import test from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {once} from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {spawn,execFileSync} from 'node:child_process'
import {createTsLoader} from './lib/load-typescript.mjs'
const root=fs.mkdtempSync(path.join(os.tmpdir(),'sage-interaction-'))
test.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:5}))
const load=createTsLoader({electron:{app:{getAppPath:()=>process.cwd()}},
  './projectContext':{currentProjectRoot:()=>root,currentProjectStore:()=>undefined},'./dataLocation':{dataRoot:()=>root},'./workspaces':{projectExecution:()=>'host',assertWorkspaceAccess:x=>x},
  './toolPermissions':{getToolPermissions:()=>({allowNetwork:true,allowWrite:true}),isProjectOperationAllowed:()=>true}})
const {operate}=load('src/main/runtime/operate.ts')
const run=(spec,approve=async()=>true,signal=new AbortController().signal)=>operate(JSON.stringify(spec),root,approve,signal,()=>{})
const steps=[{action:'fill',target:'#name',value:'Ada'},{action:'click',target:'#go',value:'Show'},{action:'expect',target:'#result',value:'Ada'}]
test('deny policy, cross origin, secrets and abort before navigation',async()=>{
  const spec={kind:'web',url:'https://test.invalid/',steps}
  process.env.SAGE_WEB_ORIGIN='https://other.invalid'
  await assert.rejects(run(spec),/来源/)
  process.env.SAGE_WEB_ORIGIN='https://test.invalid'
  await assert.rejects(run(spec,async()=>false),/拒绝/)
  await assert.rejects(run({...spec,steps:[{...steps[0],target:'#password'},steps[2]]}),/敏感/)
  const controller=new AbortController()
  await assert.rejects(run(spec,async()=>{controller.abort();return true},controller.signal))
})
test('fresh browser interacts with an isolated local form and captures evidence',{skip:process.platform!=='win32'},async t=>{
  const server=createServer((req,res)=>{
    res.setHeader('Content-Type','text/html')
    if(req.url==='/redirect'){res.writeHead(302,{location:'https://other.invalid'});return res.end()}
    if(req.url==='/sensitive')return res.end('<input type="password">')
    res.end('<input type=text id=name><button type=button id=go onclick="document.querySelector(\'#result\').textContent=document.querySelector(\'#name\').value">Show</button><p id=result></p>')
  })
  server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>server.close())
  const url=process.env.SAGE_WEB_ORIGIN='http://127.0.0.1:'+server.address().port
  let approvals=0
  assert.match(await run({kind:'web',url,steps},async()=>{approvals++;return true}),/验证通过/)
  assert.equal(approvals,3)
  assert.ok(fs.statSync(path.join(root,'3.png')).size>100)
  const file=path.join(root,'steps.json')
  fs.writeFileSync(file,JSON.stringify({kind:'web',url,steps}))
  const {projectAction}=load('src/main/runtime/projectActions.ts')
  await assert.rejects(projectAction('/operate '+file,async()=>false),/拒绝/)
  await assert.rejects(projectAction('/operate '+file,async()=>true,undefined,true),/本地限定/)
  const outcome=await projectAction('/operate '+file,async()=>true)
  assert.match(outcome,/验证通过/)
  assert.ok(fs.existsSync(path.join(root,'browser-checks',outcome.split('运行 ID ')[1],'checks.json')))
  const stop=new AbortController()
  let arm=0
  await assert.rejects(run({kind:'web',url,steps},async()=>{if(++arm===2)stop.abort();return true},stop.signal))
  assert.equal(arm,2)
  await assert.rejects(run({kind:'web',url:url+'/redirect',steps}))
  await assert.rejects(run({kind:'web',url:url+'/sensitive',steps}),/敏感/)
})
test('Windows controls in a disposable native app, no screen or clipboard access',{skip:process.platform!=='win32'},async t=>{
  const src=path.join(root,'Fixture.cs')
  const exe=process.env.SAGE_WINDOW_APP=path.join(root,'Fixture.exe')
  fs.writeFileSync(src,`using System;
using System.Runtime.InteropServices;
using System.Windows.Forms;
class Fixture:Form {
[DllImport("user32.dll")]static extern int SetWindowLong(IntPtr h,int i,int id);
protected override bool ShowWithoutActivation{get{return true;}}
[STAThread]static void Main(){
 var f=new Fixture{Text="Sage fixture",StartPosition=FormStartPosition.Manual,Left=-5000,Top=-5000};
 var input=new TextBox();var button=new Button{Top=40,Text="Show"};var result=new Label{Top=90,Text="waiting"};
 f.Controls.AddRange(new Control[]{input,button,result});
 button.Click+=(s,e)=>result.Text=input.Text;
 f.Shown+=(s,e)=>{SetWindowLong(input.Handle,-12,101);SetWindowLong(button.Handle,-12,102);SetWindowLong(result.Handle,-12,103);Console.WriteLine("ready");};
 Application.Run(f);
}}`)
  execFileSync(path.join(process.env.SystemRoot,'Microsoft.NET/Framework64/v4.0.30319/csc.exe'),['/nologo','/out:'+exe,src],{windowsHide:true})
  const child=spawn(exe,[],{windowsHide:true})
  t.after(async()=>{if(child.exitCode===null){const end=once(child,'exit');child.kill();await end}})
  await once(child.stdout,'data',{signal:AbortSignal.timeout(10000)})
  process.env.SAGE_WINDOW_CONTROLS='101,102,103,999'
  const spec={kind:'window',pid:child.pid,steps:steps.map((s,i)=>({...s,target:String(101+i)}))}
  assert.match(await run(spec),/验证通过/)
  assert.equal(JSON.parse(fs.readFileSync(path.join(root,'checks.json'))).length,4)
  assert.ok(fs.statSync(path.join(root,'3.png')).size>100)
  await assert.rejects(run({...spec,steps:[{...spec.steps[2],target:'999'}]}),/核对/)
})
