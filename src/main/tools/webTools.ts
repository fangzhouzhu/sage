import { tool, type RegisteredTool } from "./registeredTool";
import { toolSchemas } from './schemas';
import { currentToolSignal, fetchWithToolSignal as fetch } from '../runtime/toolContext';
import { dailyRankingText, isDailyRanking } from '../runtime/githubTrending';
import { extractReportImages } from '../runtime/reportImages';
import { requestReportImage } from '../runtime/reportImageRequest';

function normalizeText(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function stripHtml(text: string): string {
  return normalizeText(
    text
      .replace(/<(script|style|noscript|svg|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<[^>]+>/g, " ")
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">"),
  );
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ");
}

function stripCdata(text: string): string {
  return text.replace(/^<!\[CDATA\[|\]\]>$/g, "");
}

function enhanceSearchQuery(query: string): string {
  const normalized = query.trim();
  if (/(今年|最近|最新|目前|当前|现在)/.test(normalized) && !/20\d{2}/.test(normalized)) return `${normalized} ${new Date().getFullYear()}年`;
  return normalized;
}
/** Reject wholly unrelated provider results without hard-coding industries or source sites. */
export function filterRelevantSearchResults(result: string, query: string): string {
  const terms = new Set<string>();
  // Operators constrain the search, but their names aren't evidence of relevance.
  const keywords = query.replace(/(?:^|\s)(?:site|before|after):\S+/gi, ' ');
  for (const word of keywords.toLowerCase().match(/[a-z]{3,}/g) ?? []) if (!['the', 'and', 'for', 'site', 'com', 'www', 'http', 'https'].includes(word)) terms.add(word);
  const topic = keywords.replace(/\d{4}年?|\d{1,2}[月日号]|近[一二两三四五六七八九十\d]+个?月|中国|国内|全国|最近|近期|最新|目前|当前|现在|今年|信息|查询|情况|相关|什么|怎么|发布|新品|整理|收集|参数和图片/g, ' ');
  for (const word of topic.match(/[\u4e00-\u9fff]{2,}/g) ?? []) for (let index = 0; index < word.length - 1; index++) {
    const term = word.slice(index, index + 2);
    terms.add(term);
  }
  const blocks = result.split(/\n\n(?=\d+\.)/);
  const sites = [...query.matchAll(/(?:^|\s)site:(?:https?:\/\/)?([\w.-]+)/gi)].map(m => m[1].toLowerCase());
  const seen = new Set<string>();
  const entries = blocks.slice(1).filter(block => {
    const [title, link, ...snippet] = block.split('\n');
    let url: URL;
    try { url = new URL(link); } catch { return false; }
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || seen.has(url.href)) return false;
    if (sites.length && !sites.some(host => url.hostname === host || url.hostname.endsWith('.' + host))) return false;
    const lower = [title, ...snippet].join(' ').toLowerCase();
    if (terms.size && ![...terms].some(term => lower.includes(term))) return false;
    seen.add(url.href);
    return true;
  });
  if (!entries.length) throw new Error('搜索结果与关键词不符，未作为事实依据返回');
  return [blocks[0], ...entries].join('\n\n');
}

