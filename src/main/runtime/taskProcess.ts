import { fork, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { Task } from '../taskRunner';
import { runWorkflow, WorkflowBlockedError, type WorkflowHost, type WorkflowState } from './taskWorkflow';
import type { CompatibleMessage, CompatibleToolCall } from '../openaiCompatible';
import { commitTasks } from '../database/tasks';
import { atomicWriteJson } from './persistence';

type Request = { id: string; op: 'probe' | 'save' | 'run' | 'alarm' | 'cancel' | 'reply' | 'activity';
  data?: any; seq?: number; error?: string };
type Response = { id: string; method?: string; args?: any[]; seq?: number; data?: any; error?: string; code?: string };
export type { Request, Response };
type Job = { resolve: (value: any) => void; reject: (reason: Error) => void;
  host?: WorkflowHost; state?: WorkflowState; stop: AbortController; seq: number;
  used: Set<string>; calls: Map<string, CompatibleToolCall> };

class TaskProcess {
  private child?: ChildProcess;
  private jobs = new Map<string, Job>();
  private active = new Set<string>();
  private alarm?: { id: string; at: number; tick: () => void };
  private closed = false;
  constructor(private file: string, private profile?: string) {}

  private connect() {
    if (this.closed) throw new Error('任务进程已关闭。');
    if (this.child) return this.child;
    // Do not inherit API credentials, debug flags or renderer environment.
    const env: NodeJS.ProcessEnv = { ELECTRON_RUN_AS_NODE: '1' };
    for (const key of ['SystemRoot','WINDIR','TEMP','TMP','TMPDIR','LANG','TZ','PATH'])
      if (process.env[key]) env[key] = process.env[key];
    const child = fork(this.file, this.profile ? [this.profile] : [], { env, execArgv: [], stdio: ['ignore','ignore','ignore','ipc'] });
    this.child = child;
    const lost = () => {
      if (child !== this.child) return;
      this.child = undefined;
      const reason = new WorkflowBlockedError('后台进程已中断。请核对上次操作后继续。','WORKER_LOST');
      for (const job of this.jobs.values()) { job.stop.abort(reason); job.reject(reason); }
      this.jobs.clear();
      if (this.alarm && !this.closed) setTimeout(() => {
        if (this.alarm && !this.closed) this.arm(this.alarm.at, this.alarm.tick);
      }, 2000).unref();
    };
    child.once('exit',lost);
    child.once('error',lost);
    child.on('message',(msg: Response) => {
      if (child !== this.child) return;
      if (this.alarm?.id === msg.id) { const {tick} = this.alarm; this.alarm = undefined; tick(); return; }
      const job = this.jobs.get(msg.id);
      if (!job) return;
      if (msg.method) {
        if (!job.host || !job.state || msg.seq !== job.seq + 1) return;
        job.seq++;
        void this.handle(job,msg,child);
        return;
      }
      this.jobs.delete(msg.id);
      job.stop.abort();
      if (msg.error) job.reject(msg.code ? new WorkflowBlockedError(msg.error,msg.code) : new Error(msg.error));
      else job.resolve(msg.data);
    });
    return child;
  }

  private async handle(job: Job, msg: Response, child: ChildProcess) {
    const host = job.host!, state = job.state!;
    const args = msg.args ?? [];
    const send = (reply: Partial<Request>) => {
      if (this.child === child && child.connected && this.jobs.get(msg.id) === job)
        child.send({id:msg.id,seq:msg.seq,op:'reply',...reply});
    };
    try {
      const signal = host.signal ? AbortSignal.any([host.signal,job.stop.signal]) : job.stop.signal;
      signal.throwIfAborted();
      let data: unknown;
      switch (msg.method) {
        case 'ready': await host.ready(); break;
        case 'save': {
          const next: WorkflowState = args[0];
          if (next.runId !== state.runId) throw new Error('任务检查点不匹配。');
          delete state.pending;
          Object.assign(state,next);
          await host.save(state);
          break;
        }
        case 'model': {
          // Keep opaque Responses turns in the parent. Reassociate exact wire calls only.
          const messages: CompatibleMessage[] = args[0];
          for (const m of messages) if (m.tool_calls) m.tool_calls = m.tool_calls.map(c => job.calls.get(JSON.stringify(c)) ?? c);
          const result = await host.model(messages,args[1],args[2],signal,()=>send({op:'activity'}));
          for (const c of result.toolCalls) job.calls.set(JSON.stringify(c),c);
          data = result;
          break;
        }
        case 'execute': {
          if (!state.pending || state.pending.name !== args[0]) throw new Error('缺少已保存的工具意图。');
          await host.ready();
          signal.throwIfAborted();
          const pending = state.pending;
          const call = state.messages.flatMap(m => m.tool_calls ?? []).find(c => c.id === pending!.id);
          if (!pending || !call || job.used.has(call.id) || call.function.name !== args[0] ||
              JSON.stringify(JSON.parse(call.function.arguments)) !== JSON.stringify(args[1])) throw new Error('工具意图与请求不一致。');
          job.used.add(call.id);
          data = await host.execute(args[0],args[1],signal);
        }
          break;
        case 'acceptPlan': {
          const plan = await host.acceptPlan(args[0]);
          data = { plan, system: host.system(), limits: host.limits(), evidence: host.needsEvidence?.(), initialCalls: host.initialCalls?.() };
          break;
        }
        case 'event': await host.event(args[0],args[1],args[2]); break;
        case 'validateTool': data = await host.validateTool(args[0],args[1]); break;
        case 'recordTool': await host.recordTool(args[0],args[1],args[2]); break;
        case 'collect': data = await host.collect?.(args[0]); break;
        case 'check': data = await host.check(args[0]); break;
        case 'limitedResult': data = await host.limitedResult?.(args[0]); break;
        case 'canDeliver': data = await host.canDeliver?.(args[0]) ?? []; break;
        case 'deliver': await host.ready(); signal.throwIfAborted(); await host.deliver(args[0]); break;
        default: throw new Error('任务请求无效。');
      }
      send({data});
    } catch (e) { send({error:e instanceof Error ? e.message : '任务请求失败。',data:e instanceof WorkflowBlockedError ? e.code : undefined}); }
  }

  private request(op: 'probe'|'run'|'save', data: unknown, host?: WorkflowHost, state?: WorkflowState) {
    const child = this.connect(), id = randomUUID();
    const cancel = () => { if(child.connected) child.send({op:'cancel',id}); };
    host?.signal?.throwIfAborted();
    host?.signal?.addEventListener('abort',cancel,{once:true});
    return new Promise<any>((resolve,reject)=>{
      this.jobs.set(id,{resolve,reject,host,state,seq:0,used:new Set(),stop:new AbortController(),calls:new Map()});
      try { child.send({op,id,data}); } catch (error) { this.jobs.delete(id); reject(error); }
    }).finally(()=>host?.signal?.removeEventListener('abort',cancel));
  }
  async run(state: WorkflowState, host: WorkflowHost): Promise<string> {
    if (this.active.has(state.runId)) throw new Error('任务正在执行。');
    this.active.add(state.runId);
    try {
      return await this.request('run',{ state, planPrompt:host.planPrompt, originalPrompt:host.originalPrompt,
        system:host.system(), limits:host.limits(), evidence:host.needsEvidence?.() },host,state);
    } finally { this.active.delete(state.runId); }
  }
  probe(): Promise<string> { return this.request('probe',null); }
  save(file: string, tasks: Task[]) { return this.request('save',{file,tasks}); }
  arm(at: number, tick: () => void) {
    const id = randomUUID();
    this.alarm = {id,at,tick};
    this.connect().send({op:'alarm',id,data:at});
  }
  close() {
    this.closed = true;
    this.alarm = undefined;
    if (this.child?.connected) this.child.disconnect();
  }
}

let worker: TaskProcess | undefined;
export function startTaskProcess(file: string, profile?: string) { return worker ??= new TaskProcess(file,profile); }
export function taskProcess() { return worker; }
export function executeWorkflow(state: WorkflowState, host: WorkflowHost) {
  return worker ? worker.run(state,host) : runWorkflow(state,host);
}
export async function persistTasks(file: string, tasks: Task[]) {
  if (worker) return worker.save(file,tasks);
  commitTasks(file,tasks);
  await atomicWriteJson(file,JSON.stringify(tasks,null,2));
}
