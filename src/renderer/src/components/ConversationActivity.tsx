import React, { useState } from 'react'
import { taskOutcome } from '../taskOutcome'
import type { PreviewTarget } from '../../../shared/preview'
import type { Task } from '../../../preload'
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
  onPreviewFile?: (change: PreviewTarget) => void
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
type OperationEntry = ProjectRun | (Search & { kind: 'search' | 'read' | 'tool' })
type Row = { index: number; batch: OperationEntry[] }
  | { index: number; review: { pages: number; links: number }; file?: string }
  | { index: number; note: string } | { index: number; steps: ProjectRun[] }
  | Search | { index: number; reading: boolean; searches: Search[] }

function groupSteps(items: ActivityItem[], streaming: boolean, compact: boolean) {
  const rows: Row[] = []
  const runs: ProjectRun[] = []
  function appendOperation(item: OperationEntry) {
    const previous = rows.at(-1)
    if (previous && 'batch' in previous) previous.batch.push(item)
    else rows.push({ index: item.index, batch: [item] })
  }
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
        if (compact) {
          appendOperation({ ...item, kind: reading ? 'read' : 'search' })
          continue
        }
        const previous = rows.at(-1)
        if (previous && 'searches' in previous && previous.reading === reading) previous.searches.push(item)
        else rows.push({ index, reading, searches: [item] })
      } else {
        if (compact && item.operation.status !== 'note') appendOperation({ ...item, kind: 'tool' })
        else rows.push(item)
        if (run.toolName === 'generate_pdf' && run.pdfReview) {
          const file = /^PDF 已生成：([^\r\n]+\.pdf)(?=\r?\n|$)/i.exec(run.result ?? '')?.[1]
          rows.push({ index, review: run.pdfReview, file })
        }
      }
      continue
    }
    if (compact && !step.input?.operation && step.phase === 'terminal') {
      appendOperation(step)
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
    return (done ? '已运行 ' : '运行 ') + (run.input?.target || run.command || target)
  }
  if (run.input?.command === 'list_files' && target === '项目根目录') return done ? '已查看工作目录' : '查看工作目录'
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

function operationPending(item: OperationEntry) {
  return 'kind' in item ? item.operation.status === 'pending' : !item.result
}

function operationText(item: OperationEntry) {
  if (!('kind' in item)) return '正在运行 ' + (item.label || item.command || '命令').split('\n')[0]
  if (item.kind === 'tool') return item.operation.label + ' ' + item.operation.target
  if (item.kind === 'search') return '正在搜索 ' + item.operation.target
  try { return '正在查阅 ' + new URL(item.operation.target).hostname.replace(/^www\./, '') }
  catch { return '正在读取网页' }
}

function operationName(item: OperationEntry) {
  if (!('kind' in item)) return '运行命令'
  if (item.kind === 'tool') return item.operation.label
  return item.kind === 'search' ? '搜索网页' : '读取网页'
}

function batchSummary(items: OperationEntry[], streaming: boolean) {
  const totals = new Map<string, number>()
  const failures = new Map<string, number>()
  let cancelled = 0, missing = 0
  const pending: OperationEntry[] = []
  for (const item of items) {
    const state = 'kind' in item ? item.operation.status : item.result?.status
    if (state === 'skipped') continue
    if (state === 'failed') {
      const name = operationName(item)
      failures.set(name, (failures.get(name) ?? 0) + 1)
    }
    if (state === 'cancelled') cancelled++
    if (operationPending(item) && streaming) pending.push(item)
    if (!streaming && (!state || state === 'missing')) missing++
    const name = operationName(item)
    totals.set(name, (totals.get(name) ?? 0) + 1)
  }
  if (pending.length) {
    const active = pending[0]
    const action = operationName(active)
    const total = totals.get(action)!
    const count = pending.filter(item => operationName(item) === action).length
    const verb = action === '计算器' ? '计算' : action === '单位换算' ? '换算单位' : action
    const showCount = total > 1 || ('kind' in active && active.kind !== 'tool')
    const progress = '正在' + verb + (showCount ? ' ' + (total - count) + '/' + total : '')
    return { labels: [progress, ...new Set(pending.map(operationText))], active }
  }
  const labels = [...totals].map(([name, n]) => {
    const failed = failures.get(name) ?? 0
    if (failed === n) return name + '失败' + (n > 1 ? ' ' + n + ' 次' : '')
    if (failed) return '已' + name + ' ' + n + ' 次（' + failed + ' 次失败）'
    if (name === '运行命令') return '已运行 ' + n + ' 条命令'
    if (name === '搜索网页' || name === '读取网页') return '已' + name + ' ' + n + ' 次'
    return name + (n > 1 ? ' ' + n + ' 次' : '')
  })
  const summary = [
    ...labels, cancelled && '已取消', missing && '未记录结果',
  ].filter(Boolean).join(' · ')
  return { labels: [summary || '已跳过重复操作'] }
}

