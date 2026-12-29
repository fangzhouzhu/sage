import { requestReportImage } from '../runtime/reportImageRequest';
import { isToolAllowed, requiresToolConfirmation } from '../runtime/toolPermissions';
import { decodeHtmlEntities } from './webText';
import { rankSearchHits, type SearchHit, type SearchQuery } from './searchQuery';

// A site: search may consult a site's public index when the search engines
// are blocked. Never send the query itself to the site or follow cross-site
// links. The public reader pins DNS on every request.
async function readIndex(host: string, query: SearchQuery, signal: AbortSignal) {
  let page = new URL('https://' + host + '/sitemap.xml');
  for (let hop = 0; hop < 3; hop++) {
    signal.throwIfAborted();
    if (page.protocol !== 'https:' || page.port || page.username || page.password || page.search ||
        (page.hostname !== host && page.hostname !== 'www.' + host) || !/sitemap/i.test(page.pathname)) break;
    const response = await requestReportImage(page.href, { accept: 'application/xml,text/xml', 'user-agent': 'Sage' }, signal);
    const reader = response.body?.getReader();
    try {
      const redirect = response.headers.get('location');
      if (redirect && [301, 302, 303, 307, 308].includes(response.status)) {
        page = new URL(redirect, page);
        continue;
      }
      if (!response.ok || !reader) break;
      const chunks: Uint8Array[] = [];
      let bytes = 0;
      const maxBytes = 1024 * 1024;
      while (bytes < maxBytes) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value.subarray(0, maxBytes - bytes));
        bytes += value.byteLength;
      }
      const xml = Buffer.concat(chunks).toString('utf8').replace(/<!--[\s\S]*?-->/g, '');
      const index = /<sitemapindex\b/i.test(xml);
      if (!index && !/<urlset\b/i.test(xml)) break;
      const hits: SearchHit[] = [];
      let next: URL | undefined;
      for (const [, raw] of xml.matchAll(/<loc>\s*(https:\/\/[^\s<>]{1,2048})\s*<\/loc>/gi)) {
        let url: URL;
        try { url = new URL(decodeHtmlEntities(raw)); } catch { continue; }
        if (url.origin !== page.origin || url.username || url.password) continue;
        if (index && /sitemap/i.test(url.pathname) && query.terms.some(term => url.pathname.toLowerCase().includes(term))) {
          next = url;
          break;
        }
        if (!index) hits.push({ title: url.pathname, url: url.href, snippet: '' });
      }
      if (!index) return hits;
      if (!next || next.href === page.href) break;
      page = next;
    } finally {
      await reader?.cancel().catch(() => {});
    }
  }
  return [];
}

// Multilingual documentation often has one sitemap entry per language.
// Apply the user's path filters first, then keep one edition of each page.
function rankIndex(hits: SearchHit[], query: SearchQuery, limit: number) {
  const pages = new Map<string, SearchHit>();
  const preferred = /[\u4e00-\u9fff]/.test(query.original) ? ['zh-cn', 'zh', 'en'] : ['en', 'zh-cn', 'zh'];
  const locale = /^\/docs\/((?:de|en|es|fr|it|ja|ko|pt|ru|zh)(?:-[a-z]{2})?)\//i;
  const preference = (hit: SearchHit) => {
    const index = preferred.indexOf(hit.title.match(locale)?.[1].toLowerCase() ?? '');
    return index < 0 ? preferred.length : index;
  };
  for (const hit of rankSearchHits(hits, query, hits.length)) {
    const key = hit.title.replace(locale, '/docs/');
    const prior = pages.get(key);
    if (!prior || preference(hit) < preference(prior)) pages.set(key, hit);
  }
  return [...pages.values()].slice(0, limit);
}

export async function searchSiteIndex(query: SearchQuery, limit: number, signal: AbortSignal) {
  if (!query.terms.length || !query.sites.length) return [];
  if (!isToolAllowed('fetch_url') || requiresToolConfirmation('fetch_url')) return [];
  const hosts = new Set(query.sites.filter(site => !site.port && site.hostname.includes('.')).map(site => site.hostname));
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
  const searches = [...hosts].slice(0, 2).map(async host => {
    const results = rankIndex(await readIndex(host, query, deadline), query, limit);
    if (!results.length) throw new Error('站点索引没有匹配的链接');
    return results;
  });
  return Promise.any(searches).catch(() => []);
}
