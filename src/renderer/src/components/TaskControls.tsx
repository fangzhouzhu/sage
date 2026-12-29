import { DraftAction } from './MessageBlocks'
import React, { useEffect, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { Task, TaskStep } from '../../../preload'
import { TASK_PHASES } from '../../../shared/taskWorkflow'
import { taskOutcome } from '../taskOutcome'
import { MarkdownPre, AnswerTable } from './AnswerMarkdown'
import AppIcon, { type IconName } from './AppIcon'
import { ActionMenu } from './AppMenu'
import { showModalWithFocusReturn, useAppDialog } from './AppDialogProvider'
import { ApprovalAction, type useApprovals } from './ApprovalInbox'
import ModelSelect, { modelLabel, type ModelSource } from './ModelSelect'
import { DisclosureChevron, TaskAction } from './TaskAction'
import { PrimaryButton, FormButton, FormSelect, FormTextarea } from './FormField'
import styles from './TaskPanel.module.css'

const labels: Record<Task['status'], string> = { pending: '等待开始', running: '进行中', paused: '已暂停', waiting_for_approval: '待审批', waiting_for_input: '待补充', blocked: '需要处理', completed: '已完成', failed: '执行中断', cancelled: '已停止' };
const active = new Set<Task['status']>(['running', 'pending', 'paused', 'waiting_for_approval']);
const attention = new Set<Task['status']>(['failed', 'blocked', 'waiting_for_input', 'waiting_for_approval']);

const formatOptions = [
  { value: 'auto', label: '自动' },
  { value: 'PDF', label: 'PDF' },
  { value: 'Markdown', label: 'Markdown' },
  { value: 'PPTX', label: 'PPTX' },
]
function taskRequest(goal: string, format: string) {
  return format === 'auto' ? goal.trim() : `${goal.trim()}\n\n请生成 ${format} 文件。`
}

function taskModel(task: Task) {
  return task.draftPrompt && task.draftModelSelection !== undefined ? task.draftModelSelection ?? undefined : task.modelSelection
}

function TaskEditor({ task, close, source }: {
  task: Task
  source: ModelSource
  close: (result?: 'saved' | 'started') => void
}) {
  const dialog = React.useRef<HTMLDialogElement>(null)
  const prompt = task.draftPrompt ?? task.prompt
  const suffix = /\n\n请生成 (PDF|Markdown|PPTX) 文件。$/.exec(prompt)
  const [goal, setGoal] = useState(() => suffix ? prompt.slice(0, suffix.index) : prompt)
  const [format, setFormat] = useState(suffix?.[1] ?? 'auto')
  const [selection, setSelection] = useState(() => taskModel(task))
  const [run, setRun] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  React.useLayoutEffect(() => {
    const restore = showModalWithFocusReturn(dialog.current!)
    dialog.current!.querySelector('textarea')?.focus()
    return restore
  }, [])

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    if (saving || !goal.trim()) return
    setSaving(true)
    setError('')
    try {
      if (!await window.electronAPI.task.edit(task.id, taskRequest(goal, format), run, selection ?? null)) {
        setError('任务状态已变化，暂时无法保存。请检查任务状态后重试。')
        return
      }
      close(run ? 'started' : 'saved')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setSaving(false)
    }
  }

  return <dialog className={styles.editor} aria-labelledby="edit-task-title" ref={dialog}
    onCancel={event => { event.preventDefault(); if (!saving) close() }}>
    <form onSubmit={submit} aria-busy={saving}>
      <h2 id="edit-task-title">编辑任务</h2>
      <div className={styles.editorBody}>
        <label htmlFor="edit-task-goal">任务要求</label>
        <FormTextarea id="edit-task-goal" rows={8} required maxLength={100000} disabled={saving}
          value={goal} onChange={event => setGoal(event.target.value)}
          onKeyDown={event => {
            if (!event.nativeEvent.isComposing && (event.ctrlKey || event.metaKey) && event.key === 'Enter') {
              event.preventDefault()
              event.currentTarget.form?.requestSubmit()
            }
          }} />
        <label htmlFor="edit-task-format">输出格式</label>
        <FormSelect id="edit-task-format" ariaLabel="输出格式" options={formatOptions}
          disabled={saving} value={format} onChange={setFormat} />
        <label htmlFor="edit-task-model">执行模型</label>
        <ModelSelect {...source} task id="edit-task-model" disabled={saving} selection={selection} onChange={setSelection} />
        <label className={styles.autoRun}><input type="checkbox" checked={run} disabled={saving}
          onChange={event => setRun(event.target.checked)} />保存后自动执行</label>
        <p>{run ? '将从头执行并重置上次执行记录，已生成的文件会保留。' : '保存后保留上次结果，稍后可点击“开始执行”。'}
          仅修改本次任务，不影响定时计划。</p>
      </div>
      {error && <p role="alert">{error}</p>}
      <footer>
        <FormButton variant="cancel" disabled={saving} onClick={() => close()}>取消</FormButton>
        <PrimaryButton icon={run ? 'play' : 'check'} type="submit" disabled={saving || !goal.trim()}>
          {saving ? '正在提交…' : run ? '保存并执行' : '保存修改'}
        </PrimaryButton>
      </footer>
    </form>
  </dialog>
}

