import type { Plan } from '../../shared/automation'

const days = '日一二三四五六'
const digits = '零一二三四五六七八九'

function parseNumber(text: string) {
  if (/^\d+$/.test(text)) return Number(text)
  if (!/^[零一二三四五六七八九十两]+$/.test(text)) return NaN
  const value = text.replace('两', '二')
  if (value.length === 1 && value !== '十') return digits.indexOf(value)
  const parts = /^([一二三四五]?)十([一二三四五六七八九]?)$/.exec(value)
  if (parts) return (digits.indexOf(parts[1]) || 1) * 10 + digits.indexOf(parts[2])
  return /^零[一二三四五六七八九]$/.test(value) ? digits.indexOf(value[1]) : NaN
}

// Match an instruction at the beginning of a typed message, never quoted
// examples, model output, or an arbitrary time mentioned in ordinary prose.
export function parseScheduleRequest(text: string): Plan | undefined {
  const request = text.trim().replace(/^(?:请|麻烦)?(?:帮我|替我|给我)?(?:创建|添加|设置|新建|安排)?(?:一个)?(?:定时任务|定时计划)?[，,：:\s]*/, '')
  const match = /^(每天|每日|每周[一二三四五六日天]|每星期[一二三四五六日天]|每小时)\s*(?:在\s*)?([\s\S]+)$/.exec(request)
  if (!match || /[吗么][？?。！!]*$|[？?]$/.test(request)) return
  const [, period, rest] = match
  const frequency = period === '每小时' ? 'hourly' : /^每[周星]/.test(period) ? 'weekly' : 'daily'
  const weekday = frequency === 'weekly' ? days.indexOf(period.slice(-1).replace('天', '日')) : 1
  let hour = 0
  let minute = 0
  let body = rest
  if (frequency === 'hourly') {
    const at = /^(整点|(\d{1,2})分(?!钟))/.exec(rest)
    if (at) {
      minute = Number(at[2] ?? 0)
      body = rest.slice(at[0].length)
    } else if (/^\d/.test(rest)) return
  } else {
    const at = /^(凌晨|早上|早晨|上午|中午|下午|晚上|晚间)?\s*(\d{1,2}|[零一二三四五六七八九十两]{1,3})\s*(?:[:：](\d{2})|[点时](半|整|(?:\d{1,2}|[零一二三四五六七八九十两]{1,3})分?)?)/.exec(rest)
    if (!at) return
    const [, phase, h, mm, m] = at
    hour = parseNumber(h)
    minute = m === '半' ? 30 : parseNumber(mm ?? (m && m !== '整' ? m.replace(/分$/, '') : '0'))
    if (phase && (hour > 12 || (hour === 0 && phase !== '凌晨'))) return
    if (phase === '中午' && hour >= 3 && hour <= 10) return
    if (phase && /下午|晚上|晚间/.test(phase) && hour < 12) hour += 12
    if (phase === '中午' && hour < 3) hour += 12
    if ((phase === '凌晨' || phase === '晚上') && hour === 12) hour = 0
    body = rest.slice(at[0].length)
  }
  if (!(hour >= 0 && hour < 24 && minute >= 0 && minute < 60)) return
  // Plain statements about a daily routine should still reach the chat model.
  const explicit = /^(?:请|麻烦|帮我|替我|给我|创建|添加|设置|新建|安排|定时)/.test(text.trim()) ||
    /^[\s，,：:、]*(?:请|帮我|替我|给我|为我)/.test(body)
  const prompt = body.replace(/^[\s，,：:、]+/, '').replace(/^(?:请)?(?:帮我|替我|给我|为我)?\s*/, '')
    .replace(/[，,。；;\s]+(?:后续)?(?:执行)?结果(?:就)?(?:发送|发|回发)到(?:当前|本|这个)(?:对话|会话|聊天)(?:中|里)?[。！!]?$/, '').trim()
  if (!prompt || prompt.length > 12000 || /^(?:[0-9:：]|和|或|到|至|前|后|左右|以后|之前|之后|不要|别|取消|暂停|停止|为什么|怎么|如何|是否|能否|是|有[没什]|我[会要在])/.test(prompt)) return
  if (!explicit && !/^(?:自动|定时)?(?:汇总|整理|提醒|总结|检查|查询|搜索|搜集|收集|发送|推送|生成|统计|分析|获取|监测|监控|跟踪|更新|执行|运行|备份|报告|通知|抓取|签到|打开|提供|播报|查找|查看)/.test(prompt)) return
  const time = [hour, minute].map(value => String(value).padStart(2, '0')).join(':')
  return { frequency, time, weekday, prompt, name: Array.from(prompt.replace(/\s+/g, ' ')).slice(0, 40).join('') }
}

export function scheduleTime(plan: Plan) {
  if (plan.frequency === 'hourly') return '每小时 ' + plan.time.slice(3) + ' 分'
  return (plan.frequency === 'daily' ? '每天' : '每周' + days[plan.weekday]) + ' ' + plan.time
}
