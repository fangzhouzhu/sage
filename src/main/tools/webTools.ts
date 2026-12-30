import { TextDecoder } from 'node:util';
import { tool, type RegisteredTool } from "./registeredTool";
import { toolSchemas } from './schemas';
import { currentToolSignal, fetchWithToolSignal as fetch } from '../runtime/toolContext';
import { rankingPeriod, rankingText } from '../runtime/githubTrending';
import { extractReportImages } from '../runtime/reportImages';
import { requestReportImage } from '../runtime/reportImageRequest';
import { normalizeText, decodeHtmlEntities, stripHtml } from './webText';
import { searchWeb } from './webSearch';

export const webSearchTool = tool(
  ({ query, maxResults }) => searchWeb(query, maxResults ?? 5, currentToolSignal?.()),
  {
    name: 'web_search',
    description: '联网搜索公开网页，返回待核实的原文标题、链接和摘要。',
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

async function publicText(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const decoder = new TextDecoder();
  let html = '', size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) return html + decoder.decode();
    size += value.byteLength;
    if (size > 3 * 1024 * 1024) {
      await reader.cancel();
      throw new Error('网页超过 3 MiB，请改读具体文章。');
    }
    html += decoder.decode(value, { stream: true });
  }
}

export const fetchUrlTool = tool(
  async ({ url, maxLength, publicOnly }) => {
    const limit = Math.min(Math.max(maxLength ?? 4000, 500), 12000);
    try {
      const headers = { 'user-agent': 'Mozilla/5.0' };
      const deadline = AbortSignal.timeout(publicOnly ? 15000 : 30000);
      const toolSignal = publicOnly ? currentToolSignal() : undefined;
      const signal = toolSignal ? AbortSignal.any([deadline, toolSignal]) : deadline;
      const read = async () => {
        signal.throwIfAborted();
        const page = publicOnly ? await fetchPublicPage(url, headers, signal) : undefined;
        const res = page?.response ?? await fetch(url, { headers, signal });
        if (!res.ok) {
          await res.body?.cancel();
          throw new Error(`HTTP ${res.status}`);
        }
        return { sourceUrl: page?.url || res.url || url, html: publicOnly ? await publicText(res) : await res.text() };
      };
      // Retry this idempotent public read once on a dropped connection. Both
      // attempts share the deadline and run the same DNS and redirect checks.
      const { sourceUrl, html } = await read().catch((error: NodeJS.ErrnoException) => {
        if (!publicOnly || signal.aborted || error.code !== 'ECONNRESET' || !rankingPeriod(url)) throw error;
        return read();
      });
      const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
      const title = titleMatch
        ? normalizeText(decodeHtmlEntities(stripHtml(titleMatch[1])))
        : "无标题";

      const period = rankingPeriod(sourceUrl);
      if (period) {
        const ranking = rankingText(html, limit, stripHtml, period);
        if (!ranking) return '网页抓取失败: GitHub 榜单缺少可识别的仓库列表或统计周期不符，无法确认排名。';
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