const time = (value: number) => new Date(value).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const phaseName = (task: Task) => TASK_PHASES.find(phase => phase.id === task.workflow?.phase)?.label || (task.status === 'completed' ? taskOutcome(task) ?? '验收完成' : task.status === 'pending' ? '等待调度' : '任务记录');
const stepKinds = { plan: '计划', thinking: '进度', tool_call: '执行', tool_result: '返回', output: '成果', error: '异常' };
const stepIcons: Record<TaskStep['type'], IconName> = {
    plan: 'list', thinking: 'activity', tool_call: 'code', tool_result: 'document', output: 'check', error: 'alert',
};
function Markdown({ text }: { text: string }) {
    return <div className="markdown-body">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={{ pre: MarkdownPre, table: AnswerTable,
        a:({children,href})=><a href={href} target="_blank" rel="noopener noreferrer">{children}</a>,
      }}>{text}</ReactMarkdown>
    </div>
}
type Attempt = NonNullable<Task['attempts']>[number];

function duration(ms: number) {
    if (ms < 1000) return '不足 1 秒';
    const seconds = Math.floor(ms / 1000);
    return [seconds >= 3600 && Math.floor(seconds / 3600) + ' 小时',
        seconds >= 60 && Math.floor(seconds / 60) % 60 + ' 分', seconds % 60 + ' 秒'].filter(Boolean).join(' ');
}

function Elapsed({ attempt, live }: { attempt: Attempt; live: boolean }) {
    const [now, setNow] = useState(Date.now);
    useEffect(() => {
        if (!live || attempt.endedAt != null) return;
        const timer = window.setInterval(() => setNow(Date.now()), 1000);
        return () => window.clearInterval(timer);
    }, [live, attempt.startedAt, attempt.endedAt]);
    const end = attempt.endedAt ?? (live ? now : undefined);
    if (end == null || end < attempt.startedAt) return null;
    return <span title="从提交本次执行起计时，包含排队与暂停">本次耗时 {duration(end - attempt.startedAt)}</span>;
}

function EventList({ steps, highlights }: { steps: TaskStep[]; highlights: boolean }) {
    const visible = highlights ? steps.filter((step, index) =>
        (step.type !== 'tool_result' && step.type !== 'thinking') || index === steps.length - 1
    ) : steps;
    return <div className={styles.events}>
      {visible.map(step => <details key={step.id} className={styles.event} data-kind={step.type}>
        <summary>
          <time dateTime={new Date(step.timestamp).toISOString()} title={new Date(step.timestamp).toLocaleString()}>
            {new Date(step.timestamp).toLocaleTimeString('zh-CN', { hour12: false })}
          </time>
          <span className={styles.eventIcon}><AppIcon name={stepIcons[step.type]} size={16} /></span>
          <strong>{step.label}</strong><small>{stepKinds[step.type]}</small><DisclosureChevron />
        </summary>
        <div className={styles.eventBody}>{step.type === 'plan' || step.type === 'output'
          ? <Markdown text={step.content} /> : <pre>{step.content}</pre>}</div>
      </details>)}
    </div>;
}

