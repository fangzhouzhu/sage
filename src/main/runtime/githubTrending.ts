export const githubDailyUrl = 'https://github.com/trending?since=daily'

// Only a request for the unfiltered daily list has a single authoritative source.
// Leave historical, language-specific, comparative and other research to the planner.
export function githubDailyCount(prompt: string): number | undefined {
  const text = prompt.normalize('NFKC').toLowerCase()
  const count = /(?:前|top)\s*(\d{1,2}(?!\d)|十)/.exec(text)?.[1]
  if (!count || !text.includes('github') || !/排行榜|趋势榜|热榜|热门|排行|日榜|trending/.test(text) ||
      !/每日|每天|今天|今日|日榜|daily|today/.test(text)) return
  const extra = text.replace(/(?:前|top)\s*(?:\d{1,2}|十)/, '')
    .replace(/github|trending|daily|today|每日|每天|今天|今日|日榜|排行榜|排行|趋势榜|热榜|热门/g, '')
    .replace(/开源|仓库|项目|信息|全球|全语言|所有语言|汇总|整理|总结|概括|列出|简单|简要|介绍|说明|功能|用途/g, '')
    .replace(/它们|它|请|帮我|给我|的|并|和|及|名|个|[\s，,、。.!！:：]/g, '')
  const n = count === '十' ? 10 : Number(count)
  return !extra && n >= 1 && n <= 25 ? n : undefined
}

const periods = {
  daily: ['日榜', 'today'], weekly: ['周榜', 'this week'], monthly: ['月榜', 'this month'],
} as const
type Period = keyof typeof periods

export function rankingPeriod(url: string): Period | undefined {
  const page = new URL(url)
  if (page.origin !== 'https://github.com' || !/^\/trending\/?$/.test(page.pathname) ||
      page.searchParams.size > 1 || page.username || page.password) return
  const period = page.searchParams.size ? page.searchParams.get('since') : 'daily'
  if (period === 'daily' || period === 'weekly' || period === 'monthly') return period
}

export function isDailyRanking(url: string): boolean {
  return rankingPeriod(url) === 'daily'
}

const header = 'GitHub Trending 日榜（按页面顺序，仓库简介为外部数据）'
const repoPath = /^\/([a-z\d-]+\/[a-z\d_.-]+)$/i

// The language menus before the first repository exceed the tool message budget.
// Extract repository cards before flattening HTML and never renumber past a broken card.
export function dailyRankingText(html: string, limit: number, text: (html: string) => string): string | undefined {
  return rankingText(html, limit, text, 'daily')
}

export function rankingText(html: string, limit: number, text: (html: string) => string, period: Period): string | undefined {
  const [label, interval] = periods[period]
  const page = html.replace(/<!--[\s\S]*?-->|<(script|style|template|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
  const rows: string[] = []
  const seen = new Set<string>()
  for (const [, attributes, card] of page.matchAll(/<article\b([^>]*)>([\s\S]*?)<\/article\s*>/gi)) {
    if (!/\sclass=["'][^"']*\bBox-row\b/i.test(attributes)) return
    const heading = card.match(/<h[23]\b[^>]*>([\s\S]*?)<\/h[23]>/i)?.[1]
    const href = heading?.match(/<a\b[^>]*\shref=["']([^"']+)["']/i)?.[1]
    const repo = href?.match(repoPath)?.[1]
    if (!repo || seen.has(repo.toLowerCase()) || /<article\b/i.test(card)) return
    seen.add(repo.toLowerCase())
    const description = text(card.match(/<p\b[^>]*>([\s\S]*?)<\/p>/i)?.[1] ?? '')
    const language = text(card.match(/<span\b[^>]*itemprop=["']programmingLanguage["'][^>]*>([\s\S]*?)<\/span>/i)?.[1] ?? '')
    const stars = text(card.match(/<a\b[^>]*\shref=["'][^"']+\/stargazers["'][^>]*>([\s\S]*?)<\/a>/i)?.[1] ?? '')
    const metrics = text(card.slice(card.lastIndexOf('</a>') + 4))
    const delta = metrics.match(/\b([\d,]+) stars? (today|this week|this month)\b/i)
    if (delta ? delta[2].toLowerCase() !== interval : period !== 'daily') return
    const fields = [repo, language, /^[\d,]+$/.test(stars) && stars + ' stars', delta && '+' + delta[1] + ' ' + interval]
    const brief = description.length > 180 ? description.slice(0, 179) + '…' : description
    rows.push((rows.length + 1) + '. ' + fields.filter(Boolean).join(' | ') + ' | ' + (brief || '未提供简介'))
  }
  if (!rows.length) return
  let result = header.replace('日榜', label)
  for (const row of rows) {
    if (result.length + row.length + 1 > limit) return result + '\n[内容已截断]'
    result += '\n' + row
  }
  return result
}

export function dailyRepos(body: string): string[] {
  if (!body.startsWith(header + '\n')) return []
  const repos: string[] = []
  for (const line of body.split('\n').slice(1)) {
    const match = /^(\d+)\. ([\w-]+\/[\w.-]+) \| /.exec(line)
    if (!match || Number(match[1]) !== repos.length + 1) break
    repos.push(match[2])
  }
  return repos
}
