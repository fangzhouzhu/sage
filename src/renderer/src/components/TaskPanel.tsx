import React, { useCallback, useEffect, useState } from 'react'
import type { Task } from '../../../preload'
import type { Schedule } from '../../../shared/automation'
import { defaultConversationModel } from '../modelSettings'
import type { ModelSource } from './ModelSelect'
import AppIcon from './AppIcon'
import AppMenu, { ActionMenu } from './AppMenu'
import { PrimaryButton, FormInput } from './FormField'
import { SwitchButton } from './Switch'
import AutomationPanel, { activeRun, describe, planMenu, useSchedules } from './AutomationPanel'
import styles from './TaskPanel.module.css'

interface Props {
    openRun: (task: Task) => void
    openScheduleChat: (item: Schedule, runs: Task[]) => Promise<void>
    source: ModelSource
}
type PlanContext = { id: string; position: { top: number; left: number }; trigger: HTMLButtonElement }

const PlanRow = React.memo(function PlanRow({ item, selected, disabled, pending, currentItem, choose, toggle, openMenu }: {
  item: Schedule
  selected: boolean
  disabled: boolean
  pending: boolean
  currentItem: React.RefObject<HTMLButtonElement>
  choose: (id: string) => void
  toggle: (id: string) => void
  openMenu: (context: PlanContext) => void
}) {
  return <div className={styles.planRow}
    onContextMenu={event => {
      event.preventDefault()
      if (disabled || pending) return
      const trigger = (event.target as Element).closest('button') ?? event.currentTarget.querySelector('button')!
      const rect = trigger.getBoundingClientRect()
      openMenu({ id: item.id, trigger, position: { left: event.clientX || rect.left, top: event.clientY || rect.bottom } })
    }}>
    <button className={styles.taskCard} disabled={disabled} onClick={() => choose(item.id)}
      aria-current={selected || undefined} ref={selected ? currentItem : undefined}>
      <AppIcon name="clock" size={18} className={styles.scheduled}/><strong title={item.name}>{item.name}</strong>
      <span className={styles.cardMeta}>{describe(item)}{item.issue && <span title={item.issue} className={styles.failure}><AppIcon name="alert" size={14}/></span>}</span>
    </button>
    <SwitchButton checked={item.enabled} aria-label={(item.enabled ? '暂停' : '启用') + item.name}
      disabled={disabled} aria-busy={pending} aria-disabled={pending} onClick={() => toggle(item.id)}/>
  </div>
})

