import { searchOrder, searchProvider, type Provider } from './searchProviders';
import { parseSearchQuery, rankSearchHits, type SearchHit, type SearchQuery } from './searchQuery';
import { runWithSignal } from '../runtime/async';
import { searchSiteIndex } from './siteSearch';

const FALLBACK_DELAY_MS = 400;
const SEARCH_TIMEOUT_MS = 9000;

async function search(provider: Provider, query: SearchQuery, limit: number, signal: AbortSignal) {
  signal.throwIfAborted();
  const hits = await searchProvider(provider, query, signal);
  if (!hits.length) throw new Error('未返回可解析的原文链接');
  const results = rankSearchHits(hits, query, limit);
  if (!results.length) throw new Error('没有符合搜索条件的原文');
  return results;
}

function failure(error: unknown) {
  const { message, cause, name } = (error ?? {}) as { message?: string; name?: string; cause?: { code?: string } };
  if (name === 'TimeoutError') return '请求超时';
  if (name === 'SyntaxError') return '返回数据格式无效';
  if (cause?.code && /^[A-Z0-9_]+$/.test(cause.code)) return '连接失败（' + cause.code + '）';
  return message === 'fetch failed' ? '连接失败' : message || '请求失败';
}

function format(query: SearchQuery, hits: SearchHit[], index = false) {
  const lines = ['搜索关键词: ' + query.original];
  if (index) lines.push('以下路径来自站点地图，请读取原文核实标题和内容。');
  if (query.after || query.before) lines.push('搜索结果仅作线索，请读取原文核对日期是否在指定范围内。');
  const entries = hits.map(({ title, url, snippet }, i) =>
    (i + 1) + '. ' + title + '\n' + url + (snippet ? '\n' + snippet.slice(0, 400) : ''));
  return [lines.join('\n'), ...entries].join('\n\n');
}

export async function searchWeb(input: string, limit: number, parent?: AbortSignal): Promise<string> {
  parent?.throwIfAborted();
  let query: SearchQuery;
  try { query = parseSearchQuery(input); }
  catch (error) {
    return (error as Error).name === 'RangeError'
      ? '联网搜索失败: 请检查日期范围，使用 YYYY-MM-DD 格式，结束日期应晚于开始日期。'
      : '联网搜索失败: 请检查 site: 后的站点地址。';
  }
  if (!query.topic && !query.hosts.length) return '联网搜索失败: 请提供搜索关键词。';

  const [primary, backup] = searchOrder(query);
  const stop = new AbortController();
  const deadline = AbortSignal.timeout(SEARCH_TIMEOUT_MS);
  const signal = AbortSignal.any(parent ? [parent, stop.signal, deadline] : [stop.signal, deadline]);
  const run = (provider: Provider) => runWithSignal(
    requestSignal => search(provider, query, limit, requestSignal), { signal });
  const first = run(primary);
  // A fast hit uses a single engine. A miss starts the backup immediately,
  // and a stall lets it race without resetting the total time budget.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const fallback = new Promise<void>(start => {
    timer = setTimeout(start, FALLBACK_DELAY_MS);
    first.catch(() => start());
  }).then(() => run(backup));
  try {
    // A scoped miss lets the public index race the backup engine.
    const scoped = first.then(hits => format(query, hits), async error => {
      if (primary === 'GitHub' || !query.sites.length || signal.aborted) throw error;
      const indexed = await runWithSignal(s => searchSiteIndex(query, limit, s), { signal }).catch(() => []);
      if (!indexed.length) throw error;
      return format(query, indexed, true);
    });
    const result = await Promise.any([scoped, fallback.then(hits => format(query, hits))]);
    parent?.throwIfAborted();
    return result;
  } catch (error) {
    parent?.throwIfAborted();
    if (deadline.aborted) return '联网搜索失败: 搜索超时，请缩短检索词或更换来源。';
    if (!(error instanceof AggregateError)) throw error;
    const details = [primary, backup].map((provider, i) => provider + ' ' + failure(error.errors[i]));
    return '联网搜索失败: ' + details.join('；') + '。请更换关键词或来源，不要将失败结果当作资料。';
  } finally {
    clearTimeout(timer);
    stop.abort();
  }
}
