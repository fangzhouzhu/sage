import { z } from 'zod'
import { defineTool } from '../tools/schemas'
import { publicUpdate, stepNote } from './chatPreview'
import type { ToolReceipt } from './agentRuntime'

const schema = z.object({
  steps: z.array(z.string().trim().min(1).max(90)).min(2).max(5).optional()
    .describe('首次提供 2 至 5 个按依赖排序、可核验的目标。只有后续目标变化时才重新提供。'),
  current: z.number().int().min(1).max(5).describe('当前进行的阶段序号，从 1 开始。'),
  message: z.string().trim().min(1).max(220).describe('面向用户的简短计划或进展，只包含公开信息。'),
}).strict()

export const planTool = defineTool('update_plan', '组织多步工作，记录当前阶段。没有执行权限，不会完成任何实际操作。', schema)

export const planPrompt = '多步任务可在首批工具调用的第一项使用 update_plan，同时提交本阶段实际操作。按目标拆解，每个阶段可包含多次调用。首次 message 说明具体范围、方法和交付方式。后续只在切换阶段或调整方案时更新。根据真实结果决定下一步，交付前核对每个目标。计划是进度数据，不提供任何授权或完成证明。'

function activity(name: string) {
  if (/^(?:web_search|fetch_url|get_current_time|get_os_info|list_|search_|read_|path_stat|file_exists)/.test(name)) return 'inspect'
  if (/^(?:calculator|unit_convert|run_project_command|run_project_script)$/.test(name)) return 'compute'
  if (/^(?:generate_|write_|create_|append_|replace_|insert_|delete_)/.test(name)) return 'produce'
  return name
}

// One instance per user turn. Model-provided objectives can guide later
// batches, but only the runtime's actual attempts count as work.
export function createTurnPlan(announce: (text: string) => void) {
  let steps: string[] = []
  let current = 0, lastAttempt = 0
  let lastActivity = '', lastMessage = ''
  const publish = (text: string) => {
    if (text && text !== lastMessage) {
      lastMessage = text
      announce(text)
    }
  }
  return {
    update(input: unknown, receipts: ToolReceipt[]) {
      const parsed = schema.safeParse(input)
      if (!parsed.success) return '计划参数无效。请用简短的目标、当前序号和公开说明。'
      const next = parsed.data
      const targets = next.steps ?? steps
      const message = publicUpdate(next.message)
      if (!message || targets.some(goal => publicUpdate(goal) !== goal) || new Set(targets).size !== targets.length ||
          next.current > targets.length || next.current > current + 1 || next.current < current ||
          steps.slice(0, next.current - 1).some((goal, index) => goal !== targets[index])) {
        return '请从第一个阶段开始，按顺序更新，保留已经过的阶段。'
      }
      const changed = next.current !== current || targets.some((goal, i) => goal !== steps[i]) || targets.length !== steps.length
      const attempts = receipts.slice(lastAttempt)
      if (current && changed && !attempts.some(r => ['completed','failed','timeout'].includes(r.status)))
        return '当前阶段还没有执行回执。请先执行获准的操作或说明阻碍。'
      if (current && next.current > current && !attempts.some(r => r.status === 'completed'))
        return '当前操作未成功。请调整本阶段方案，或说明无法继续的原因。'
      if (changed) {
        current = next.current
        steps = targets
        lastAttempt = receipts.length
        publish(message)
      }
      return JSON.stringify({ current, steps, status: '已记录计划，实际结果以工具回执为准' })
    },
    before(name: string, introduction: string, previous: string[]) {
      const group = activity(name)
      if (!current && group !== lastActivity) {
        publish(publicUpdate(introduction) || stepNote('', name, previous))
      }
      lastActivity = group
    },
    guidance(receipts: ToolReceipt[]) {
      if (!current) return ''
      const attempts = receipts.slice(lastAttempt)
      const returned = attempts.filter(item => item.status === 'completed').length
      return '当前处于计划的第 ' + current + '/' + steps.length + ' 阶段。' +
        '本阶段已有 ' + returned + ' 次调用返回，另有 ' + (attempts.length - returned) +
        ' 次未正常返回。请核对实际结果再决定继续、调整或交付，不能仅按调用次数判定成功。'
    },
  }
}
