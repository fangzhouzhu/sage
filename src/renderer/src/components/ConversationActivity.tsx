import React, { useState } from 'react'
import { taskOutcome } from '../taskOutcome'
import type { CodeChange, Task } from '../../../preload'
import { stripPrivateReasoning } from '../../../shared/assistantText'
import type { Message } from '../types/conversation'
import {
  elapsedLabel, stripToolMarkup, toolRunState, toolTarget,
  type ActivityItem, type replyActivity,
} from '../messagePresentation'
import ReplyLink from './ReplyLink'
import AppIcon from './AppIcon'
import { StableMarkdown } from './StreamingMarkdown'
import ProjectCommandPanel, { CommandOutput, projectRun, readCommandResult, type ProjectRun } from './ProjectCommandPanel'
import styles from './ConversationActivity.module.css'

type Props = {
  message: Message
  onPreviewFile?: (change: CodeChange) => void
  activity: ReturnType<typeof replyActivity>
  duration?: number
  hasText: boolean
  projectMode: boolean
  awaitingApproval?: boolean
}

const toolLabels: Record<string, string> = {
  get_current_time: '当前时间',
  web_search: '联网搜索',
  fetch_url: '网页抓取',
  calculator: '计算器',
  generate_pdf: '生成 PDF',
  generate_pptx: '生成演示文稿',
  unit_convert: '单位换算',
  read_file: '读取文件',
  write_file: '写入文件',
  list_directory: '目录列表',
  delete_file: '删除文件',
  search_files: '搜索文件',
  search_file_content: '搜索内容',
  replace_in_file: '修改文件',
  replace_regex_in_file: '正则替换',
  append_file: '追加内容',
  insert_into_file: '插入内容',
  read_json: '读取 JSON',
  write_json: '写入 JSON',
  read_csv: '读取 CSV',
  create_directory: '创建目录',
  path_stat: '文件信息',
  file_exists: '检查路径',
}

function describeOperation(run: NonNullable<ActivityItem['run']>, streaming: boolean) {
  const input = run.input as { attempt?: number; limit?: number; query?: string } | undefined
  if (run.toolName === 'presentation_progress') return { label: (run.input as {text:string}).text, target:'', status:'note' }
  if (run.toolName === 'model_retry') {
    return { label: `重试模型请求（${input?.attempt}/${input?.limit}）`, target: '', status: 'note' }
  }
  if (run.toolName === 'model_without_tools') {
    return { label: '模型不支持工具调用，改用普通请求', target: '', status: 'note' }
  }
  const target = toolTarget(run.input) || (typeof input?.query === 'string' ? input.query : '')
  return { label: toolLabels[run.toolName] ?? run.toolName, target, status: toolRunState(run.result, streaming) }
}

type Operation = ReturnType<typeof describeOperation>
type Search = { index: number; operation: Operation; result?: string }
type Row = { index: number; note: string } | { index: number; steps: ProjectRun[] }
  | Search | { index: number; reading: boolean; searches: Search[] }

function groupSteps(items: ActivityItem[], streaming: boolean) {
  const rows: Row[] = []
  const runs: ProjectRun[] = []
  for (const { run, index, note } of items) {
    if (!run) {
      rows.push({ index, note })
      continue
    }
    const step = projectRun(run, index)
    if (!step) {
      const item = { index, operation: describeOperation(run, streaming), result: run.result }
      if (run.toolName === 'web_search' || run.toolName === 'fetch_url') {
        if (/^(已达到搜索上限|工具预算已用尽|已跳过重复调用)/.test(run.result ?? '')) item.operation.status = 'skipped'
        const reading = run.toolName === 'fetch_url'
        const previous = rows.at(-1)
        if (previous && 'searches' in previous && previous.reading === reading) previous.searches.push(item)
        else rows.push({ index, reading, searches: [item] })
      } else rows.push(item)
      continue
    }
    runs.push(step)
    const previous = rows.at(-1)
    if (previous && 'steps' in previous && previous.steps[0].phase === step.phase
      && previous.steps[0].input?.operation !== 'verify_changes' && step.input?.operation !== 'verify_changes') {
      previous.steps.push(step)
    } else {
      rows.push({ index, steps: [step] })
    }
  }
  return { rows, runs }
}