// Only the live, collapsed line changes. The receipt list stays in call order,
// keyboard focus stays on the summary and screen readers hear a stable status.
function OperationGroup({ items, message }: { items: OperationEntry[]; message: Message }) {
  const [expanded, setExpanded] = useState(false)
  const [turn, setTurn] = useState(0)
  const { labels, active } = batchSummary(items, Boolean(message.isStreaming))
  const rotating = !!active && !expanded
  const ref = React.useRef<HTMLDetailsElement>(null)
  React.useEffect(() => {
    setTurn(0)
    if (!rotating) return
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
    const timer = window.setInterval(() => {
      if (document.hidden || motion.matches || document.documentElement.dataset.reduceMotion === 'true'
          || ref.current?.matches(':hover, :focus-within')) return
      setTurn(value => value + 1)
    }, 2200)
    return () => window.clearInterval(timer)
  }, [rotating, active?.index])
  const first = active ?? items[0]
  const icon = !('kind' in first) ? 'terminal' : first.kind === 'read' ? 'globe' : first.kind === 'search' ? 'search' : 'code'
  const label = labels[rotating ? turn % labels.length : 0]
  return <details ref={ref} className={styles.searches} onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary aria-label={labels[0]}>
      <AppIcon name={icon} size={15} />
      <span className={styles.switcher} data-live={rotating || undefined} aria-hidden="true" title={label}>
        <span key={label}>{label}</span>
      </span>
      <AppIcon name="chevronRight" size={13} />
    </summary>
    {expanded && <div className={styles.indent}>
      {items.map(item => !('kind' in item)
        ? <ActionRow key={item.index} steps={[item]} message={message} />
        : item.kind === 'tool'
          ? <ToolRow key={item.index} operation={item.operation} result={item.result} />
          : <WebStep key={item.index} {...item.operation} result={item.result} reading={item.kind === 'read'} />)}
    </div>}
  </details>
}