export default function TaskPanel({ source, openRun, openScheduleChat }: Props) {
    const [tasks, setTasks] = useState<Task[]>([])
    const currentItem = React.useRef<HTMLButtonElement>(null)
    const [listState, setListState] = useState<'loading' | 'ready' | 'error'>('loading');
    const [listRevision, refreshList] = useState(0);
    const schedules = useSchedules(defaultConversationModel(source.modelConfig, source.modelConfig.agent))
    const [context, setContext] = useState<PlanContext | null>(null)
    const closeContext = useCallback(() => setContext(null), [])
    const [planQuery, setPlanQuery] = useState('')
    const [enabled, setEnabled] = useState<boolean | null>(null)
    const [byName, setByName] = useState(false)
    const plans = schedules.items.filter(item =>
        (enabled === null || item.enabled === enabled) && item.name.toLowerCase().includes(planQuery.trim().toLowerCase()))
    if (byName) plans.sort((a,b) => a.name.localeCompare(b.name,'zh-CN'))
    const schedule = plans.find(item => item.id === schedules.id) ?? plans[0]
    const target = context && plans.find(item => item.id === context.id)
    const running = target && tasks.find(task => task.scheduleId === target.id && activeRun(task))
    const sorted = [...tasks].sort((a, b) => b.createdAt - a.createdAt)
    useEffect(() => {
        currentItem.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }, [schedule?.id, byName, enabled, planQuery])
    useEffect(() => {
        let disposed = false;
        const updates = new Map<string, Task>();
        let loading = true;
        void window.electronAPI.task.list().then(list => {
            if (disposed)
                return;
            loading = false;
            setTasks([...updates.values(), ...list.filter(task => !updates.has(task.id))]);
            updates.clear();
            setListState('ready');
        }).catch(() => { loading = false; if (!disposed) setListState('error'); });
        const remove = window.electronAPI.task.onUpdate(updated => {
            if (loading) updates.set(updated.id, updated)
            setTasks(current => current.some(task => task.id === updated.id) ? current.map(task => task.id === updated.id ? updated : task) : [updated, ...current]);
        });
        return () => { disposed = true; remove(); };
    }, [listRevision]);
    // Recover missed task events (e.g. after sleep) without resetting the selected plan.
    useEffect(() => {
        if (listState !== 'ready') return
        let disposed = false
        let pending = false
        const timer = window.setInterval(async () => {
            if (pending) return
            pending = true
            try {
                const list = await window.electronAPI.task.list()
                // A newer push or deletion wins over an older in-flight snapshot.
                if (!disposed) setTasks(current => current === tasks ? list : current)
            } catch { /* Keep the current snapshot and retry on the next tick. */ }
            finally { pending = false }
        }, 15000)
        return () => { disposed = true; window.clearInterval(timer) }
    }, [listState, tasks])
    const retryHistory = () => { setListState('loading'); refreshList(value => value + 1) }
    return <div className={styles.workspace}><div className={styles.layout}>
    <aside className={styles.sidebar} aria-label="计划列表">
      <div className={styles.sidebarHeading}>
        <h2>定时任务</h2>
        <PrimaryButton icon="plus" disabled={schedules.busy || !!schedules.draft}
          onClick={() => { setPlanQuery(''); setEnabled(null); schedules.openEditor() }}>新建计划</PrimaryButton>
      </div>
      <div className={styles.toolbar}>
        <div className={styles.search}>
          <AppIcon name="search" size={16}/>
          <FormInput search aria-label="搜索计划" placeholder="搜索计划" value={planQuery}
            onChange={event => setPlanQuery(event.target.value)}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing) return
              if (event.key === 'Escape') setPlanQuery('')
              if (event.key === 'Enter' && plans.length && !schedules.draft) schedules.choose(plans[0].id)
            }}/>
        </div>
        <ActionMenu label="列表排序" icon="sliders" className={styles.sort} items={[
          {label:'默认顺序', onSelect:()=>setByName(false)}, {label:'按计划名称', onSelect:()=>setByName(true)}
        ]}/>
      </div>
        <div className={styles.filters} role="group" aria-label="筛选计划">
          {([null,true,false] as const).map(value => <button key={String(value)} aria-pressed={enabled === value}
            onClick={() => setEnabled(value)}>{value === null ? '全部' : value ? '已启用' : '已暂停'} {schedules.items.filter(item => value === null || item.enabled === value).length}</button>)}
        </div>
        <div className={styles.taskList} onScroll={closeContext}>
          {plans.map(item => <PlanRow key={item.id} item={item} selected={item === schedule && !schedules.draft}
            disabled={!!schedules.draft || schedules.busy} pending={schedules.toggling.includes(item.id)}
            currentItem={currentItem} choose={schedules.choose} toggle={schedules.toggle} openMenu={setContext}/>)}
        </div>
        {context && target && <AppMenu label="计划快捷操作" width={168}
          position={context.position} returnFocusTo={context.trigger} onClose={closeContext}
          items={[
            { label: running ? '查看本次运行' : '立即执行', icon: running ? 'activity' : 'play',
              onSelect: () => {
                if (running) return openRun(running)
                schedules.choose(target.id)
                void schedules.apply({ action: 'run', id: target.id })
              } },
            { label: '编辑计划', icon: 'edit', onSelect: () => schedules.openEditor(target) },
            ...planMenu(target, schedules.apply)
          ]}/>}
    </aside>
    <AutomationPanel source={source} key={schedule?.id} schedules={schedules} item={schedule} tasks={sorted}
      openTask={openRun} openScheduleChat={openScheduleChat} historyState={listState} retryHistory={retryHistory}/>
  </div></div>
}
