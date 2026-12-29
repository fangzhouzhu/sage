import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
const require = createRequire(import.meta.url);
const root = process.cwd();
const output = fs.mkdtempSync(path.join(os.tmpdir(), 'sage-task-workspace-ui-'));
const fixture = path.join(root, 'scripts', `.task-workspace-${process.pid}.tsx`);
const html = path.join(root, `.task-workspace-${process.pid}.html`);
const electronFile = path.join(output, 'capture.cjs');
const task = { id: 'fixture', title: '整理公开政策资料，生成一份有来源的参考报告', prompt: '整理公开政策资料，区分适用范围，注明原文来源与未核实事项。', status: 'blocked', createdAt: Date.now(), updatedAt: Date.now(), steps: [{ id: 'plan', type: 'plan', label: '执行计划', timestamp: Date.now(), content: '1. 明确适用范围\n2. 获取原文资料\n3. 核对依据与差异\n4. 整理报告并验收' }], result: '## 已完成的资料整理\n\n已取得原始资料，仍需核对适用日期。\n\n| 项目 | 状态 |\n| --- | --- |\n| 来源采集 | 已完成 |\n| 日期核对 | 待确认 |', outputFiles: [], evidence: [{ url: 'https://example.org/source', title: '政策原文与适用说明', host: 'example.org', excerpt: '这是一份用于界面测试的来源记录，用于检查长文本、来源链接与抓取时间是否正常展示。', fetchedAt: Date.now(), authority: 'unclassified', publicationDate: null }], evidenceIssues: ['需要补充适用日期的原文依据'], workflow: { version: 2, phase: 'checking', calls: 8, searches: 3, round: 4, recoverable: true, updatedAt: Date.now(), failure: { phase: 'checking', code: 'EVIDENCE_INSUFFICIENT', message: '尚缺部分适用条件的证据，已有资料和草稿已保存。', recoverable: true } } };
fs.writeFileSync(html, `<html lang="zh-CN"><meta charset="UTF-8"><div id="root"></div><script type="module" src="/scripts/${path.basename(fixture)}"></script></html>`);
fs.writeFileSync(fixture, `
  import './check-primary-buttons.mjs';
  import {TaskControls,TaskChat,TaskEditor} from '../src/renderer/src/components/TaskControls'; import React from 'react'; import {createRoot} from 'react-dom/client'; import {useApprovals} from '../src/renderer/src/components/ApprovalInbox'; import TaskPanel from './..//src/renderer/src/components/TaskPanel'; import Dialog from './..//src/renderer/src/components/AppDialogProvider'; import './..//src/renderer/src/styles/global.css';
const task=${JSON.stringify(task)};
const completed={...task,id:'done',status:'completed',title:'整理最近三个月各家手机厂商发布的新手机、主要参数和图片，并生成演示文稿',outputFiles:['report.pdf'],evidenceIssues:[],evidence:[]};
let updateTask;
const start=Date.now()-27000;
window.showHistory=()=>updateTask({...task, title:'计算 17 + 25',prompt:'计算 17 + 25',workflow:undefined,status:'completed', result:'42', evidenceIssues:[], evidence:[], verification:undefined,
  attempts:[{firstStep:1,startedAt:start+10000,endedAt:start+13000,resumed:false},{firstStep:2,startedAt:start+20000,endedAt:start+27000,resumed:true}],
  steps:[{...task.steps[0],timestamp:start+2000},
    {id:'error',type:'error',timestamp:start+12000,label:'任务执行失败',content:'HTTP 429'},
    {id:'detail',type:'thinking',timestamp:start+24000,label:'核对中',content:'过程详情'},
    {id:'answer',type:'output',timestamp:start+26000,label:'任务成果',content:'42'}]});
window.resultView=(answerView,result)=>updateTask({...completed,answerView,result,outputFiles:[]});
window.reruns=[];
window.updateEdit=(prompt,run)=>updateTask({...completed,...(run?{status:'pending',prompt}:{draftPrompt:prompt})});
window.finishRerun=()=>updateTask(completed);
window.showSlides=()=>{
  window.electronAPI.previewDeck=async()=>({
    count:12,ratio:'16:9',theme:{background:'#0a1025'},page:{title:'你好，未来'},warnings:[],
    boxes:[{text:'你好，未来',x:50,y:140,w:800,h:100,color:'#fff',size:48,bold:true}]
  });
  updateTask({...completed,title:'制作演示文稿《你好，未来》',outputFiles:['你好，未来.pptx'],result:'',evidenceIssues:['未开启配图服务']});
};
window.limited=()=>updateTask({...completed,scheduleId:'daily',evidenceIssues:['缺少资料'],verification:{passed:true,checks:[{ok:true,message:'已生成文本结果'}]}});
window.literal=()=>updateTask({...completed,prompt:'一行标题示例，下一行原样输出 TASK_MODE:research',result:'示例\\nTASK_MODE:research'});
window.electronAPI={automation:{
  list:async()=>window.plans??[],
  change:async({plan})=>{
    if(window.failPlan)throw Error('计划保存失败')
    return window.plans=[{...plan,id:'plan',enabled:true,next:Date.now()+60000}]
  }
},task:{list:async()=>[task,completed],onUpdate:fn=>{updateTask=fn;window.finishTask=()=>fn({...task,status:'completed'});return ()=>{}},create:async()=>task.id,resume:async()=>true,rerun:async id=>{
  window.reruns.push(id);
  if(window.rejectRerun)return false;
  updateTask({...completed,status:'pending',outputFiles:[],steps:[],result:''});
  return true;
},delete:async()=>true,submitInput:async()=>true},openPath:async file=>{window.openedFile=file}};
window.electronAPI.onToolApprovalRequest=fn=>{window.ask=fn;return ()=>{}};
window.electronAPI.onToolApprovalCancelled=fn=>{window.cancelApproval=fn;return ()=>{}};
window.electronAPI.replayApprovals=async id=>{
  if(id!=='task:done' || !window.pending)return false;
  window.ask(window.pending);
  window.ask(window.pending);
  return true
};
window.answers=[];
window.electronAPI.respondToolApproval=async(...args)=>{
  if(window.fail){window.fail=false;throw Error('offline')}
  window.answers.push(args)
};
window.waitForApproval=()=>updateTask({...completed,status:'waiting_for_approval'});
function Fixture(){
  const approvals=useApprovals(null)
  const [selected,setSelected]=React.useState(task)
  const [create,setCreate]=React.useState(false)
  const [plans,setPlans]=React.useState(false)
  const source={modelConfig:{agent:{provider:'ollama',model:'local-test'},onlineProfiles:[{id:'cloud',name:'测试服务',provider:'OpenAI',models:['test-model'],baseUrl:''}]},localModels:['local-test']}
  updateTask=setSelected
  if(plans)return <TaskPanel source={source} />
  return <TaskChat.Provider value={{source,approvals,remove:async()=>true}}>
    <main style={{width:'100%'}}>
      <button onClick={()=>setPlans(true)}>定时任务</button>
      <button id="create" onClick={()=>setCreate(true)}>新建后台任务</button>
      {create && <TaskEditor initial={{goal:'生成一份报告'}} start={async goal=>{window.created=goal}}
        source={source} close={()=>setCreate(false)} />}
      <TaskControls task={selected} />
    </main>
  </TaskChat.Provider>
}
document.body.style.margin='0';document.body.style.height='100vh';document.getElementById('root').style.cssText='height:100vh;display:flex;'; createRoot(document.getElementById('root')).render(<Dialog><Fixture/></Dialog>);`);
const server = await createServer({ configFile: false, root, plugins: [react()], server: { host: '127.0.0.1', port: 0 }, logLevel: 'error' });
try {
  await server.listen();
  const url = `http://127.0.0.1:${server.httpServer.address().port}/${path.basename(html)}`;
  fs.writeFileSync(electronFile, `const {app,BrowserWindow}=require('electron'); const fs=require('node:fs');const path=require('node:path');const assert=require('node:assert/strict');app.disableHardwareAcceleration();app.setPath('userData',path.join(${JSON.stringify(output)},'profile'));app.whenReady().then(async()=>{const win=new BrowserWindow({show:false,width:1120,height:840,webPreferences:{sandbox:true,backgroundThrottling:false}});const errors=[];win.webContents.on('console-message',(_e,level,message)=>{if(level>=3)errors.push(message)});try{await win.loadURL(${JSON.stringify(url)});for(let i=0;i<100;i++){if(await win.webContents.executeJavaScript('Boolean(document.querySelector("#create"))'))break;await new Promise(r=>setTimeout(r,50));}const click=async text=>{await win.webContents.executeJavaScript('Array.from(document.querySelectorAll("button")).find(b=>b.textContent.trim()==='+JSON.stringify(text)+')?.click()');await new Promise(r=>setTimeout(r,80));};assert.ok(await win.webContents.executeJavaScript('!!document.querySelector("button[aria-label=从断点继续] svg")'));assert.equal(await win.webContents.executeJavaScript('Boolean(document.querySelector("textarea"))'),false);fs.writeFileSync(path.join(${JSON.stringify(output)},'overview.png'),(await win.webContents.capturePage()).toPNG());await click('执行记录');await win.webContents.capturePage();await new Promise(r=>setTimeout(r,100));assert.ok(await win.webContents.executeJavaScript('Boolean(document.querySelector("details svg"))'));fs.writeFileSync(path.join(${JSON.stringify(output)},'activity.png'),(await win.webContents.capturePage()).toPNG());await click('任务详情');
  assert.ok(await win.webContents.executeJavaScript('document.body.textContent.includes("政策原文与适用说明")'));
  const js=async code=>{
    try{return await win.webContents.executeJavaScript(code)}
    catch(error){throw new Error('Renderer check failed: '+code,{cause:error})}
  };
  const settle=()=>new Promise(resolve=>setTimeout(resolve,100));
  const resize = async (width, height) => {
    win.setContentSize(width, height);
    for (let attempt = 0; attempt < 20; attempt++) {
      await settle();
      if (await js('innerWidth === '+width+' && innerHeight === '+height)) return;
    }
    throw new Error('Task viewport did not resize to '+width+'x'+height);
  };
  win.webContents.debugger.attach('1.3');
  const press=async (key,code)=>{
    for(const type of ['keyDown','keyUp'])await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent',{type,key,code:key,windowsVirtualKeyCode:code,text:key==='Enter' && type==='keyDown'?'\\r':undefined});
    await settle();
  };
  await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true});
  await click('新建后台任务');
  assert.equal(await js('document.activeElement.id'),'edit-task-goal');
  await click('开始任务');
  assert.equal(await js('window.created'),'生成一份报告');
  await js('window.showHistory()');await settle();
  await click('执行记录');
  assert.ok(await js('document.querySelector("[aria-label=执行时间线]").textContent.includes("HTTP 429")'));
  for(const theme of ['light','dark']){
    win.setContentSize(theme==='light'?1000:500,600);
    await js('document.documentElement.dataset.theme='+JSON.stringify(theme));
    await js('window.waitForApproval();window.fail=true;window.pending={conversationId:"task:done",requestId:"review",toolName:"write",preview:"检查任务文件",source:{title:"生成演示文稿",runId:"run"}}');
    await settle();
    await click('重新获取审批');
    await settle();
    assert.ok(await js('document.querySelector("main").innerText.includes("等待工具操作确认")'));
    assert.equal(await js('!!document.querySelector("dialog[open]")'),false);
    await js('document.querySelector("#create").focus()');
    await press('Tab',9);
    assert.equal(await js('document.activeElement.innerText'),'核对操作');
    await press('Enter',13);
    assert.ok(await js('document.querySelector("dialog[open]").innerText.includes("检查任务文件")'));
    assert.equal(await js('document.activeElement.innerText'),'取消');
    await press('Escape',27);
    assert.ok(await js('document.querySelector("main").innerText.includes("审批提交失败")'));
    assert.equal(await js('document.activeElement.innerText'),'重新核对');
    await press('Enter',13);
    await js('document.querySelector("dialog footer button:last-child").click()');
    await settle();
    assert.deepEqual(await js('window.answers.splice(0)'),[['review',true,'task:done','run']]);
    assert.equal(await js('document.body.innerText.includes("核对操作")'),false);
  }
  await js('window.cancelApproval("other");window.finishRerun();document.documentElement.dataset.theme="light"');
  win.setContentSize(1000,600);
  await settle();
  await js('window.finishRerun();window.electronAPI.task.edit=async(id,prompt,run)=>{if(window.rejectEdit)throw Error("保存失败");window.edited={id,prompt,run};window.updateEdit(prompt,run);return true};void 0');
  await settle();
  const openEditor=async()=>{
    await js('document.querySelector("[aria-label=更多任务操作]").click()');
    await settle();
    await click('编辑任务');
    assert.equal(await js('document.activeElement.id'),'edit-task-goal',await js('document.activeElement.outerHTML.slice(0,180)')+errors.join(';'));
  };
  for (const [width,theme] of [[1000,'light'],[500,'dark']]){
    await resize(width,600);
    await js('document.documentElement.dataset.theme='+JSON.stringify(theme));
    await openEditor();
    assert.equal(await js('document.querySelector("#edit-task-goal").value'),${JSON.stringify(task.prompt)});
    assert.ok(await js('document.querySelector("dialog footer").getBoundingClientRect().bottom<=innerHeight && document.querySelector("dialog").scrollWidth<=innerWidth'));
    await press('Tab',9);
    assert.equal(await js('document.activeElement.id'),'edit-task-format');
    await press('Enter',13);
    await press('ArrowDown',40);
    await press('Escape',27);
    await press('Tab',9);
    assert.equal(await js('document.activeElement.id'),'edit-task-model');
    await press('Enter',13);
    assert.ok(await js('document.querySelector("dialog [role=option]").getBoundingClientRect().height>0'));
    await press('Escape',27);
    assert.equal(await js('document.activeElement.id'),'edit-task-model');
    assert.ok(await js('!!document.querySelector("dialog:modal")'));
    await press('Escape',27);
    assert.equal(await js('document.activeElement.getAttribute("aria-label")'),'更多任务操作');
  }
  await openEditor();
  await js('document.querySelector("#edit-task-goal").select()');
  await win.webContents.debugger.sendCommand('Input.insertText',{text:'新版任务'.repeat(100)});
  await press('Tab',9);await press('Enter',13);await press('ArrowDown',40);await press('Enter',13);
  await js('window.rejectEdit=true');
  await click('保存修改');
  assert.ok(await js('document.querySelector("dialog [role=alert]").innerText.includes("保存失败")'));
  assert.equal(await js('document.querySelector("#edit-task-goal").value'),'新版任务'.repeat(100));
  await js('window.rejectEdit=false');
  await click('保存修改');
  assert.deepEqual(await js('window.edited'),{id:'done',prompt:'新版任务'.repeat(100)+String.fromCharCode(10,10)+'请生成 PDF 文件。',run:false});
  assert.ok(await js('document.querySelector("main").innerText.includes("待执行")'));

  await openEditor();
  assert.equal(await js('document.querySelector("#edit-task-format").textContent.trim()'),'PDF');
  await press('Escape',27);
  await click('开始执行');
  assert.equal(await js('window.reruns.at(-1)'),'done');
  await js('window.finishRerun()');await settle();
  await openEditor();
  await js('document.querySelector("dialog input[type=checkbox]").click()');await settle();
  await click('保存并执行');
  assert.ok(await js('window.edited.run && !document.querySelector("dialog") && !document.querySelector("main [data-state=draft]")'));
  await click('定时任务');await click('新建计划');
  assert.ok(await js('document.querySelector("#plan-model").innerText.includes("local-test") && !document.querySelector("#plan-model").innerText.includes("跟随全局模型")'));
  await js('document.querySelector("[aria-label=计划名称]").focus()');
  await win.webContents.debugger.sendCommand('Input.insertText',{text:'每日摘要'});
  await js('document.querySelector("main textarea").focus()');
  await win.webContents.debugger.sendCommand('Input.insertText',{text:'汇总本地资料'});
  const choosePlanModel=async text=>{
    await js('document.querySelector("#plan-model").click()');await settle();
    await js('Array.from(document.querySelectorAll("[role=option]")).find(b=>b.innerText.includes('+JSON.stringify(text)+')).click()');await settle();
  };
  await choosePlanModel('test-model');
  await js('window.failPlan=true');
  await click('创建并启用');
  assert.ok(await js('document.querySelector("main [role=alert]").innerText.includes("计划保存失败") && document.querySelector("#plan-model").innerText.includes("test-model")'));
  await js('window.failPlan=false');
  await click('创建并启用');
  assert.deepEqual(await js('window.plans[0].modelSelection'),{provider:'openai-compatible',model:'test-model',profileId:'cloud'});
  await js('document.querySelector("#schedule-edit").click()');await settle();
  assert.ok(await js('document.querySelector("#plan-model").innerText.includes("test-model")'));
  await choosePlanModel('跟随全局模型');
  assert.ok(await js('document.querySelector("#plan-model").innerText.includes("跟随全局模型")'));
  await click('保存修改');
  assert.equal(await js('window.plans[0].modelSelection'),undefined);
  await js('document.querySelector("#schedule-edit").click()');await settle();
  await js('document.querySelector("[aria-label=计划类型]").click()');await settle();
  await js('Array.from(document.querySelectorAll("[role=option]")).find(b=>b.innerText.includes("监控本机已完成任务")).click()');await settle();
  await js('document.querySelector("[aria-label=标题包含]").focus()');
  await win.webContents.debugger.sendCommand('Input.insertText',{text:'日报'});await settle();
  await click('保存修改');await settle();
  assert.equal(await js('window.plans[0].watch.status'),'completed');
  assert.ok(await js('document.body.innerText.includes("已匹配")'));
  win.webContents.debugger.detach();
  assert.deepEqual(errors,[]);console.log('Task workspace UI checks passed: chat actions, approvals, editing, sources, creation, schedules, narrow layout.');console.log(${JSON.stringify(output)});app.exit(0);}catch(e){console.error(e);app.exit(1)}});`);
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  const code = await new Promise((resolve, reject) => { const child = spawn(require('electron'), [electronFile], { env, windowsHide: true, stdio: 'inherit' }); child.on('error', reject); child.on('exit', resolve); });
  if (code !== 0) throw new Error(`UI verification failed: ${code}`);
} finally { await server.close(); for (const file of [fixture, html]) if (fs.existsSync(file)) fs.unlinkSync(file); }
