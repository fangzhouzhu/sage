import { taskModelReference } from '../../shared/conversationModel'
import { taskProcess } from './taskProcess'
import { dispatchCoding } from './codingSchedules'
import { Notification, app } from 'electron'
import { createHash, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { nextOccurrence, type Plan, type Schedule, type ScheduleChange } from '../../shared/automation'
import { atomicWriteJsonSync, readActiveConfig } from './persistence'
import { isShutdownPending } from './shutdown'
import { getConversationMeta, isRestorePending } from '../storage'
import { listTasks, createAndRunTask, hasScheduleInProgress } from '../taskRunner'
import { writeAppLog } from './logger'

// Do not import armed schedules when restoring a backup on another machine.
const file = () => join(app.getPath('userData'), 'sage-schedules.json')
export const listSchedules = () => readActiveConfig<Schedule[]>(file(), [])
let reschedule: ((items: Schedule[]) => void) | undefined
let notify: (() => void) | undefined
const save = (items: Schedule[], publish = true) => {
  atomicWriteJsonSync(file(), JSON.stringify(items))
  reschedule?.(items)
  if (publish) {
    try { notify?.() } catch (error) { writeAppLog('warn', 'schedules', '计划通知失败', String(error)) }
  }
}
const unavailable = () => isShutdownPending() || isRestorePending()

export function validatePlan(plan: Plan): Plan {
  if (typeof plan?.name !== 'string' || !plan.name.trim() || plan.name.length > 80 ||
      typeof plan.prompt !== 'string' || !plan.prompt.trim() || plan.prompt.length > 12000 ||
      !['hourly','daily','weekly'].includes(plan.frequency) ||
      typeof plan.time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(plan.time) ||
      !Number.isInteger(plan.weekday) || plan.weekday < 0 || plan.weekday > 6) throw new Error('请检查计划名称、内容和时间。')
  if (plan.missedPolicy !== undefined && !['skip','once'].includes(plan.missedPolicy)) throw new Error('错过执行策略无效。')
  const w=plan.watch
  if(w!==undefined && (!w || !['completed','failed','blocked'].includes(w.status) ||
    !Number.isInteger(w.limit)||w.limit<1||w.limit>1000||!['panel','desktop'].includes(w.notify)||plan.prompt.length>80))
    throw Error('请检查监控条件、标题关键词和停止次数。')
  return { ...(w?{watch:{status:w.status,limit:w.limit,notify:w.notify}}:{}), ...(plan.missedPolicy ? { missedPolicy:plan.missedPolicy } : {}), modelSelection: taskModelReference(plan.modelSelection), name: plan.name.trim(), prompt: plan.prompt.trim(), frequency: plan.frequency, time: plan.time, weekday: plan.weekday }
}

function monitor(item:Schedule,now:number){
  const w=item.watch!
  if(!item.enabled || (item.hits??0)>=w.limit)return false
  const recent=new Set(item.recent??[])
  const matches=listTasks().filter(t=>t.updatedAt>(item.cursor??now)&&t.updatedAt<=now&&
    t.status===w.status&&t.title.includes(item.prompt)).sort((a,b)=>a.updatedAt-b.updatedAt)
  let changed=false
  for(const task of matches){
    const key=createHash('sha256').update(JSON.stringify([task.title,task.status,task.result.trim()])).digest('hex')
    if(recent.has(key))continue
    recent.add(key)
    changed=true
    item.matched=task.id
    item.matchedAt=now
    item.hits=(item.hits??0)+1
    if(item.hits>=w.limit){item.enabled=false;break}
  }
  item.cursor=Math.max(now,item.cursor??0)
  item.recent=[...recent].slice(-128)
  delete item.issue
  return changed&&w.notify==='desktop'
}
function announce(){
  try{
    if(Notification?.isSupported())new Notification({title:'Sage 本机监控',body:'有新的匹配结果，请在定时计划查看。'}).show()
  }catch{writeAppLog('warn','schedules','无法显示本机监控通知')}
}

function start(item: Schedule) {
  if (item.conversationId && !getConversationMeta(item.conversationId)) {
    item.enabled = false
    throw new Error('原会话已删除，请在新会话重新创建定时任务。')
  }
  if (hasScheduleInProgress(item.id)) throw new Error('上一次任务尚未结束，请先在聊天中处理。')
  item.lastTask = createAndRunTask(item.prompt, null, item.id, 'task', item.modelSelection, item.conversationId)
  delete item.issue
}

export function updateSchedule(change: ScheduleChange, now = Date.now()) {
  if (unavailable()) throw new Error('应用正在退出或等待重启。')
  let items = listSchedules()
  let alert=false
  const item = items.find(s => s.id === change.id)
  if (change.action === 'save') {
    const plan = validatePlan(change.plan)
    if (change.id && !item) throw new Error('计划不存在。')
    if (item) {
      if(item.watch?.status!==plan.watch?.status || item.prompt!==plan.prompt){
        delete item.matched;delete item.matchedAt;delete item.recent;delete item.hits;item.cursor=now
      }
      Object.assign(item,plan,{watch:plan.watch,next:nextOccurrence(plan,now),issue:undefined})
      if(item.watch&&(item.hits??0)>=item.watch.limit)item.enabled=false
    }
    else {
      const { conversationId } = change
      if (conversationId !== undefined) {
        if (plan.watch || typeof conversationId !== 'string' || !conversationId || !getConversationMeta(conversationId))
          throw new Error('找不到发起会话，请重新打开会话后重试。')
        const duplicate = items.find(row => row.conversationId === conversationId && row.prompt === plan.prompt &&
          row.frequency === plan.frequency && row.time === plan.time && (plan.frequency !== 'weekly' || row.weekday === plan.weekday))
        if (duplicate) throw new Error('当前会话已有相同的定时计划，请在「定时任务」中查看或启用。')
      }
      items.unshift({ ...plan, conversationId, ...(plan.watch ? { cursor: now } : {}), id: randomUUID(), enabled: true, next: nextOccurrence(plan, now) })
    }
  } else {
    if (!item) throw new Error('计划不存在。')
    if (change.action === 'delete') items = items.filter(s => s !== item)
    else if (change.action === 'toggle') {
      if(!item.enabled && item.watch){
        item.cursor=now
        if((item.hits??0)>=item.watch.limit)item.hits=0
      }
      item.enabled = !item.enabled
      item.next = nextOccurrence(item, now)
      delete item.issue
    } else if (change.action === 'run' && item.watch) alert=monitor(item,now)
    else if (change.action === 'run') start(item)
    else throw new Error('计划操作无效。')
  }
  save(items)
  if(alert)announce()
  return items
}

export function dispatchDue(now = Date.now()) {
  if (unavailable()) return
  const items = listSchedules()
  for (const item of items) {
    if (!item.enabled || !Number.isFinite(item.next) || item.next > now) continue
    const missed = now - item.next > 90000 && item.missedPolicy !== 'once'
    item.lastSlot = item.next
    item.checkedAt = now
    item.next = nextOccurrence(validatePlan(item), now)
    // Claim the slot before dispatch. A restart must not replay side effects.
    item.issue = missed ? '超过计划时间 90 秒，已跳过本次执行。请检查客户端是否离线或休眠。' : '上一次调度中断，请核对任务记录。'
    save(items, missed)
    if (missed) continue
    let alert=false
    try { if(item.watch)alert=monitor(item,now);else start(item) } catch (e) { item.issue = '本次未启动。' + (e as Error).message }
    save(items)
    if(alert)announce()
  }
}

// Wake at the next deadline, with a bounded fallback for clock changes and sleep.
export function scheduleDelay(items: Schedule[], now: number) {
  return items.reduce((delay, item) => item.enabled && Number.isFinite(item.next)
    ? Math.min(delay, Math.max(1, item.next - now)) : delay, 20000)
}

export function startSchedules(onChange?: () => void) {
  notify = onChange
  if (reschedule) return
  let timer: ReturnType<typeof setTimeout> | undefined
  const arm = (items: Schedule[]) => {
    clearTimeout(timer)
    const worker = taskProcess()
    if (worker) { const now = Date.now(); worker.arm(now + scheduleDelay(items,now),tick); return }
    timer = setTimeout(tick, scheduleDelay(items, Date.now()))
    timer.unref()
  }
  const tick = () => {
    try {
      dispatchDue()
      arm(unavailable() ? [] : listSchedules())
    } catch (e) {
      arm([])
      writeAppLog('error', 'schedules', '自动化调度失败', String(e))
    }
  }
  reschedule = arm
  tick()
  const coding = () => void dispatchCoding().catch(error => writeAppLog('error', 'coding-schedule', '编码调度失败', String(error)))
  coding()
  setInterval(coding, 20000).unref()
}
