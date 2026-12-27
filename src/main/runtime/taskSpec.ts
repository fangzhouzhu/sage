import type { Task } from '../taskRunner'
import { resolveTaskStrategy } from './taskStrategy'
import { literalAnswer } from './taskRequirements'

export function taskSpec(task: Task) {
  const policy = task.strategy ?? resolveTaskStrategy(task.prompt)
  const state = task._workflow
  const acceptance = {
    ...task.artifactRequirements, minSources: policy.minSources, minHosts: policy.minHosts,
    official: policy.requireOfficialSource, evidence: policy.evidenceRequired,
    json: literalAnswer(task.prompt) === undefined && !task.artifactRequirements?.requireFile &&
      /(?:只|仅)(?:返回|输出|回复)(?:有效的?|纯)?\s*JSON(?:格式)?(?:对象|数组)?(?:[。，,\s]|$)/i.test(task.prompt)
  }
  const phases = ['planning','working','synthesizing','checking','delivering','verifying']
  const index = task.status === 'completed' ? phases.length : Math.max(0,phases.indexOf(state?.phase ?? 'planning'))
  const status = task.status === 'completed' && !task.verification?.passed ? 'partial' : task.status
  return {
    version: 1, goal: task.prompt, constraints: [...policy.guidance,policy.timeScope].filter(Boolean),
    plan: state?.plan ?? '', budget: policy.budget, acceptance, status,
    steps: phases.map((id,i)=>({id,dependsOn:i ? [phases[i-1]] : [],
      status: i===5 && status==='partial' ? status : i<index ? 'done' : i===index ? status : 'waiting'})),
    evidence: (task.evidence ?? []).map(({url,fetchedAt})=>({url,fetchedAt})),
    files: [...task.outputFiles], receipts: Object.keys(state?.receipts ?? {}),
    repairs: state?.repairs ?? 0, attempt: task.attempts?.length ?? 0,
    checks: task.verification?.checks ?? [], retryable: !!task.workflow?.recoverable && !state?.pending?.mutating && task.status!=='completed'
  }
}

export function verifySpec(task: Task) {
  const {acceptance} = taskSpec(task)
  const checks: {ok:boolean;message:string}[] = []
  if (acceptance.json) {
    try {
      const value = JSON.parse(task.result)
      if (/JSON(?:格式)?\s*数组/i.test(task.prompt) && !Array.isArray(value)) throw Error()
      if (/JSON(?:格式)?\s*对象/i.test(task.prompt) && (!value || typeof value!=='object' || Array.isArray(value))) throw Error()
      checks.push({ok:true,message:'JSON 结构有效'})
    } catch { checks.push({ok:false,message:'最终文本不符合要求的 JSON 结构'}) }
  }
  if (task._workflow?.pending) checks.push({ok:false,message:'工具执行结果待核对'})
  if (acceptance.evidence && !task.evidenceIssues?.length) {
    const sources = task.evidence ?? []
    if (new Set(sources.map(x=>x.url)).size < acceptance.minSources ||
        new Set(sources.map(x=>x.host)).size < acceptance.minHosts ||
        (acceptance.official && !sources.some(x=>x.authority==='official-candidate')))
      checks.push({ok:false,message:'未获得所需的独立来源回执'})
  }
  return checks
}