async function searchWithDuckDuckGo(
  query: string,
  limit: number,
  signal: AbortSignal,
): Promise<string> {
  const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
  const res = await fetch(url, {
    headers: {
      "user-agent": "Mozilla/5.0",
      "accept-language": "zh-CN,zh;q=0.9,en;q=0.8",
    },
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
  });

  if (!res.ok) {
    throw new Error(`DuckDuckGo HTTP ${res.status}`);
  }

  const html = await res.text();
  const matches = [
    ...html.matchAll(
      /<a\b(?=[^>]*\sclass=["'][^"']*\bresult__a\b)[^>]*\shref=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi,
    ),
  ];

  if (matches.length === 0) {
    throw new Error("DuckDuckGo 未返回可解析结果");
  }

  const results = matches.slice(0, limit).map((match, index) => {
    const rawUrl = decodeHtmlEntities(match[1]);
    const title = stripHtml(match[2]);
    const decodedUrl = (() => {
      try {
        const parsed = new URL(rawUrl, "https://html.duckduckgo.com");
        return parsed.searchParams.get("uddg") || parsed.href;
      } catch {
        return rawUrl;
      }
    })();

    return `${index + 1}. ${title}\n${decodedUrl}`;
  });

  return `搜索关键词: ${query}\n\n${results.join("\n\n")}`;
}

async function searchWithBing(query: string, limit: number, signal: AbortSignal): Promise<string> {
  const url = `https://www.bing.com/search?format=rss&q=${encodeURIComponent(query)}`;
  const res = await fetch(url, {
    headers: {
      "user-agent": "Mozilla/5.0",
      "accept-language": "zh-CN,zh;q=0.9,en;q=0.8",
    },
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
  });

  if (!res.ok) {
    throw new Error(`Bing HTTP ${res.status}`);
  }

  const xml = await res.text();
  const items = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)]
    .slice(0, limit)
    .map((match, index) => {
      const item = match[1];
      const title = normalizeText(
        decodeHtmlEntities(
          stripCdata(
            (item.match(/<title>([\s\S]*?)<\/title>/)?.[1] || "").trim(),
          ),
        ),
      );
      const link = decodeHtmlEntities(
        (item.match(/<link>([\s\S]*?)<\/link>/)?.[1] || "").trim(),
      );
      const description = normalizeText(
        decodeHtmlEntities(
          stripHtml(
            stripCdata(
              (
                item.match(/<description>([\s\S]*?)<\/description>/)?.[1] || ""
              ).trim(),
            ),
          ),
        ),
      );

      return title
        ? `${index + 1}. ${title}\n${link}${description ? `\n${description}` : ""}`
        : null;
    })
    .filter((entry): entry is string => Boolean(entry));

  if (items.length === 0) {
    throw new Error("Bing 未返回可解析结果");
  }

  return `搜索关键词: ${query}\n\n${items.join("\n\n")}`;
}