function Activity({ task, config }: { config: ModelSource['modelConfig']; task: Task }) {
    const [highlights, setHighlights] = useState(false);
    const attempts = task.attempts ?? [];
    const legacy = task.steps.slice(0, attempts[0]?.firstStep ?? task.steps.length);
    const calls = task.workflow?.calls ?? task.checkpoint?.toolCallCount;
    return <section className={styles.activity} aria-label="执行时间线">
      <div className={styles.timelineMeta}>
        <strong>共 {task.steps.length} 条事件</strong>
        <button type="button" aria-pressed={highlights} className={styles.highlightToggle}
          title="显示计划、工具调用、成果、异常和每段的最后一条事件"
          onClick={() => setHighlights(value => !value)}>只看关键事件</button>
        {calls != null && <span>工具调用 {calls} 次</span>}
        {task.checkpoint && <span>检查点 {time(task.checkpoint.updatedAt)} · 第 {task.checkpoint.round} 轮 · {phaseName(task)}</span>}
      </div>
      {attempts.map((attempt, index) => {
        const steps = task.steps.slice(attempt.firstStep, attempts[index + 1]?.firstStep);
        const errors = steps.filter(step => step.type === 'error').length;
        const latest = index === attempts.length - 1;
        return <details key={index} className={styles.run} open={latest}>
          <summary>
            <DisclosureChevron />
            <strong>{attempt.resumed ? '断点继续' : '开始执行'}</strong>
            <time>{new Date(attempt.startedAt).toLocaleString('zh-CN', {
              month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit',
            })}</time>
            <Elapsed attempt={attempt} live={latest && active.has(task.status)} />
            {errors > 0 && <span className={styles.failure}>{errors} 条异常</span>}
          </summary>
          {attempt.modelSelection && <p className={styles.modelName}>执行模型 · {modelLabel(config, attempt.modelSelection)}</p>}
          <EventList highlights={highlights} steps={steps} />
        </details>;
      }).reverse()}
      {!!legacy.length && <section className={styles.legacy}>
        <h3>历史事件</h3>
        <p className={styles.muted}>未记录运行边界，按原顺序显示。{legacy.length > 1 && legacy.at(-1)!.timestamp >= legacy[0].timestamp &&
          '首末事件相隔 ' + duration(legacy.at(-1)!.timestamp - legacy[0].timestamp)}</p>
        <EventList highlights={highlights} steps={legacy} />
      </section>}
      {!task.steps.length && <p className={styles.muted}>暂无执行事件</p>}
    </section>;
}

type TaskContext = {
  source: ModelSource
  approvals: ReturnType<typeof useApprovals>
  remove: (id: string) => Promise<boolean>
}
export const TaskChat = React.createContext<TaskContext | null>(null)

export function TaskControls({ task }: { task: Task }) {
  const context = React.useContext(TaskChat)
  return context && <Controls {...context} selected={task} />
}