function ToolOutput({ output }: { output: string }) {
  const ref = React.useRef<HTMLPreElement>(null)
  const [more, setMore] = useState(false)
  React.useLayoutEffect(() => {
    const node = ref.current!
    const update = () => setMore(node.scrollHeight > node.clientHeight + node.scrollTop + 1)
    const observer = new ResizeObserver(update)
    observer.observe(node)
    node.addEventListener('scroll', update)
    return () => { observer.disconnect(); node.removeEventListener('scroll', update) }
  }, [output])
  return <>
    <pre ref={ref} tabIndex={0} className={styles.output} aria-label="工具结果">{output}</pre>
    {more && <small>向下滚动查看更多输出</small>}
  </>
}

function ToolRow({ operation: { label, target, status }, result }: { operation: Operation; result?: string }) {
  const output = result && stripToolMarkup(stripPrivateReasoning(result))
  const state = status === 'failed' ? '失败' : status === 'cancelled' ? '已取消' : status === 'missing' ? '未记录结果'
    : status === 'pending' ? '进行中' : status === 'returned' ? '已完成' : ''
  const heading = <>
    <AppIcon name={status === 'note' ? 'refresh' : 'code'} size={15} />
    <span className={styles.label} title={target}>{label}{target && <> <bdi>{target}</bdi></>}</span>
    {state && <span className={status === 'failed' ? styles.failure : undefined}>{state}</span>}
  </>
  if (!output || status === 'note') return <div className={styles.tool}>{heading}</div>
  return <details className={styles.action}>
    <summary>{heading}<AppIcon name="chevronRight" size={13} /></summary>
    <ToolOutput output={output} />
  </details>
}

function sourceLinks(output: string) {
  const sources = new Map<string, string>()
  const lines = output.split(/\r?\n/)
  for (const [i, line] of lines.entries()) {
    if (!/^https?:\/\/\S+$/i.test(line)) continue
    try {
      const url = new URL(line)
      if (url.username || url.password || sources.has(url.href)) continue
      const title = lines[i - 1]?.match(/^\d+\.\s*(.+)$/)?.[1]
      sources.set(url.href, title || url.hostname)
    } catch { /* Older receipts may contain truncated URLs. */ }
  }
  return [...sources]
}

