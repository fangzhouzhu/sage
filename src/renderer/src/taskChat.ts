import type { Task } from '../../preload'
import type { Conversation, Message } from './types/conversation'

export const scheduleChatId = (scheduleId: string) => 'schedule-' + scheduleId
export const taskChatId = (taskId: string) => 'task-' + taskId
export const runChatId = (task: Task) => task.scheduleId
  ? task.scheduleConversationId ?? scheduleChatId(task.scheduleId)
  : task.conversationId ?? taskChatId(task.id)

export const hasBoundChat = (task: Task) => task.scheduleId
  ? Boolean(task.scheduleConversationId)
  : runChatId(task) !== taskChatId(task.id)

// A deleted chat stays deleted. Explicitly opening a surviving run can create
// a new thread containing just that task, and later updates follow it.
export function routeTask(task: Task, chats: ReadonlySet<string>, open = false): Task {
  if (!hasBoundChat(task) || chats.has(runChatId(task))) return task
  const detached = { ...task, conversationId: undefined, scheduleConversationId: undefined }
  return open || chats.has(runChatId(detached)) ? detached : task
}

export const isTaskPrompt = (message: Message) =>
  message.role === 'user' && message.id.startsWith('task-prompt-')
export const isSchedulePrompt = (message: Message) =>
  message.role === 'user' && message.id.startsWith('schedule-prompt-')

// A run is one turn, including progress updates and retries of that task.
// Merge against the live messages so ordinary follow-ups and bookmarks survive.
export function mergeTaskRuns(
  current: Conversation | undefined, chatId: string, title: string, tasks: Task[],
): Conversation | undefined {
  if (current && current.id !== chatId) return current
  const byId = new Map<string, Task>()
  for (const task of tasks) {
    if (runChatId(task) !== chatId || (!current && hasBoundChat(task))) continue
    if (task.updatedAt >= (byId.get(task.id)?.updatedAt ?? 0)) byId.set(task.id, task)
  }
  const runs = [...byId.values()].sort((a, b) => a.createdAt - b.createdAt)
  if (!runs.length) return current
  const messages = current?.messages.slice() ?? []
  const positions = new Map<string, number>()
  messages.forEach((message, index) => {
    if (message.role === 'assistant' && message.task) positions.set(message.task.id, index)
  })
  const additions: Message[] = []
  let updatedAt = current?.updatedAt ?? 0
  let changed = false
  for (const task of runs) {
    const prefix = task.scheduleId ? 'schedule-' : 'task-'
    const position = positions.get(task.id)
    const previous = position === undefined ? undefined : messages[position]
    const saved = previous?.task
    if (saved && (saved.updatedAt > task.updatedAt || (saved.updatedAt === task.updatedAt &&
      JSON.stringify(saved) === JSON.stringify(task)))) continue

    const reply: Message = {
      ...previous, id: previous?.id ?? prefix + 'result-' + task.id, role: 'assistant',
      task, answerView: task.answerView ?? previous?.answerView,
      createdAt: task.updatedAt, content: getTaskMessageContent(task),
      modelInfo: previous?.modelInfo ?? { model: 'Task Runner', scene: task.scheduleId ? '定时任务' : '历史任务' },
    }
    const prompt: Message = {
      id: prefix + 'prompt-' + task.id, role: 'user', createdAt: task.createdAt, content: task.prompt,
    }
    if (position === undefined) {
      additions.push(prompt, reply)
    } else {
      messages[position] = reply
      if (messages[position - 1]?.id === prompt.id && saved?.prompt !== task.prompt) messages[position - 1] = prompt
    }
    updatedAt = Math.max(updatedAt, task.updatedAt)
    changed = true
  }
  if (!changed) return current
  // Historical imports may predate a user's follow-up or the first live run.
  const merged: Message[] = []
  let index = 0
  for (const message of messages) {
    if (message.role === 'user' && message.createdAt !== undefined) {
      while (index < additions.length && additions[index].createdAt! < message.createdAt) {
        merged.push(additions[index], additions[index + 1])
        index += 2
      }
    }
    merged.push(message)
  }
  return {
    id: chatId, title, agentProfileId: runs[0].agentProfileId ?? null, createdAt: runs[0].createdAt,
    modelSelection: runs[0].modelSelection,
    ...current, messages: merged.concat(additions.slice(index)), loaded: true, updatedAt,
  }
}

function getTaskErrorSummary(task: Task): string {
  const latestError = [...task.steps].reverse().find((step) => step.type === 'error')
  return latestError?.content?.trim() || '任务执行失败，请查看步骤详情。'
}

export function getTaskMessageContent(task: Task): string {
  if (task.result.trim()) return task.result

  if (task.status === 'completed') {
    return task.outputFiles.length > 0
      ? '任务已完成，生成的文件可在下方打开。'
      : '任务已完成。'
  }

  if (task.status === 'failed') return `任务失败：${getTaskErrorSummary(task)}`
  if (task.status === 'cancelled') return '任务已取消，历史步骤已保留。'
  if (!task.scheduleId && ['paused', 'blocked', 'waiting_for_input'].includes(task.status))
    return '这是旧版任务记录。可将要求带入输入框，在当前对话中继续。'
  if (task.status === 'paused') return '任务已暂停，可继续执行。'
  if (task.status === 'blocked') return '任务已中断，请查看原因后继续处理。'
  if (task.status === 'waiting_for_approval' || task.status === 'waiting_for_input') {
    return task.inputRequest || '请处理后继续。'
  }

  return ''
}
