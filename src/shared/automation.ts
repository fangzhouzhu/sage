import type { ConversationModel } from './conversationModel'

export type Frequency = 'hourly' | 'daily' | 'weekly'
export type Watch = { status:'completed'|'failed'|'blocked'; limit:number; notify:'panel'|'desktop' }
export type Plan = { watch?:Watch; missedPolicy?: 'skip' | 'once'; modelSelection?: ConversationModel; name: string; prompt: string; frequency: Frequency; time: string; weekday: number }
export type Schedule = Plan & {
  conversationId?: string
  id: string; enabled: boolean; next: number; lastTask?: string; issue?: string
  cursor?:number; hits?:number; recent?:string[]; matched?:string; matchedAt?:number
  lastSlot?: number; checkedAt?: number
}
export type ScheduleChange =
  | { action: 'save'; plan: Plan; id?: string; conversationId?: string }
  | { action: 'toggle' | 'delete' | 'run'; id: string }

export function nextOccurrence(plan: Pick<Plan, "time" | "frequency" | "weekday">, after: number): number {
  const [hour, minute] = plan.time.split(':').map(Number)
  const date = new Date(after)
  date.setMinutes(minute, 0, 0)
  if (plan.frequency === 'hourly') {
    if (+date <= after) date.setHours(date.getHours() + 1)
    return +date
  }
  date.setHours(hour)
  if (plan.frequency === 'weekly') date.setDate(date.getDate() + (plan.weekday - date.getDay() + 7) % 7)
  if (+date <= after) date.setDate(date.getDate() + (plan.frequency === 'weekly' ? 7 : 1))
  return +date
}

export type OutputRevision={version?:string;action:'read'|'save'|'export';base?:string;field?:number;text?:string}
export type OutputPreview = { format: 'text' | 'image' | 'diff'; content: string
  document?:{version:string;versions:string[];hash:string;fields:string[];difference:string;label:string;notice?:string;thumbnail?:string}
}
export type Output = {
  kind: 'task' | 'project' | 'image' | 'file'
  title: string; source: string; updated: number; path?: string; taskId?: string
  conversationId?: string; messageId?: string; changeId?: string; attachmentId?: string
}