const WebStep = React.memo(function WebStep({ result, target, status, reading }: {
  result?: string; reading: boolean
} & Pick<Operation, 'target' | 'status'>) {
  const [expanded, setExpanded] = useState(false)
  const output = React.useMemo(() => stripToolMarkup(stripPrivateReasoning(result ?? '')), [result])
  const sources = React.useMemo(() => expanded && !reading && status === 'returned' ? sourceLinks(output) : [], [expanded, reading, status, output])
  const title = reading && output.match(/^网页标题[:：]\s*(.+)$/m)?.[1]
  const label = status === 'pending' ? (reading ? '正在读取' : '正在搜索')
    : status === 'failed' ? (reading ? '读取失败' : '搜索失败')
    : status === 'skipped' ? '已跳过' : status === 'missing' ? '未记录结果' : status === 'cancelled' ? '已取消'
    : reading ? '已读取网页' : '已搜索网页'
  const heading = <>
    <AppIcon name={reading ? 'globe' : 'search'} size={13} />
    <span className={styles.label} data-tooltip-overflow="">
      {label}{target && <>：<bdi>{title && title !== '无标题' ? title : target}</bdi></>}
    </span>
  </>
  if (!output) return <div className={styles.tool}>{heading}</div>
  return <details className={styles.action} onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary>{heading}<AppIcon name="chevronRight" size={12} /></summary>
    {expanded && (sources.length > 0 ? <div className={styles.sources} role="group" aria-label="搜索来源">
      {sources.map(([href, text]) => <ReplyLink key={href} href={href} siteIcon>
        <bdi>{text}</bdi>
      </ReplyLink>)}
    </div> : <>
      {!reading && status === 'failed' && <p>未取得搜索结果。可换用更具体的关键词或提供原文链接。</p>}
      {reading && /^https?:\/\//i.test(target) && <ReplyLink href={target}>{target}</ReplyLink>}
      <ToolOutput output={output} />
    </>)}
  </details>
})

function SearchGroup({ searches, reading, compact }: { searches: Search[]; reading: boolean; compact?: boolean }) {
  const [expanded, setExpanded] = useState(!compact)
  const pending = searches.filter(item => item.operation.status === 'pending').length
  const failed = searches.filter(item => item.operation.status === 'failed').length
  const action = reading ? '读取' : '搜索'
  return <details className={styles.searches} open={expanded} onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary>
      <AppIcon name={reading ? 'globe' : 'search'} size={15} />
      <span role={pending ? 'status' : undefined}>{pending ? '正在' : '已'}{action}网页 {pending ? (searches.length - pending) + '/' + searches.length : searches.length + ' 次'}{failed > 0 && ' · ' + failed + ' 次失败'}</span>
      <AppIcon name="chevronRight" size={13} />
    </summary>
    {expanded && <div className={styles.indent}>
      {searches.map(item => <WebStep key={item.index} target={item.operation.target}
        status={item.operation.status} result={item.result} reading={reading} />)}
    </div>}
  </details>
}

function stepLabel(run: ProjectRun) {
  const target = [run.label, run.range].filter(Boolean).join(' ')
  const done = run.result?.status === 'completed'
  if (run.input?.operation === 'verify_changes') return (done ? '已检查 ' : '检查 ') + (target || '文件变更')
  if (run.input?.operation === 'write_file' && run.input.command === 'create_file') return (done ? '已创建 ' : '创建 ') + target
  if (run.phase === 'terminal' || run.input?.operation === 'verify_command') {
    if (run.command?.startsWith('verify_html ')) return (done ? '已检查页面布局' : '检查页面布局')
    return (done ? '已运行 ' : '运行 ') + (run.command || target)
  }
  return (done ? '已' : '') + run.operation.title + ' ' + (target === '项目根目录' ? '工作目录' : target)
}

function ActionRow({ steps, message }: { steps: ProjectRun[]; message: Message }) {
  const first = steps[0]
  const multiple = steps.length > 1
  const pending = steps.some(step => !step.result)
  const failed = steps.filter(step => step.result?.status === 'failed').length
  const state = failed ? (multiple ? failed + ' 项失败' : '失败')
    : steps.some(step => step.result?.status === 'cancelled') ? '已取消'
    : !pending ? '' : message.isStreaming ? '进行中' : message.isStopped ? '已停止' : '未记录结果'
  const label = !multiple ? stepLabel(first)
    : first.phase === 'verify' ? '检查生成结果（' + steps.length + ' 项）'
    : first.phase === 'terminal' ? (pending ? '执行 ' : '执行了 ') + steps.length + ' 条命令'
    : first.phase === 'inspect' ? '查看文件（' + steps.length + ' 项）' : '处理文件（' + steps.length + ' 项）'
  return <details className={styles.action}>
    <summary>
      <AppIcon name={first.phase === 'terminal' ? 'terminal' : first.operation.icon} size={15} />
      <span className={styles.label} title={label}>{label}</span>
      {state && <span className={failed ? styles.failure : undefined}>{state}</span>}
      <AppIcon name="chevronRight" size={13} />
    </summary>
    <div className={styles.indent}>
      {multiple ? steps.map(step => <ActionRow key={step.index} steps={[step]} message={message} />)
        : <>
          {first.input?.notice && <p>{first.input.notice}</p>}
          <CommandOutput command={first.command} result={first.result} />
        </>}
    </div>
  </details>
}

function LayoutPreview({ message, onPreviewFile }: Pick<Props, 'message' | 'onPreviewFile'>) {
  const images = message.layoutPreview?.images
  if (!images?.length) return null
  return <details className={styles.action} open>
    <summary><AppIcon name="image" size={15} />已预览 {images.length} 张静态布局图<AppIcon name="chevronRight" size={13} /></summary>
    <div className={styles.indent}>
      {images.map(({ path, src }) => {
        const change = message.fileChanges?.find(file => file.relativePath === path && !file.reverted)
        const image = <img src={src} alt={path + ' 静态布局'} />
        return change && onPreviewFile
          ? <button key={path} type="button" aria-label={'预览 ' + path} onClick={() => onPreviewFile(change)}>{image}</button>
          : <React.Fragment key={path}>{image}</React.Fragment>
      })}
    </div>
  </details>
}

function runningStatus({ activity: { model }, hasText }: Props, rows: Row[]) {
  if (model?.phase?.startsWith('连接重试')) return model.phase
  if (model?.finalizing) return '正在整理结果'
  const latest = rows.at(-1)
  if (latest && 'steps' in latest) {
    const pending = latest.steps.find(step => !step.result)
    if (pending) return '正在' + pending.operation.title
  }
  if (latest && 'searches' in latest) {
    const done = latest.searches.filter(item => item.operation.status !== 'pending').length
    const total = latest.searches.length
    if (done < total) return (latest.reading ? '正在读取网页 ' : '正在搜索网页 ') + done + '/' + total
  }
  if (latest && 'operation' in latest) {
    const { status, label, target } = latest.operation
    if (status === 'note') return label
    if (status === 'pending') return '正在执行 ' + label + (target ? ' ' + target : '')
  }
  if (hasText) return '正在回复'
  if (!rows.length && !model) return '正在准备回复'
  if (model?.phase === '正在准备操作') return model.phase
  return '正在思考'
}

function TaskProgress({ task, duration, expanded }: { task: Task; duration?: number; expanded: boolean }) {
  const labels = {
    pending: '等待执行', running: expanded ? '执行中' : task.steps.at(-1)?.label || '执行中',
    paused: '已暂停', blocked: '执行中断', waiting_for_approval: '等待审批',
    waiting_for_input: '等待补充信息', failed: '执行失败', cancelled: '已取消', completed: '',
  }
  const status = taskOutcome(task) ?? labels[task.status]
  const tone = task.status === 'failed' ? styles.failure : task.status === 'blocked' ? styles.partial : ''
  return <>
    {status && <span role="status" className={`${styles.status} ${tone}`}>{status}</span>}
    {task.status !== 'running' && duration !== undefined && <span>用时 {elapsedLabel(duration)}</span>}
    {!status && duration === undefined && task.steps.length > 0 && <span>过程记录</span>}
  </>
}

function TaskSteps({ task }: { task: Task }) {
  return task.steps.map(step => {
    const detail = step.content && stripPrivateReasoning(step.content)
    const label = <span className={`${styles.label} ${step.type === 'error' ? styles.failure : ''}`} title={step.label}>{step.label}</span>
    if (!detail || (step.type === 'output' && detail === task.result)) {
      return <div key={step.id} className={styles.tool}>{label}</div>
    }
    return <details key={step.id} className={styles.action}>
      <summary>{label}<AppIcon name="chevronRight" size={13} /></summary>
      <pre className={styles.output} tabIndex={0}>{detail}</pre>
    </details>
  })
}

export default function ConversationActivity(props: Props) {
  const { message, activity, duration, onPreviewFile, projectMode } = props
  const task = message.task
  const { model, modelResult, items } = activity
  const streaming = Boolean(message.isStreaming)
  const live = streaming || task?.status === 'running' || task?.status === 'pending'
  const panel = React.useRef<HTMLDetailsElement>(null)
  const [open, setOpen] = useState(false)
  React.useLayoutEffect(() => {
    // Move focus out of the timeline before the finished reply unmounts it.
    if (!live && panel.current?.contains(document.activeElement)) {
      panel.current.querySelector('summary')?.focus({ preventScroll: true })
    }
    setOpen(false)
  }, [live])
  const hasDetails = Boolean(task?.steps.length || items.length)
  const expanded = hasDetails && open
  const inline = !task && !projectMode && items.some(item => !item.run && item.note)
  const visible = inline || streaming || expanded
  const { rows, runs } = React.useMemo(() => groupSteps(visible ? items : [], streaming), [visible, items, streaming])
  const outcome = !streaming && !message.isError && !message.isStopped && modelResult
    ? readCommandResult(modelResult).taskStatus : undefined
  const heading = <>
    {streaming && <span className={styles.status} role="status">{props.awaitingApproval ? '等待你审批' : runningStatus(props, rows)}</span>}
    {outcome === 'partial' && (expanded || !hasDetails) && <span className={styles.partial}>部分完成</span>}
    {task && <TaskProgress task={task} duration={duration} expanded={expanded} />}
    {!task && hasDetails && !streaming && <span>{duration === undefined ? '过程记录' : '用时 ' + elapsedLabel(duration)}</span>}
  </>
  const closeDetails = (event: React.KeyboardEvent<HTMLElement>) => {
    if (event.key !== 'Escape') return
    const current = (event.target as HTMLElement).closest('details[open]')
    if (!current || !event.currentTarget.contains(current)) return
    event.stopPropagation()
    if (current === panel.current) setOpen(false)
    else current.removeAttribute('open')
    current.querySelector('summary')?.focus()
  }
  const renderRow = (row: Row) => {
    if ('note' in row) return <div key={'note-' + row.index} className={styles.note}><StableMarkdown text={row.note} /></div>
    if ('searches' in row) return <SearchGroup key={row.index} searches={row.searches} reading={row.reading} compact={inline} />
    if ('operation' in row) return <ToolRow key={row.index} operation={row.operation} result={row.result} />
    return <React.Fragment key={row.index}>
      <ActionRow steps={row.steps} message={message} />
      {row.index === message.layoutPreview?.index && <LayoutPreview message={message} onPreviewFile={onPreviewFile} />}
    </React.Fragment>
  }
  if (inline) {
    const last = rows.at(-1)
    const busy = last && ('searches' in last && last.searches.some(item => item.operation.status === 'pending')
      || 'operation' in last && ['pending', 'note'].includes(last.operation.status)
      || 'steps' in last && last.steps.some(step => !step.result))
    return <div className={styles.progress} role="group" aria-label="回答过程" onKeyDown={closeDetails}>
      {rows.map(renderRow)}
      {outcome === 'partial' && <span className={styles.partial}>部分完成</span>}
      {streaming && !props.hasText && (!busy || props.awaitingApproval) &&
        <div role="status" className={styles.thinking}>{props.awaitingApproval ? '等待你审批' : runningStatus(props, rows)}</div>}
    </div>
  }
  if (!hasDetails) {
    if (streaming && props.hasText && !props.awaitingApproval && !projectMode) return null
    if (!streaming && outcome !== 'partial' && (!task || (task.status === 'completed' && duration === undefined && !taskOutcome(task)))) return null
    return <div className={styles.heading}>{heading}</div>
  }
  return <details ref={panel} className={styles.activity} open={expanded} aria-label="回答过程" onKeyDown={closeDetails}>
    <summary className={styles.heading} onClick={event => {
      event.preventDefault()
      setOpen(!expanded)
    }}>
      {heading}
      <AppIcon name="chevronRight" size={14} className={styles.toggle} />
    </summary>
    {expanded && <div className={styles.timeline} role="group" aria-label="执行过程">
      {task && <TaskSteps task={task} />}
      {rows.map(renderRow)}
      {projectMode && runs.length > 1 && <div className={styles.index}>
        <ProjectCommandPanel message={message} runs={runs} />
        {!!model?.filesRead && <span>已读 {model.filesRead} 个文件</span>}
        {!!model?.reusedReads && <span>复用 {model.reusedReads} 次</span>}
      </div>}
    </div>}
  </details>
}
