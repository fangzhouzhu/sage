import { commitTasks } from './database/tasks';
import { atomicWriteJson } from './runtime/persistence';
import { runWorkflow, WorkflowBlockedError, type WorkflowHost } from './runtime/taskWorkflow';
import type { Request, Response } from './runtime/taskProcess';

import Database from 'better-sqlite3';
import { join } from 'node:path';

// Held across every write and released by the OS on exit, including crashes.
let lease: Database.Database | undefined;
function acquire() {
  if (!lease) {
    const db = new Database(process.argv[2] ? join(process.argv[2],'worker.lock.sqlite') : ':memory:',{timeout:0});
    try { db.exec('BEGIN EXCLUSIVE'); }
    catch { db.close(); throw new Error('已有后台进程占用当前配置，请退出旧版本后重试。'); }
    lease = db;
  }
  return lease;
}
const send = (message: Response) => { if (process.connected) process.send!(message); };
const jobs = new Map<string,AbortController>();
const pending = new Map<string,{ resolve:(v:any)=>void; reject:(e:Error)=>void; beat?:()=>void }>();
let alarm: ReturnType<typeof setTimeout>;
let writes = Promise.resolve();

async function execute(id: string, config: any) {
  const controller = new AbortController();
  jobs.set(id,controller);
  let seq = 0;
  const request = (method: string,args: any[],beat?:()=>void) => {
    controller.signal.throwIfAborted();
    return new Promise<any>((resolve,reject)=>{
      const key = id + ':' + ++seq;
      pending.set(key,{resolve,reject,beat});
      send({id,seq,method,args});
    });
  };
  const call = (name: string) => (...args: any[]) => request(name,args);
  const host: WorkflowHost = {
    planPrompt:config.planPrompt, originalPrompt:config.originalPrompt, signal:controller.signal,
    system:()=>config.system, limits:()=>config.limits, needsEvidence:()=>config.evidence,
    initialCalls:()=>config.initialCalls ?? [],
    model:(messages,tools,tokens,_signal,beat)=>request('model',[messages,tools,tokens],beat),
    execute:(name,args)=>request('execute',[name,args]),
    acceptPlan:async raw=>{ Object.assign(config,await request('acceptPlan',[raw])); return config.plan; },
    ready:call('ready'),save:call('save'),validateTool:call('validateTool'),recordTool:call('recordTool'),
    collect:call('collect'),check:call('check'),limitedResult:call('limitedResult'),
    canDeliver:call('canDeliver'),deliver:call('deliver'),event:call('event'),
  };
  try { return await runWorkflow(config.state,host); }
  finally {
    jobs.delete(id);
    for (const key of pending.keys()) if (key.startsWith(id+':')) pending.delete(key);
  }
}

process.on('message',async ({id,op,data,error,seq}:Request)=>{
  try {
    const db = acquire();
    if (op === 'probe') send({id,data:db.prepare('SELECT sqlite_version()').pluck().get()});
    else if (op === 'alarm') {
      clearTimeout(alarm);
      alarm = setTimeout(()=>send({id}),Math.max(1,data-Date.now()));
    } else if (op === 'cancel') {
      jobs.get(id)?.abort();
    } else if (op === 'reply' || op === 'activity') {
      const key = id+':'+seq, item = pending.get(key);
      if (!item) return;
      if (op === 'activity') { item.beat?.(); return; }
      pending.delete(key);
      if (error) item.reject(data ? new WorkflowBlockedError(error,data) : new Error(error));
      else item.resolve(data);
    } else if (op === 'save') {
      writes = writes.catch(()=>{}).then(async ()=>{
        commitTasks(data.file,data.tasks);
        await atomicWriteJson(data.file,JSON.stringify(data.tasks,null,2));
      });
      await writes;
      send({id});
    } else if (op === 'run') send({id,data:await execute(id,data)});
  } catch (e) {
    send({id,error:e instanceof Error ? e.message : '任务进程失败。',code:e instanceof WorkflowBlockedError ? e.code : undefined});
  }
});
process.once('disconnect',()=>{ clearTimeout(alarm); for(const job of jobs.values()) job.abort(); process.exit(0); });
