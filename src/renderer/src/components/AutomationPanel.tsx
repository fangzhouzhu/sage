import { scheduleTime as describe } from '../scheduleRequest'
import { taskOutcome } from '../taskOutcome'
import React, { useEffect, useRef, useState } from 'react'
import type { Task } from '../../../preload'
import ModelSelect, { modelLabel, type ModelSource } from './ModelSelect'
import type { Frequency, Plan, Schedule, ScheduleChange } from '../../../shared/automation'
import { ActionMenu, type AppMenuItem } from './AppMenu'
import AppIcon from './AppIcon'
import { TaskAction } from './TaskAction'
import { PrimaryButton, FormButton, FormInput, FormNumberInput, FormSelect, FormTextarea, FormTimeInput } from './FormField'
import { useAppDialog } from './AppDialogProvider'
import panelStyles from './Workbench.module.css'
import styles from './AutomationPanel.module.css'

export { describe }

const labels = { hourly: '每小时', daily: '每天', weekly: '每周' }
const weekdays = Array.from('日一二三四五六', (day,i) => ({ value: String(i), label: '周' + day }))
const blank: Plan = { name: '', prompt: '', frequency: 'daily', time: '09:00', weekday: 1 }

const taskStatusLabels: Record<Task['status'], string> = {
  completed: '已完成', running: '运行中', pending: '排队中', paused: '已暂停', blocked: '需要处理',
  cancelled: '已停止', failed: '执行中断', waiting_for_approval: '待审批', waiting_for_input: '待补充',
}
function RunTime({ value }: { value: number }) {
  const date = new Date(value)
  return <time dateTime={date.toISOString()}>{date.toLocaleString('zh-CN', {
    year: date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric',
    month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
  })}</time>
}
function statusClass(status: Task['status']) {
  return status === 'completed' ? styles.historyStatusCompleted : status === 'running' ? styles.historyStatusRunning : ['blocked', 'failed'].includes(status) ? styles.issue : ''
}


export function useSchedules(defaultModel?: Plan['modelSelection']) {
  const { confirm } = useAppDialog()
  const [items, setItems] = useState<Schedule[]>([])
  const [id, setId] = useState<string>()
  const [draft, setDraft] = useState<(Plan & { id?: string }) | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [listError, setListError] = useState('')
  const [revision, refresh] = useState(0)
  const [busy, setBusy] = useState(false)
  const [toggling, setToggling] = useState<string[]>([])
  const pending = useRef(new Set<string>())
  const [notice, setNotice] = useState('')
  const editorTrigger = useRef<HTMLElement | null>(null)
  const generation = useRef(0)
  const api = window.electronAPI.automation
  useEffect(() => {
    if (busy) return
    const load = async () => {
      // The change response already includes the snapshot published by the same write.
      if (pending.current.size) return
      const version = ++generation.current
      try {
        const rows = await api.list()
        if (version === generation.current) { setItems(rows); setListError('') }
      } catch {
        if (version === generation.current) setListError('无法读取定时计划。')
      } finally {
        if (version === generation.current) setLoading(false)
      }
    }
    void load()
    const unsubscribe = api.onChange?.(load)
    const timer = setInterval(load, 15000)
    return () => { generation.current++; unsubscribe?.(); clearInterval(timer) }
  }, [api, revision, busy])

  const choose = React.useCallback((next?: string) => {
    setId(next)
    setError('')
    setNotice('')
  }, [])
  const toggle = React.useCallback(async (id: string) => {
    if (pending.current.has(id)) return
    pending.current.add(id)
    setToggling([...pending.current])
    generation.current++
    setError('')
    setNotice('')
    try {
      const rows = await api.change({ action: 'toggle', id })
      const updated = rows.find(row => row.id === id)
      if (updated) setItems(current => current.map(row => row.id === id ? updated : row))
    } catch (e) {
      setError((e as Error).message)
    } finally {
      pending.current.delete(id)
      setToggling([...pending.current])
    }
  }, [api])
  function openEditor(item?: Schedule) {
    editorTrigger.current = item ? null : document.activeElement as HTMLElement
    choose(item?.id ?? id)
    setDraft(item ?? { ...blank, modelSelection: defaultModel })
  }
  function closeEditor() {
    setDraft(null)
    setError('')
    requestAnimationFrame(() => {
      const trigger = editorTrigger.current
      if (trigger?.isConnected) trigger.focus()
      else document.getElementById('schedule-edit')?.focus()
    })
  }
  async function apply(request: ScheduleChange) {
    if (busy) return
    if (request.action === 'toggle') return toggle(request.id)
    if (request.action === 'delete') {
      const item = items.find(plan => plan.id === request.id)
      if (!item || !await confirm({ title: `删除计划“${item.name}”？`, message: '将停止后续调度。已创建的任务和成果会保留。', confirmText: '删除', tone: 'danger' })) return
    }
    generation.current++
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const rows = await api.change(request)
      setItems(rows)
      setListError('')
      if (request.action === 'save') {
        choose(request.id ?? rows[0]?.id)
        closeEditor()
      }
      if (request.action === 'run') setNotice(rows.find(r=>r.id===request.id)?.watch?'已检查本机任务。':'已提交本次运行。')
    } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }
  return { items, id, draft, setDraft, error, loading, listError, busy, notice,
    toggle, toggling, retry: () => refresh(value => value + 1), choose, openEditor, closeEditor, apply }
}

