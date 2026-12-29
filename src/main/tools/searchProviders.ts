import { DOMParser } from '@xmldom/xmldom';
import { htmlAttribute } from '../runtime/reportImages';
import { fetchWithToolSignal as fetch } from '../runtime/toolContext';
import { normalizeText, stripHtml } from './webText';
import type { SearchHit, SearchQuery } from './searchQuery';

function parseBing(xml: string): SearchHit[] {
  if (!/<item\b/i.test(xml) || /<!DOCTYPE|<!ENTITY/i.test(xml)) return [];
  // Parse item fields as XML so ampersands, numeric entities and CDATA survive.
  const doc = new DOMParser({ errorHandler: () => {} }).parseFromString(xml, 'application/xml');
  return Array.from(doc.getElementsByTagName('item'), item => {
    const field = (name: string) => item.getElementsByTagName(name)[0]?.textContent?.trim() ?? '';
    return { title: normalizeText(field('title')), url: field('link'), snippet: stripHtml(field('description')) };
  });
}

function parse360(html: string): SearchHit[] {
  const hits: SearchHit[] = [];
  // Only organic result headings expose a direct URL. Never follow the opaque
  // tracking href or substitute a search-generated answer for the source.
  const page = html.replace(/<!--[\s\S]*?-->|<(script|style|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '');
  const text = (value: string) => stripHtml(value.replace(/<\/?em\b[^>]*>/gi, ''));
  for (const [, tag, heading, summary] of page.matchAll(
    /(<h3\b[^>]*>)([\s\S]*?)<\/h3>\s*(?:<p\b[^>]*\bclass=["'][^"']*\bres-desc\b[^>]*>([\s\S]*?)<\/p>)?/gi,
  )) {
    if (!htmlAttribute(tag, 'class').split(' ').includes('res-title')) continue;
    const anchor = heading.match(/(<a\b[^>]*>)([\s\S]*?)<\/a>/i);
    if (!anchor) continue;
    const url = htmlAttribute(anchor[1], 'data-mdurl');
    if (!url) continue;
    hits.push({ url, title: text(anchor[2]), snippet: text(summary ?? '') });
  }
  return hits;
}

export type Provider = 'Bing' | '360 搜索' | 'GitHub';
const retryAt = new Map<Provider, number>();

export function isRateLimited(provider: Provider) {
  return Date.now() < (retryAt.get(provider) ?? 0);
}

async function request(provider: Provider, url: string, signal: AbortSignal) {
  signal.throwIfAborted();
  if (isRateLimited(provider)) throw new Error('访问受限，稍后再试');
  const response = await fetch(url, {
    headers: { 'user-agent': provider === 'GitHub' ? 'Sage' : 'Mozilla/5.0', 'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8' },
    redirect: provider === 'GitHub' ? 'error' : 'follow',
    signal,
  });
  const verification = response.url && new URL(response.url).hostname === 'qcaptcha.so.com';
  if (response.status === 429 || verification) {
    retryAt.set(provider, Date.now() + 60_000);
  }
  if (!response.ok || verification) {
    await response.body?.cancel();
    if (verification) throw new Error('需要人工验证');
    throw new Error('HTTP ' + response.status);
  }
  const body = await response.text();
  signal.throwIfAborted();
  return body;
}

export async function searchProvider(provider: Provider, query: SearchQuery, signal: AbortSignal) {
  const { topic, hosts } = query;
  if (provider === 'Bing') {
    const q = [topic, hosts.join(' OR ')].join(' ').trim();
    return parseBing(await request(provider, 'https://www.bing.com/search?format=rss&q=' + encodeURIComponent(q), signal));
  }
  if (provider === 'GitHub') return searchReleases(query, signal);
  const scopes = hosts.length ? hosts.slice(0, 4) : [''];
  return collect(scopes, provider, signal, async (site, deadline) => {
    const q = encodeURIComponent([topic, site].join(' ').trim());
    return parse360(await request(provider, 'https://www.so.com/s?q=' + q, deadline));
  });
}

// One request per engine at a time. A slow site must leave time for the
// remaining sites, and a later failure must not discard earlier matches.
async function collect(scopes: string[], provider: Provider, signal: AbortSignal,
  read: (scope: string, deadline: AbortSignal) => Promise<SearchHit[]>) {
  const hits: SearchHit[] = [];
  let failure: unknown;
  const budget = provider === 'GitHub' ? 7000 : 10_000; // GitHub first resolves repository names.
  const timeout = Math.min(4000, Math.floor(budget / scopes.length));
  for (const scope of scopes) {
    if (signal.aborted) break;
    const deadline = scopes.length > 1 ? AbortSignal.any([signal, AbortSignal.timeout(timeout)]) : signal;
    try { hits.push(...await read(scope, deadline)); }
    catch (error) {
      failure = error;
      if (isRateLimited(provider)) break;
    }
  }
  if (!hits.length && failure) throw failure;
  return hits;
}

export function searchOrder(query: SearchQuery): [Provider, Provider] {
  if (query.hosts.length === 1 && query.hosts[0] === 'site:github.com' && query.inUrl.some(part => /^\/?releases\/?$/.test(part))) {
    return ['GitHub', 'Bing'];
  }
  return query.hosts.length || /[\u4e00-\u9fff]/.test(query.topic) ? ['360 搜索', 'Bing'] : ['Bing', '360 搜索'];
}

// Only explicit GitHub release queries reach the public repository index.
// Resolve up to three distinct exact project names, never guess an owner.
async function searchReleases(query: SearchQuery, signal: AbortSignal) {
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
  return collect([...repos.values()], 'GitHub', signal, async (repo, deadline) => {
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
