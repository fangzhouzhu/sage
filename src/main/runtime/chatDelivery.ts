import path from 'node:path'
import { stripPrivateReasoning } from '../../shared/assistantText'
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
    (files.requireFile || /(?:调研|调查|research).{0,30}(?:最近|最新|近期|热门|周榜|recent)|报告|对比|比较|汇总|整理|表格|附上来源|注明来源|列出来源|research report/i.test(prompt))
  return { files, research }
}

type PdfReport = { title: string; content: string }

// Count unique pages actually read, not search hits, repeated calls, or the
// number of events selected by the author of the report.
function sourceSummary(sources: TaskEvidence[], includeTable: boolean) {
  if (!sources.length) return ''
  const counts = new Map<string, number>()
  for (const { host } of sources) {
    const name = host.replace(/[^\w.:-]/g, '').slice(0, 64)
    if (name) counts.set(name, (counts.get(name) ?? 0) + 1)
  }
  const rows = [...counts].sort((a,b) => b[1] - a[1])
  if (!rows.length) return ''
  const top = rows.slice(0, 4)
  if (!includeTable || rows.length < 3) {
    const names = top.map(([name]) => name).join('、')
    return '本次查阅了 ' + names + (rows.length > 4 ? ' 等网站' : '') + ' 的 ' + sources.length + ' 篇原文。'
  }
  if (rows.length > 4) top.push(['其他来源', rows.slice(4).reduce((sum, [, n]) => sum + n, 0)])
  return ['| 查阅来源 | 原文数量 |', '| :--- | ---: |', ...top.map(([name, n]) => '| ' + name + ' | ' + n + ' 篇 |')].join('\n')
}