export function planMenu(item: Schedule, apply: ReturnType<typeof useSchedules>['apply']): AppMenuItem[] {
  return [
    { label: item.enabled ? '暂停计划' : '启用计划', icon: item.enabled ? 'pause' : 'power', onSelect: () => apply({ action: 'toggle', id: item.id }) },
    { label: '删除计划', icon: 'trash', danger: true, onSelect: () => apply({ action: 'delete', id: item.id }) }
  ]
}

export function activeRun(task: Task) {
  return !['completed', 'failed', 'cancelled'].includes(task.status)
}

export default function AutomationPanel({ source, schedules, item, tasks, openTask, openScheduleChat, historyState, retryHistory }: {
  source: ModelSource
  schedules: ReturnType<typeof useSchedules>
  item?: Schedule
  tasks: Task[]
  openTask: (task: Task) => void
  openScheduleChat?: (item: Schedule, runs: Task[]) => Promise<void>
  historyState: 'loading' | 'ready' | 'error'
  retryHistory: () => void
}) {
  const { draft, setDraft, error, loading, listError, busy, notice, retry, openEditor, closeEditor, apply } = schedules
  const [limit, setLimit] = useState(5)
  const [opening, setOpening] = useState(false)
  const [chatError, setChatError] = useState(false)
  const runs = item ? tasks.filter(task => task.scheduleId === item.id) : []
  const latest = runs[0]
  const failure = latest?.status === 'failed' || latest?.status === 'blocked'
  const outcome = failure ? latest.workflow?.failure?.message || latest.steps.filter(step => step.type === 'error').at(-1)?.content
    : latest?.status === 'completed' ? latest.result : undefined
  const active = runs.find(activeRun)
  return <main className={draft ? styles.editorPage : styles.page}>
    {listError && <div role="alert">{listError} <FormButton onClick={retry}>重试</FormButton></div>}
    {historyState === 'error' && <div role="alert">无法读取完整执行记录 <FormButton onClick={retryHistory}>重试</FormButton></div>}
    {error && <p role="alert" className={styles.issue}>{error}</p>}
    {notice && <p role="status" className={styles.notice}>{notice}</p>}
    {draft && <form className={styles.editor} onSubmit={e => { e.preventDefault(); void apply({ action: 'save', id: draft.id, plan: draft }) }}>
      <h3>{draft.id ? '编辑计划' : '新建计划'}</h3>
      <label className={styles.field}>计划名称
        <FormInput autoFocus required maxLength={80} value={draft.name} placeholder="例如，每周工作简报" aria-label="计划名称" onChange={e => setDraft({ ...draft, name: e.target.value })} />
      </label>
      <div className={styles.timing}>
        <FormSelect className={styles.timingSelect} ariaLabel="执行频率" value={draft.frequency} options={Object.entries(labels).map(([value,label]) => ({ value,label }))} onChange={value => setDraft({ ...draft, frequency: value as Frequency })} />
        {draft.frequency === 'weekly' && <FormSelect className={styles.timingSelect} ariaLabel="每周执行日" value={String(draft.weekday)} options={weekdays} onChange={value => setDraft({ ...draft, weekday: Number(value) })} />}
        {draft.frequency === 'hourly' ? <label className={styles.timeLabel}>第 <FormNumberInput aria-label="每小时执行分钟" min={0} max={59} required value={Number(draft.time.slice(3))} onChange={e => setDraft({ ...draft, time: draft.time.slice(0,3) + e.target.value.padStart(2,'0') })} /> 分</label>
          : <FormTimeInput required value={draft.time} aria-label="执行时间" onChange={e => setDraft({ ...draft, time: e.target.value })} />}
      </div>
      <FormSelect ariaLabel="计划类型" value={draft.watch?.status??'task'} options={[{value:'task',label:'执行任务'},{value:'completed',label:'监控本机已完成任务'},{value:'blocked',label:'监控本机受阻任务'},{value:'failed',label:'监控本机失败任务'}]}
        onChange={status=>setDraft({...draft,prompt:'',watch:status==='task'?undefined:{status:status as 'completed'|'blocked'|'failed',limit:10,notify:'panel'}})}/>
      {draft.watch?<div className={styles.field}>
        <label>标题包含<FormInput required aria-label="标题包含" maxLength={80} value={draft.prompt} onChange={e=>setDraft({...draft,prompt:e.target.value})}/></label>
        <label>匹配多少次后暂停<FormNumberInput required aria-label="匹配多少次后暂停" min={1} max={1000} value={draft.watch.limit} onChange={e=>setDraft({...draft,watch:{...draft.watch!,limit:Number(e.target.value)}})}/></label>
        <FormSelect ariaLabel="监控通知" value={draft.watch.notify} options={[{value:'panel',label:'仅在计划内显示'},{value:'desktop',label:'同时发送本机通知'}]} onChange={v=>setDraft({...draft,watch:{...draft.watch!,notify:v as 'panel'|'desktop'}})}/>
      </div>:<>
      <div className={styles.field}>
        <label htmlFor="plan-model">执行模型</label>
        <ModelSelect {...source} task id="plan-model" disabled={busy} selection={draft.modelSelection}
          onChange={modelSelection => setDraft({ ...draft, modelSelection })} />
      </div>
      <label className={styles.field}>任务要求
        <FormTextarea required maxLength={12000} aria-label="任务要求" placeholder="说明任务目标、允许访问的资料和交付要求" value={draft.prompt} onChange={e => setDraft({ ...draft, prompt: e.target.value })} />
      </label>
      </>}
      <FormSelect ariaLabel="错过执行策略" value={draft.missedPolicy ?? 'skip'} options={[{value:'skip',label:'迟到超过 90 秒跳过'},{value:'once',label:'恢复运行时补跑一次'}]} onChange={value => setDraft({...draft,missedPolicy:value as Plan['missedPolicy']})} />
      <p className={panelStyles.muted}>按本机时间调度。请保持客户端运行，上次任务尚未结束时跳过本次。</p>
      {draft.watch?<p className={panelStyles.muted}>仅检查启用后的本机任务，不调用模型。重复结果不提醒。</p>:<p className={panelStyles.muted}>{draft.modelSelection ? '固定使用所选模型。' : '每次执行时使用全局模型。'}使用任务权限，可能联网、修改文件或产生模型费用。计划保存在本机，请勿填写密钥。</p>}
      <div className={panelStyles.row}>
        <PrimaryButton type="submit" icon={draft.id ? 'check' : 'clock'} disabled={busy || !draft.name.trim() || !draft.prompt.trim()}>{draft.id ? '保存修改' : '创建并启用'}</PrimaryButton>
        <FormButton variant="cancel" disabled={busy} onClick={closeEditor}>取消</FormButton>
      </div>
    </form>}

    {!draft && !item && !listError && <div role="status" className={styles.empty}>
      {loading ? '正在读取定时计划…' : schedules.items.length ? '没有匹配的计划' : '还没有计划'}
    </div>}
    {!draft && item && <>
      <div className={styles.head}>
        <h1 title={item.name}>{item.name}</h1>
        <div className={styles.actions} role="group" aria-label="计划操作">
          <TaskAction icon={active ? 'activity' : 'play'} label={item.watch?'立即检查':active ? '查看本次运行' : '立即执行'}
            disabled={busy||!!item.watch&&!item.enabled} onClick={() => active&&!item.watch ? openTask(active) : apply({ action: 'run', id: item.id })} />
          <TaskAction icon="edit" id="schedule-edit" label="编辑" disabled={busy} onClick={() => openEditor(item)} />
          <ActionMenu icon="more" label="更多计划操作" disabled={busy || schedules.toggling.includes(item.id)} items={planMenu(item, apply)} />
        </div>
      </div>
      <div className={styles.meta}><strong className={item.enabled ? styles.success : ''}>{item.enabled && <AppIcon name="check" size={15}/>}{item.enabled ? '已启用' : '已暂停'}</strong> · 按本机时间执行</div>
      <div className={styles.content}>
        {!item.watch && openScheduleChat && (latest || item.conversationId) && <>
          <div className={styles.chatEntry}>
            {latest && <span>上次运行于 <RunTime value={latest.createdAt} /></span>}
            {item.conversationId && <span>结果发回原会话</span>}
            <button type="button" className={styles.link} disabled={opening} onClick={async () => {
              setOpening(true)
              setChatError(false)
              try { await openScheduleChat(item, runs) }
              catch { setChatError(true) }
              finally { setOpening(false) }
            }}>{opening ? '正在打开…' : '打开聊天'}<AppIcon name="openExternal" size={15}/></button>
          </div>
          {chatError && <p className={styles.issue} role="alert">无法读取会话，请重新打开聊天。</p>}
        </>}
        {item.watch?<div className={panelStyles.modelName}>监控 · {{completed:'已完成',failed:'失败',blocked:'受阻'}[item.watch.status]} · 已匹配 {item.hits??0}/{item.watch.limit}
          {item.matched&&tasks.find(t=>t.id===item.matched)&&<FormButton onClick={()=>openTask(tasks.find(t=>t.id===item.matched)!)}>查看最近匹配</FormButton>}
        </div>:<p className={panelStyles.modelName}>执行模型 · {modelLabel(source.modelConfig, item.modelSelection)}</p>}
        <p className={styles.prompt}>{item.prompt}</p>
        <dl className={styles.timingGrid}>
          <div><dt><AppIcon name="clock" size={16}/>执行频率</dt><dd>{describe(item)}</dd></div>
          <div><dt><AppIcon name="tasks" size={16}/>下次执行</dt><dd>{item.enabled ? <RunTime value={item.next}/> : '暂停调度'}</dd></div>
        </dl>
        <p className={panelStyles.muted}>按本机时间调度，需保持客户端运行。默认迟到超过 90 秒跳过，可改为补跑一次。</p>
        {item.lastSlot !== undefined && item.checkedAt !== undefined &&
          <p className={panelStyles.muted}>上次计划于 {new Date(item.lastSlot).toLocaleString('zh-CN')}，调度延迟 {((item.checkedAt - item.lastSlot) / 1000).toFixed(1)} 秒</p>}
        {item.issue && <div className={styles.issue} role="status">{item.issue}
          {!active && <FormButton disabled={busy} onClick={() => void apply({ action: 'run', id: item.id })}>手动补跑</FormButton>}
        </div>}
        {outcome && <p role="status" className={styles.prompt}>{failure ? '最近失败原因' : '最近结果'} · {outcome.slice(0, 200)}</p>}
        <h2>执行历史</h2>
        {historyState === 'loading' && <p role="status">正在读取执行记录…</p>}
        {historyState === 'ready' && item.lastTask && !runs.some(task => task.id === item.lastTask) && <p>最近记录不可用</p>}
        {!runs.length && !item.lastTask && historyState === 'ready' && <p>暂无执行记录</p>}
        {!!runs.length && <table>
          <thead><tr><th>执行时间</th><th>状态</th><th>耗时</th><th>操作</th></tr></thead>
          <tbody>{runs.slice(0, limit).map(task => {
            const attempt = task.attempts?.at(-1)
            const elapsed = attempt?.endedAt ? Math.max(1, Math.round((attempt.endedAt - attempt.startedAt) / 1000)) : null
            return <tr key={task.id}>
              <td><RunTime value={task.createdAt}/></td>
              <td className={statusClass(task.status)}>
                <span className={styles.runStatus}>
                  {task.status === 'completed' && !taskOutcome(task) && <AppIcon name="check" size={15}/>}
                  {task.status === 'failed' && <AppIcon name="alert" size={15}/>}
                  {taskOutcome(task) ?? taskStatusLabels[task.status]}
                </span>
              </td>
              <td>{elapsed ? (elapsed >= 60 ? Math.floor(elapsed / 60) + '分' : '') + elapsed % 60 + '秒' : '—'}</td>
              <td><button className={styles.link} onClick={() => openTask(task)}>
                {task.status === 'completed' ? '查看结果' : '查看记录'}<AppIcon name="openExternal" size={15}/>
              </button></td>
            </tr>
          })}</tbody>
        </table>}
        {limit < runs.length && <button className={styles.link} onClick={() => setLimit(limit + 5)}>查看更多</button>}
      </div>
      <p className={styles.note}>请保持 Sage 运行，可最小化至托盘。上次任务未结束时跳过。迟到超过 90 秒默认跳过，可按计划补跑一次。</p>
    </>}
  </main>
}
