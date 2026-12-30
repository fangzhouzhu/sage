import { DOMParser } from '@xmldom/xmldom';
import { isToolAllowed, requiresToolConfirmation } from '../runtime/toolPermissions';
import { htmlAttribute } from '../runtime/reportImages';
import { fetchWithToolSignal as fetch } from '../runtime/toolContext';
import { normalizeText, stripHtml } from './webText';
import type { SearchHit, SearchQuery } from './searchQuery';

// Fixed first-party feeds receive no query text or user-supplied URL.
const feeds = {
  'openai.com': 'https://openai.com/news/rss.xml',
  'blog.google': 'https://blog.google/rss/',
};
type Publisher = keyof typeof feeds;
const feedCache = new Map<Publisher, { expires: number; hits: SearchHit[] }>();

function isPublisher(host: string): host is Publisher {
  return Object.prototype.hasOwnProperty.call(feeds, host);
}

function parseRss(xml: string, publisher = false): SearchHit[] {
  if (!/<item\b/i.test(xml) || /<!DOCTYPE|<!ENTITY/i.test(xml)) return [];
  if (publisher) {
    // Bound synchronous XML work on the main thread for large archives.
    const items = xml.match(/<item\b[^>]*>[\s\S]*?<\/item>/gi) ?? [];
    xml = '<rss>' + items.slice(0, 100).join('') + '</rss>';
  }
  // Parse item fields as XML so ampersands, numeric entities and CDATA survive.
  const doc = new DOMParser({ errorHandler: () => {} }).parseFromString(xml, 'application/xml');
  return Array.from(doc.getElementsByTagName('item'), item => {
    const field = (name: string) => item.getElementsByTagName(name)[0]?.textContent?.trim() ?? '';
    // Bing's pubDate can be a crawl timestamp. Only use publisher dates.
    const time = publisher ? Date.parse(field('pubDate')) : NaN;
    const date = Number.isFinite(time) ? new Date(time).toISOString().slice(0, 10) : undefined;
    const snippet = stripHtml(field('description'));
    return { title: normalizeText(field('title')), url: field('link'), date, snippet: date ? '发布于 ' + date + ' ' + snippet : snippet };
  });
}

function parseBingPage(html: string): SearchHit[] {
  const page = html.replace(/<!--[\s\S]*?-->|<(script|style|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '');
  const hits: SearchHit[] = [];
  for (const [, card] of page.matchAll(/<li\b[^>]*\bclass=["'][^"']*\bb_algo\b[^>]*>([\s\S]*?)<\/li>/gi)) {
    const link = card.match(/<h2\b[^>]*>\s*(<a\b[^>]*>)([\s\S]*?)<\/a>/i);
    if (!link) continue;
    const url = htmlAttribute(link[1], 'href');
    // Only return direct sources. Ignore tracking redirects and ads.
    if (!/^https?:\/\//i.test(url)) continue;
    const text = (value: string) => stripHtml(value.replace(/<\/?(?:em|strong)\b[^>]*>/gi, ''));
    hits.push({ url, title: text(link[2]), snippet: text(card.match(/<p\b[^>]*>([\s\S]*?)<\/p>/i)?.[1] ?? '') });
  }
  return hits;
}

export type Provider = 'Bing' | 'Bing 网页' | 'GitHub' | Publisher;
const retryAt = new Map<Provider, number>();

function isRateLimited(provider: Provider) {
  return Date.now() < (retryAt.get(provider) ?? 0);
}

async function request(provider: Provider, url: string, signal: AbortSignal) {
  signal.throwIfAborted();
  if (isRateLimited(provider)) throw new Error('访问受限，稍后再试');
  const direct = provider === 'GitHub' || isPublisher(provider);
  const response = await fetch(url, {
    headers: { 'user-agent': direct ? 'Sage' : 'Mozilla/5.0', 'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8' },
    redirect: direct ? 'error' : 'follow',
    signal,
  });
  if (response.status === 429 || response.status === 403) retryAt.set(provider, Date.now() + 60_000);
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error('HTTP ' + response.status);
  }
  if (isPublisher(provider) && response.body) {
    // Stop after the recent entries, even when the feed spans several years.
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      while (size < 256 * 1024) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        size += value.length;
      }
      signal.throwIfAborted();
      return Buffer.concat(chunks).toString('utf8');
    } finally {
      await reader.cancel().catch(() => {});
    }
  }
  const body = await response.text();
  signal.throwIfAborted();
  return body;
}

export async function searchProvider(provider: Provider, query: SearchQuery, signal: AbortSignal) {
  const { topic, hosts } = query;
  if (provider === 'Bing') {
    const q = [topic, hosts.join(' OR ')].join(' ').trim();
    return parseRss(await request(provider, 'https://www.bing.com/search?format=rss&q=' + encodeURIComponent(q), signal));
  }
  if (isPublisher(provider)) {
    const cached = feedCache.get(provider);
    if (cached && cached.expires > Date.now()) return cached.hits;
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(3500)]);
    const hits = parseRss(await request(provider, feeds[provider], deadline), true);
    if (hits.length) feedCache.set(provider, { expires: Date.now() + 120_000, hits });
    return hits;
  }
  if (provider === 'GitHub') return searchReleases(query, signal);
  const scopes = hosts.length ? hosts.slice(0, 4) : [''];
  return collect(scopes, provider, signal, async (site, deadline) => {
    const q = encodeURIComponent([topic, site].join(' ').trim());
    return parseBingPage(await request(provider, 'https://cn.bing.com/search?q=' + q, deadline));
  });
}