// Delivery facts come from the verified file. Keep only a short scope or
// aggregate table from the model, never a duplicate report or a path claim.
function pdfSummary(draft: string, reports: Map<string, PdfReport>, pages: number, sources: TaskEvidence[], desktop?: string, verified = true) {
  const [report] = reports.values()
  const saved = desktop && [...reports.keys()].every(file => path.relative(desktop, path.dirname(file)) === '')
  const label = reports.size === 1 ? pages + ' 页 PDF 报告' : reports.size + ' 份 PDF 报告'
  const heading = '**' + label + (saved ? '已保存到桌面。' : '已生成。') + '**'
  const summary = stripPrivateReasoning(draft).trim()
    // Remove a repeated delivery acknowledgement without losing the scope
    // or a limitation following it in the same sentence.
    .replace(/^(?:已完成(?:联网)?(?:调研|研究|分析|检索)?(?:并|，)?|已)(?:保存|生成|写入|导出)了?\s*(?:\d+\s*页)?\s*(?:中文)?\s*PDF\s*(?:报告|简报|文件|文档)?\s*[，,。！!]\s*/i, '')
    .replace(/^.{0,90}已(?:保存|生成|写入|导出)[^。\n]*[。.]\s*\n\s*/, '')
    .split(/\n\s*(?:#{1,6}\s|[-*+]\s|\d+[.、)]|\x60{3})/, 1)[0].trim()
  const compact = summary.length <= 240 && summary.split('\n').length <= 10 &&
    !/https?:|file:|[a-z]:[\\/]|\.pdf\b|\d+\s*页|已(?:保存|生成|写入|导出)|桌面|^\s*(?:#{1,6}\s|[-*+]\s|\d+[.、)]|\x60{3}|root\s*=)/im.test(summary)
  const title = report.title.replace(/\s+/g, ' ').slice(0, 80).replace(/[\[\]*`<>]/g, '')
  // If the final model turn only repeats a path, use a short introductory
  // finding from the accepted report. Never extract a list, code or a link.
  const lead = verified && reports.size === 1 && !(compact && summary)
    ? stripPrivateReasoning(report.content).split(/^(?: {4}|\t| *\x60{3}| *~{3}| *[|>]| *[-+*]\s| *\d+[.、)]\s)/m, 1)[0].trim().split(/\r?\n/, 6)
      .map(line => line.trim().replace(/\*\*/g, ''))
      .find(line => line.length >= 15 && line.length <= 160 && /^[\p{L}\p{N}]/u.test(line) &&
        /[。！？.!?]$/.test(line) && !/^\d+[.、)]|[|<>\[\]\x60*\\]|https?:|file:|\.pdf\b|已(?:保存|生成|写入|导出)/i.test(line))
    : undefined
  const overview = compact && summary ? summary : lead || (reports.size === 1 && title ? '报告主题为《' + title + '》。' : '')
  const location = desktop && !saved ? '未按要求保存到桌面。可从文件菜单查看实际位置。' : ''
  const coverage = sourceSummary(sources, !overview.includes('|'))
  return [heading, overview, coverage, location].filter(Boolean).join('\n\n')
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
  const pdfOnly = !strict && files.formats.length === 1 && files.formats[0] === 'pdf' &&
    !/(?:聊天|对话|回复|回答)(?:中|里)?.{0,12}(?:全文|完整|逐条|详细|全部列出)/.test(prompt)
  const reports = new Map<string, PdfReport>()
  const instruction = [
    strategy && describeTaskStrategy(strategy),
    strategy && '先确定范围与待核实的问题，收集至少 ' + strategy.minSources + ' 个原文来源，再对照资料整理结论。缺乏依据时说明缺口。',
    strategy && '若已知公开原文入口，首轮直接并行读取，缺少的资料再检索。按需去重、比较和交叉核对。统一时间、单位和统计口径。区分事实、推断和待核实信息，不把搜索摘要或抓取时间当作原文证据。',
    files.requireFile && '先整理内容，再用获准的工具交付' + (files.formats.join('、') || '所需') + '文件。仅依据本轮成功回执报告文件路径。若与用户要求的目录不同，明确说明实际位置和未完成的部分。不要重复写入。',
    pdfOnly && '本轮主要交付物是 PDF。用 generate_pdf 将完整分析、逐条说明、表格和所需的原文链接写入报告正文。进度只说当前阶段，不逐条播报。交付后聊天只写一到两句，直接从报告的核心发现或建议开始，按需说明时间、数量或比较范围。不要用“已完成”“已生成”开头，不要加标题。应用会根据已读取原文汇总查阅来源，不要自行列出来源表。文件状态和位置由应用展示，不要重复路径、链接、报告正文或页数。保留重要限制。',
  ].filter(Boolean).join('\n')
  return {
    instruction, strategy, strict, pdfOnly,
    get hasPdf() { return reports.size > 0 },
    missingSources: () => strategy ? evaluateTaskEvidence(strategy, evidence) : [],
    async receipt(name: string, result: string, args?: unknown) {
      if (name === 'fetch_url' && strategy) {
        const source = collectTaskEvidence(result, strategy)
        if (source) {
          const index = evidence.findIndex(entry => entry.url === source.url)
          if (index < 0) evidence.push(source)
          else evidence[index] = source
        }
      }
      if (files.requireFile) {
        const { artifactPathFromToolResult } = await import('./artifactValidation')
        const file = artifactPathFromToolResult(name, result)
        if (file) {
          outputFiles.add(file)
          const input = args as Partial<PdfReport> | undefined
          if (pdfOnly && name === 'generate_pdf' && typeof input?.content === 'string') {
            reports.set(file, { title: input.title ?? '', content: input.content })
          }
        }
      }
    },
    async finish(draft: string, repair: (draft: string, issues: string[]) => Promise<string>, signal?: AbortSignal) {
      signal?.throwIfAborted()
      // Check citations in the actual Markdown passed to the successful
      // PDF tool. Repairing a chat summary cannot change a file on disk.
      const reportIssues = strategy && reports.size
        ? [...reports.values()].flatMap(pdf => evaluateTaskEvidence(strategy, evidence, pdf.content)) : []
      const issuesFor = (text: string) => [
        ...checkTaskText(prompt, text).filter(c => !c.ok).map(c => c.message),
        ...(reports.size ? reportIssues : strategy ? evaluateTaskEvidence(strategy, evidence, text) : []),
      ]
      let text = draft
      let issues = issuesFor(text)
      // Only correct text against receipts already obtained. Never retry an
      // external action, invent missing evidence, or re-run the original turn.
      const canCorrectCitations = !pdfOnly && strategy && evidence.length > 0 && !evaluateTaskEvidence(strategy, evidence).length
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
        if (reports.size) {
          const pages = report.checks.reduce((sum, check) =>
            sum + (check.path && reports.has(check.path) ? check.pages ?? 0 : 0), 0)
          const desktop = /桌面|\bdesktop\b/i.test(prompt) ? (await import('electron')).app.getPath('desktop') : undefined
          const summary = pdfSummary(issues.length ? '' : text, reports, pages, evidence, desktop, !issues.length)
          return issues.length ? summary + '\n\n报告来源尚未通过核对。' + issues[0].slice(0, 160) : summary
        }
      }
      if (issues.length) return '尚未通过核对。' + issues.join('。') + (text ? '\n\n以下是未核实的草稿。\n\n' + text : '')
      return text
    },
    sources: evidence,
  }
}

export type ChatDelivery = NonNullable<ReturnType<typeof planChatDelivery>>