function Controls({ source, approvals, remove, selected }: TaskContext & { selected: Task }) {
    const { confirm } = useAppDialog()
    const append = React.useContext(DraftAction)
    const scheduled = Boolean(selected.scheduleId)
    const [editing, setEditing] = useState<Task | null>(null)
    const [tab, setTab] = useState('')
    const [input, setInput] = useState('')
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState('')
    const action = async (work: () => Promise<unknown>) => {
        if (busy)
            return;
        setBusy(true);
        setError('');
        try {
            if (await work() === false)
                setError('当前状态无法执行此操作，请检查最新任务状态。');
        }
        catch (reason) {
            setError(reason instanceof Error ? reason.message : String(reason));
        }
        finally {
            setBusy(false);
        }
    };
    const rerun = async (id: string) => {
        if (!await confirm({ title: '重新执行任务', message: '将按原任务要求从头执行，当前执行记录会重置，已生成的文件会保留。', confirmText: '重新执行' }))
            return;
        await action(() => window.electronAPI.task.rerun(id));
    };
    const attempt = selected?.attempts?.at(-1);
    const latest = selected && selected.steps.length > (attempt?.firstStep ?? 0) ? selected.steps.at(-1) : undefined;
    const lastError = latest?.type === 'error' ? latest.content : undefined;
    const recoverable = scheduled && !selected?.draftPrompt && selected?.workflow?.recoverable && ['failed', 'blocked'].includes(selected.status);
    const plan = selected?.steps.filter(step => step.type === 'plan').at(-1)?.content;
    const accepted = selected?.verification?.passed && !selected.evidenceIssues?.length;
    const reason = selected?.inputRequest || selected?.workflow?.failure?.message || lastError;
    return <section className={styles.controls} aria-label={selected.scheduleId ? "定时任务执行" : "历史任务"} aria-busy={busy}>
      {error && <p role="alert" className={styles.error}>{error}</p>}
      <div className={styles.actions} role="group" aria-label="任务操作">
        {!scheduled && append && <button type="button" className={styles.toggle}
          onClick={() => append(selected.draftPrompt ?? selected.prompt)}>
          <AppIcon name="chat" size={15} />带入输入框
        </button>}
        {scheduled && selected.draftPrompt && <span>待执行</span>}
        <ApprovalAction waiting={selected.status === 'waiting_for_approval'} inbox={approvals} conversationId={`task:${selected.id}`} />
            {scheduled && selected.draftPrompt && <PrimaryButton icon="play" disabled={busy}
              onClick={() => void action(async () => {
                if (!await window.electronAPI.task.rerun(selected.id)) return false
                setTab('')
              })}>开始执行</PrimaryButton>}
            {scheduled && !selected.draftPrompt && selected.status === 'completed' && <button type="button" className={styles.toggle} disabled={busy} onClick={() => void rerun(selected.id)}><AppIcon name="restart" size={15} />重新执行</button>}
            {scheduled && selected.status === 'running' && <TaskAction icon="pause" label="暂停任务" hint="保留进度，可随时继续"
              disabled={busy} onClick={() => void action(() => window.electronAPI.task.pause(selected.id))} />}
            {scheduled && (selected.status === 'paused' || recoverable) && <TaskAction icon="play"
              label={selected.status === 'paused' ? '继续任务' : '从断点继续'} hint="复用已完成的工作"
              disabled={busy} onClick={() => void action(() => window.electronAPI.task.resume(selected.id))} />}
            {!selected.draftPrompt && (scheduled ? ['pending', 'running', 'paused', 'waiting_for_approval', 'waiting_for_input', 'blocked'] : ['pending', 'running', 'waiting_for_approval']).includes(selected.status) &&
              <TaskAction icon="stop" label="停止执行" hint="保留已有资料和文件" disabled={busy} onClick={() => void action(async () => {
                if (await confirm({ title: '停止任务', message: '结束本次执行？已取得的资料和文件会保留。', confirmText: '停止执行' }))
                  return window.electronAPI.task.cancel(selected.id);
              })} />}
            <ActionMenu icon="more" label="更多任务操作" disabled={busy} items={[
              ...(!scheduled || active.has(selected.status) ? [] : [
                { label:'编辑任务', icon:'edit' as const, onSelect: () => setEditing(selected) }
              ]),
              { label:'删除记录', icon:'trash', danger:true, onSelect: () => void action(async () => {
                  if (!await confirm({ message: '删除任务记录并停止执行？聊天正文和已生成的文件会保留。', tone: 'danger' })) return
                  return remove(selected.id)
                }) }
            ]}/>
        {(['activity', 'details'] as const).map(id =>
          <button key={id} type="button" className={styles.toggle} aria-expanded={tab === id}
            onClick={() => setTab(tab === id ? '' : id)}>
            {id === 'activity' ? '执行记录' : '任务详情'} <DisclosureChevron />
          </button>)}
      </div>
        {selected.persistenceError && <div className={styles.notice} role="alert"><strong>进度尚未保存</strong><p>{selected.persistenceError}</p><button onClick={() => void action(() => window.electronAPI.task.retrySave())}>重试保存</button></div>}
        {scheduled && !selected.draftPrompt && attention.has(selected.status) && <section className={styles.attention} role="status">
          <div>
            <strong>{selected.status === 'waiting_for_input' ? '等待补充信息'
              : selected.status === 'waiting_for_approval' ? '等待工具操作确认'
              : selected.workflow ? phaseName(selected) + '阶段需要处理' : labels[selected.status]}</strong>
            {recoverable && <span>可从最近的检查点继续</span>}
          </div>
          {reason && <details><summary><DisclosureChevron />查看原因</summary><p>{reason}</p></details>}
        </section>}
        {scheduled && !selected.draftPrompt && (selected.status === 'waiting_for_input' || selected.status === 'blocked' && selected.inputRequest) &&
          <form onSubmit={event => {
            event.preventDefault()
            void action(async () => {
              if (!await window.electronAPI.task.submitInput(selected.id, input)) return false
              setInput('')
            })
          }}>
            <FormTextarea aria-label="补充信息" value={input} rows={3} maxLength={64000} required
              onChange={event => setInput(event.target.value)} disabled={busy} />
            <FormButton type="submit" disabled={busy || !input.trim()}>补充并重新执行</FormButton>
          </form>}
        {tab && <div className={styles.content} key={tab}>
          {tab === 'details' && <section className={styles.extra}>
              <time>创建于 {time(selected.createdAt)}</time><h3>任务目标</h3>
              <p className={styles.modelName}>执行模型 · {modelLabel(source.modelConfig, taskModel(selected))}</p>
              <p className={styles.request}>{selected.draftPrompt ?? selected.prompt}</p>
              {scheduled && selected.draftPrompt && <p className={styles.muted}>修改已保存。开始执行后会重置上次执行记录，已生成的文件会保留。</p>}
              {!selected.draftPrompt && plan && <><h3>执行计划</h3><Markdown text={plan} /></>}
            {!!selected.evidenceIssues?.length && <section className={styles.section}><h3>待核对事项</h3><ul>{selected.evidenceIssues.map(issue => <li key={issue}>{issue}</li>)}</ul></section>}
            {!!selected.evidence?.length && <details className={styles.extra}>
              <summary><DisclosureChevron />参考来源（{selected.evidence.length}）</summary>
              {selected.evidence.map(source => <article className={styles.source} key={source.url}><div className={styles.sourceMeta}><span>{source.authority === 'official-candidate' ? '官方来源候选' : '网页来源'}</span><time>抓取于 {time(source.fetchedAt)}</time></div><h3><a href={source.url} target="_blank" rel="noreferrer">{source.title} <AppIcon name="openExternal" size={14} /></a></h3><small>{source.host} · 发布日期未核实</small><p>{source.excerpt.slice(0, 420)}</p></article>)}
            </details>}
            {selected.verification && <details className={styles.extra}><summary><DisclosureChevron />成果验收
              <span className={accepted ? styles.completed : styles.failure}>{accepted ? '已通过' : '尚未通过'}</span></summary>{selected.verification.checks.map((check, index) => <p key={index}>{check.ok ? <AppIcon name="check" size={14} /> : '·'} {check.message}</p>)}</details>}
              <div className={styles.actions} aria-label="管理任务">
                {scheduled && !selected.draftPrompt && selected.status !== 'completed' && !active.has(selected.status) &&
                  <TaskAction icon="restart" label="重新执行" hint="从头执行，重新建立执行记录"
                    disabled={busy} onClick={() => void rerun(selected.id)} />}
              </div>
            </section>}
          {tab === 'activity' && <Activity config={source.modelConfig} task={selected} />}
        </div>}
        {editing && <TaskEditor source={source} task={editing} close={saved => {
          setEditing(null)
          if (saved) setTab(saved === 'saved' ? 'details' : '')
        }}/>}
    </section>
}