// One request per engine at a time. A slow site must leave time for the
// remaining sites, and a later failure must not discard earlier matches.
async function collect(scopes: string[], provider: Provider, signal: AbortSignal,
  read: (scope: string, deadline: AbortSignal) => Promise<SearchHit[]>) {
  const hits: SearchHit[] = [];
  let failure: unknown;
  const budget = provider === 'GitHub' ? 4500 : 4200; // GitHub first resolves repository names.
  const timeout = Math.min(4000, Math.floor(budget / scopes.length));
  for (const scope of scopes) {
    if (signal.aborted) break;
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(timeout)]);
    try { hits.push(...await read(scope, deadline)); }
    catch (error) {
      failure = error;
      if (isRateLimited(provider)) break;
    }
  }
  if (!hits.length && failure) throw failure;
  return hits;
}

function releaseRepository(query: SearchQuery) {
  if (query.sites.length !== 1) return;
  const [site] = query.sites;
  if (site.origin !== 'https://github.com') return;
  return /^\/([a-z\d-]+\/[\w-][\w.-]*)\/releases\/?$/i.exec(site.pathname)?.[1];
}

export function searchOrder(query: SearchQuery): [Provider, Provider] {
  if (releaseRepository(query)) return ['GitHub', 'Bing'];
  if (query.hosts.length === 1 && query.hosts[0] === 'site:github.com' && query.inUrl.some(part => /^\/?releases\/?$/.test(part))) {
    return ['GitHub', 'Bing'];
  }
  if ((query.after || query.before) && query.sites.length) {
    for (const { hostname, port } of query.sites) {
      if (!port && isPublisher(hostname) && isToolAllowed('fetch_url') && !requiresToolConfirmation('fetch_url')) {
        return [hostname, 'Bing 网页'];
      }
    }
  }
  return query.hosts.length ? ['Bing 网页', 'Bing'] : ['Bing', 'Bing 网页'];
}

// Only explicit GitHub release queries reach the public repository index.
// Resolve up to three distinct exact project names, never guess an owner.
async function resolveRepositories(query: SearchQuery, signal: AbortSignal) {
  const words = query.words.map(word => word.toLowerCase()).filter(word =>
    /^[a-z\d][a-z\d._-]+$/.test(word) && !/^(?:or|and|github|releases?)$/.test(word));
  const names = [...new Set(words)].slice(0, 5);
  if (!names.length) return [];
  const q = encodeURIComponent(names.join(' OR ') + ' in:name');
  const body = await request('GitHub', 'https://api.github.com/search/repositories?per_page=15&q=' + q,
    AbortSignal.any([signal, AbortSignal.timeout(4000)]));
  const repos = new Map<string, string>();
  for (const { full_name: repo } of JSON.parse(body).items ?? []) {
    if (typeof repo !== 'string' || !/^[\w-]+\/[\w-][\w.-]*$/.test(repo)) continue;
    const name = repo.split('/')[1].toLowerCase();
    if (!names.includes(name) || repos.has(name)) continue;
    repos.set(name, repo);
    if (repos.size === 3) break;
  }
  return [...repos.values()];
}

async function searchReleases(query: SearchQuery, signal: AbortSignal) {
  const exact = releaseRepository(query);
  const repos = exact ? [exact] : await resolveRepositories(query, signal);
  return collect(repos, 'GitHub', signal, async (repo, deadline) => {
    const body = await request('GitHub', 'https://api.github.com/repos/' + repo + '/releases?per_page=10', deadline);
    const hits: SearchHit[] = [];
    for (const { html_url: url, published_at, tag_name, draft } of JSON.parse(body)) {
      if (draft || typeof url !== 'string' || !url.startsWith('https://github.com/' + repo + '/releases/tag/') ||
          typeof tag_name !== 'string' || typeof published_at !== 'string') continue;
      const date = published_at.match(/^(\d{4}-\d\d-\d\d)T/)?.[1];
      if (date) hits.push({ title: repo + ' · ' + normalizeText(tag_name), url, repo, date, snippet: '发布于 ' + date });
    }
    return hits;
  });
}
