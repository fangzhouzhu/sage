import { resolveArtifactRequirements } from '../../shared/artifactRequirements'
import { checkTaskText, literalAnswer } from './taskRequirements'
import { collectTaskEvidence, describeTaskStrategy, evaluateTaskEvidence, resolveTaskStrategy, type TaskEvidence } from './taskStrategy'

// These checks enrich one normal chat turn. They never create a task, choose a
// model, grant tools, or treat a path in model prose as a successful write.
export function chatDeliverables(prompt: string) {
  if (literalAnswer(prompt) !== undefined || /^(?:请问|如何|怎么|能否)|[?？]\s*$/.test(prompt.trim()))
    return { files: { requireFile: false, formats: [] as string[] }, research: false }
  const files = resolveArtifactRequirements(prompt.replace(/文件夹/g, '目录'))
  // An inline Markdown, JSON or CSV answer does not imply permission to write.
  if (!/文件|附件|保存|写入|导出|下载|另存|\bfile\b/i.test(prompt)) {
    files.formats = files.formats.filter(f => !['json', 'md', 'csv'].includes(f))
    files.requireFile = files.formats.length > 0
  }
  const offline = /(?:不要|无需|不用|禁止|不得|不必|不允许|不)\s*(?:联网|上网|搜索|检索|调研)|仅根据|仅使用|只根据|只使用|离线|offline|no web/i.test(prompt)
  const research = !offline && /调研|调查|查证|核实|搜索|检索|联网|收集|搜集|研究(?!报告)|research/i.test(prompt) &&
    (files.requireFile || /报告|对比|比较|汇总|整理|表格|附上来源|注明来源|列出来源|research report/i.test(prompt))
  return { files, research }
}

export function planChatDelivery(prompt: string, allowTools: boolean) {
  const { files, research } = allowTools ? chatDeliverables(prompt) :
    { files: { requireFile: false, formats: [] as string[] }, research: false }
  const strict = checkTaskText(prompt, '').length > 0
  if (!files.requireFile && !research && !strict) return
  // The slide engine already checks the sources of the deck, not its short chat summary.
  const strategy = research && !(files.formats.length === 1 && files.formats[0] === 'pptx') ? resolveTaskStrategy(prompt, new Date(), [], 'research') : undefined
  const evidence: TaskEvidence[] = []
  const outputFiles = new Set<string>()
  const instruction = [
    strategy && describeTaskStrategy(strategy),
    strategy && '先确定范围与待核实的问题，收集至少 ' + strategy.minSources + ' 个原文来源，再对照资料整理结论。缺乏依据时说明缺口。',
    files.requireFile && '先整理内容，再用获准的工具交付' + (files.formats.join('、') || '所需') + '文件。仅依据本轮成功回执报告文件路径。若与用户要求的目录不同，明确说明实际位置和未完成的部分。不要重复写入。',
  ].filter(Boolean).join('\n')
  return {
    instruction, strategy, strict,
    missingSources: () => strategy ? evaluateTaskEvidence(strategy, evidence) : [],
    async receipt(name: string, result: string) {
      if (name === 'fetch_url' && strategy) {
        const source = collectTaskEvidence(result, strategy)
        if (source) evidence.push(source)
      }
      if (files.requireFile) {
        const { artifactPathFromToolResult } = await import('./artifactValidation')
        const path = artifactPathFromToolResult(name, result)
        if (path) outputFiles.add(path)
      }
    },
    async finish(draft: string, repair: (draft: string, issues: string[]) => Promise<string>, signal?: AbortSignal) {
      signal?.throwIfAborted()
      const issuesFor = (text: string) => [
        ...checkTaskText(prompt, text).filter(c => !c.ok).map(c => c.message),
        ...(strategy ? evaluateTaskEvidence(strategy, evidence, text) : []),
      ]
      let text = draft
      let issues = issuesFor(text)
      // Only correct text against receipts already obtained. Never retry an
      // external action, invent missing evidence, or re-run the original turn.
      const canCorrectCitations = strategy && evidence.length > 0 && !evaluateTaskEvidence(strategy, evidence).length
      if (issues.length && (strict || canCorrectCitations)) {
        let corrected = ''
        try { corrected = await repair(text, issues) }
        catch {
          signal?.throwIfAborted()
          issues.push('自动修正失败，已保留原始核对结果')
        }
        signal?.throwIfAborted()
        if (corrected.trim()) {
          const next = issuesFor(corrected)
          if (next.length < issues.length) { text = corrected; issues = next }
        }
      }
      if (files.requireFile) {
        const { verifyTaskArtifacts } = await import('./artifactValidation')
        const report = await verifyTaskArtifacts({ prompt, result: text, outputFiles: [...outputFiles], artifactRequirements: files }, signal)
        const failures = report.checks.filter(c => !c.ok).map(c => c.message)
        // Never present an unverified claim of file delivery as success.
        if (failures.length) return '文件验收未通过。' + [...new Set([...failures, ...issues])].join('。')
      }
      if (issues.length) return '尚未通过核对。' + issues.join('。') + (text ? '\n\n以下是未核实的草稿。\n\n' + text : '')
      return text
    },
    sources: evidence,
  }
}

export type ChatDelivery = NonNullable<ReturnType<typeof planChatDelivery>>