async function searchWith360(query: string, limit: number, signal: AbortSignal): Promise<string> {
  const response = await fetch(`https://www.so.com/s?q=${encodeURIComponent(query)}`, {
    headers: { 'user-agent': 'Mozilla/5.0', 'accept-language': 'zh-CN,zh;q=0.9' },
    signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
  });
  if (!response.ok) throw new Error(`360 搜索 HTTP ${response.status}`);
  const html = await response.text();
  const results = new Map<string, string>();
  for (const [, heading] of html.matchAll(/<h3\b[^>]*\sclass=["'][^"']*\bres-title\b[^"']*["'][^>]*>([\s\S]*?)<\/h3>/gi)) {
    // The direct result URL avoids encrypted search redirects and search-generated summaries.
    const anchor = heading.match(/<a\b[^>]*\sdata-mdurl=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/i);
    if (!anchor) continue;
    const url = decodeHtmlEntities(anchor[1]);
    const title = stripHtml(anchor[2].replace(/<\/?em\b[^>]*>/gi, ''));
    if (!/^https?:\/\/[^\s]+$/i.test(url) || !title || results.has(url)) continue;
    results.set(url, title);
    if (results.size === limit) break;
  }
  if (!results.size) throw new Error('360 搜索未返回可解析的原文链接');
  return `搜索关键词: ${query}\n\n${[...results].map(([url, title], index) => `${index + 1}. ${title}\n${url}`).join('\n\n')}`;
}

export const webSearchTool = tool(
  async ({ query, maxResults }) => {
    const limit = Math.min(Math.max(maxResults ?? 5, 1), 10);
    const originalQuery = query.trim();
    const effectiveQuery = enhanceSearchQuery(originalQuery);

    const failures: string[] = [];
    const providers = [['DuckDuckGo', searchWithDuckDuckGo], ['Bing', searchWithBing]] as const;
    const searches = /[\u4e00-\u9fff]/.test(originalQuery) ? [['360 搜索', searchWith360] as const, ...providers] : providers;
    // Fast primary responses cost a single request. If the provider stalls,
    // let one fallback race it. Only usable, relevant results can win.
    const parent = currentToolSignal?.();
    parent?.throwIfAborted();
    const controller = new AbortController();
    const signal = parent ? AbortSignal.any([parent, controller.signal]) : controller.signal;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let index = 0;
    let active = 0;
    try {
      return await new Promise<string>((resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        const start = async () => {
          if (signal.aborted || index >= searches.length || active >= 2) return;
          const slot = index++;
          const [name, search] = searches[slot];
          active++;
          try {
            const raw = await search(effectiveQuery, 20, signal);
            signal.throwIfAborted();
            const relevant = filterRelevantSearchResults(raw, originalQuery);
            resolve(relevant.split(/\n\n(?=\d+\.)/).slice(0, limit + 1).join('\n\n'));
          } catch (error) {
            if (signal.aborted) return;
            failures[slot] = name + ': ' + (error instanceof Error ? error.message : String(error));
            active--;
            if (index < searches.length) void start();
            else if (!active) resolve('联网搜索失败: ' + failures.join('；') + '。请调整关键词或提供可访问的原文来源，不要将失败结果当作资料。');
          }
        };
        timer = setTimeout(start, 750);
        void start();
      });
    } finally {
      clearTimeout(timer);
      controller.abort();
    }
  },
  {
    name: "web_search",
    description: "联网搜索公开网页信息，返回若干条搜索结果标题和链接。",
    schema: toolSchemas.web_search,
  },
);

async function fetchPublicPage(url: string, headers: Record<string, string>, signal: AbortSignal) {
  for (let redirect = 0; redirect <= 3; redirect++) {
    const response = await requestReportImage(url, headers, signal);
    if (![301, 302, 303, 307, 308].includes(response.status)) return { response, url };
    const location = response.headers.get('location');
    await response.body?.cancel();
    if (!location || redirect === 3) throw new Error('网页重定向过多');
    url = new URL(location, url).href;
  }
  throw new Error('网页重定向过多');
}

export const fetchUrlTool = tool(
  async ({ url, maxLength, publicOnly }) => {
    const limit = Math.min(Math.max(maxLength ?? 4000, 500), 12000);
    try {
      const headers = { 'user-agent': 'Mozilla/5.0' };
      const deadline = AbortSignal.timeout(30000);
      const toolSignal = publicOnly ? currentToolSignal() : undefined;
      const signal = toolSignal ? AbortSignal.any([deadline, toolSignal]) : deadline;
      const read = async () => {
        signal.throwIfAborted();
        const page = publicOnly ? await fetchPublicPage(url, headers, signal) : undefined;
        const res = page?.response ?? await fetch(url, { headers, signal });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return { sourceUrl: page?.url || res.url || url, html: await res.text() };
      };
      // Retry this idempotent public read once on a dropped connection. Both
      // attempts share the deadline and run the same DNS and redirect checks.
      const { sourceUrl, html } = await read().catch((error: NodeJS.ErrnoException) => {
        if (!publicOnly || signal.aborted || error.code !== 'ECONNRESET' || !isDailyRanking(url)) throw error;
        return read();
      });
      const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
      const title = titleMatch
        ? normalizeText(decodeHtmlEntities(stripHtml(titleMatch[1])))
        : "无标题";

      if (isDailyRanking(sourceUrl)) {
        const ranking = dailyRankingText(html, limit, stripHtml);
        if (!ranking) return '网页抓取失败: GitHub 日榜缺少可识别的仓库列表，无法确认排名。';
        return `网页标题: ${title}\n链接: ${sourceUrl}\n\n正文:\n${ranking}`;
      }

      const articleMatch = html.match(/<(article|main)\b[^>]*>([\s\S]*?)<\/\1\s*>/i);
      const bodyMatch = html.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
      const bodyText = normalizeText(decodeHtmlEntities(stripHtml(articleMatch?.[2] || bodyMatch?.[1] || html)));

      const excerpt = bodyText.slice(0, limit);
      const truncated =
        bodyText.length > excerpt.length ? "\n\n[内容已截断]" : "";

      const images = extractReportImages(html, sourceUrl);
      const imageInfo = images.length ? `\n图片候选: ${JSON.stringify(images)}\n图片候选仅供核对图意，不能仅凭所在页面认定其与某个对象对应。` : '';
      if (!bodyText) return `网页标题: ${title}\n链接: ${sourceUrl}${imageInfo}\n\n未提取到正文内容`;
      return `网页标题: ${title}\n链接: ${sourceUrl}${imageInfo}\n\n正文:\n${excerpt}${truncated}`;
    } catch (e: any) {
      return `网页抓取失败: ${e.message}`;
    }
  },
  {
    name: "fetch_url",
    description: "抓取指定网页，返回标题、正文摘要及带来源页面的图片候选；图片需核对图意后选用。",
    schema: toolSchemas.fetch_url,
  },
);

export const webTools: RegisteredTool[] = [
  webSearchTool,
  fetchUrlTool,
];