function ReportPages({ row, message, onPreviewFile }: Pick<Props, 'message' | 'onPreviewFile'> & {
  row: Extract<Row, { review: unknown }>
}) {
  const images = message.pageImages?.[row.index] ?? []
  const { pages, links } = row.review
  const label = '已检查 ' + pages + ' 页 PDF' + (links ? ' · ' + links + ' 个来源链接' : '')
  if (!images.length) return <div className={styles.tool}><AppIcon name="image" size={15} />{label}</div>
  return <details className={styles.action} open>
    <summary><AppIcon name="image" size={15} />{label}<AppIcon name="chevronRight" size={13} /></summary>
    <div className={styles.pages} role="group" aria-label="PDF 页面缩略图">
      {images.map(({ page, src }) => {
        const image = <img src={src} alt={'第 ' + page + ' 页'} />
        return row.file && onPreviewFile
          ? <button type="button" key={page} aria-label={'第 ' + page + ' 页，打开 PDF'} onClick={() => onPreviewFile({ filePath: row.file! })}>{image}</button>
          : <React.Fragment key={page}>{image}</React.Fragment>
      })}
      {images.length < pages && <span>展示 {images.length} 页，共 {pages} 页</span>}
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
  if (model?.phase === '正在准备操作' || model?.phase === '正在编写文件内容') return model.phase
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
  const inline = !task && !projectMode && items.some(item => !item.run && item.note)
  const showProgress = inline && streaming
  const panel = React.useRef<HTMLDetailsElement>(null)
  const [open, setOpen] = useState(false)
  React.useLayoutEffect(() => {
    // Move focus out of the timeline before the finished reply unmounts it.
    if (!live && panel.current?.contains(document.activeElement)) {
      panel.current.querySelector('summary')?.focus({ preventScroll: true })
    }
    setOpen(showProgress)
  }, [live, showProgress])
  const hasDetails = Boolean(task?.steps.length || items.length)
  const expanded = hasDetails && open
  const visible = streaming || expanded
  const { rows, runs } = React.useMemo(() => groupSteps(visible ? items : [], streaming, inline), [visible, items, streaming, inline])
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
    if (!current || !event.currentTarget.contains(current) || (current === panel.current && showProgress)) return
    event.stopPropagation()
    if (current === panel.current) setOpen(false)
    else current.removeAttribute('open')
    current.querySelector('summary')?.focus()
  }
  const renderRow = (row: Row) => {
    if ('note' in row) return <div key={'note-' + row.index} className={styles.note}><StableMarkdown text={row.note} /></div>
    if ('batch' in row) return <OperationGroup key={row.index} items={row.batch} message={message} />
    if ('review' in row) return <ReportPages key={'report-' + row.index} row={row} message={message} onPreviewFile={onPreviewFile} />
    if ('searches' in row) return <SearchGroup key={row.index} searches={row.searches} reading={row.reading} compact={inline} />
    if ('operation' in row) return <ToolRow key={row.index} operation={row.operation} result={row.result} />
    return <React.Fragment key={row.index}>
      <ActionRow steps={row.steps} message={message} />
      {row.index === message.layoutPreview?.index && <LayoutPreview message={message} onPreviewFile={onPreviewFile} />}
    </React.Fragment>
  }
  const last = rows.at(-1)
  const busy = last && ('batch' in last && last.batch.some(operationPending)
    || 'searches' in last && last.searches.some(item => item.operation.status === 'pending')
    || 'operation' in last && ['pending', 'note'].includes(last.operation.status)
    || 'steps' in last && last.steps.some(step => !step.result))
  if (!hasDetails) {
    if (streaming && props.hasText && !props.awaitingApproval && !projectMode) return null
    if (!streaming && outcome !== 'partial' && (!task || (task.status === 'completed' && duration === undefined && !taskOutcome(task)))) return null
    return <div className={styles.heading}>{heading}</div>
  }
  return <details ref={panel} className={styles.activity} open={expanded} aria-label="回答过程" onKeyDown={closeDetails}>
    <summary hidden={showProgress} className={styles.heading} onClick={event => {
      event.preventDefault()
      setOpen(!expanded)
    }}>
      {heading}
      <AppIcon name="chevronRight" size={14} className={styles.toggle} />
    </summary>
    {expanded && <div className={inline ? styles.progress : styles.timeline} role="group" aria-label="执行过程">
      {task && <TaskSteps task={task} />}
      {rows.map(renderRow)}
      {showProgress && !props.hasText && (!busy || props.awaitingApproval) &&
        <div role="status" className={styles.thinking}>{props.awaitingApproval ? '等待你审批' : runningStatus(props, rows)}</div>}
      {projectMode && runs.length > 1 && <div className={styles.index}>
        <ProjectCommandPanel message={message} runs={runs} />
        {!!model?.filesRead && <span>已读 {model.filesRead} 个文件</span>}
        {!!model?.reusedReads && <span>复用 {model.reusedReads} 次</span>}
      </div>}
    </div>}
  </details>
}
