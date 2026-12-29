import { isIP } from 'node:net';
import { isPublicImageAddress } from '../runtime/reportImageRequest';
import { normalizeText } from './webText';

export type SearchHit = { title: string; url: string; snippet: string; date?: string; repo?: string };
const stopWords = new Set(['the', 'and', 'for', 'or', 'of', 'on', 'to', 'in', 'is', 'at', 'by', 'site', 'com', 'www', 'http', 'https']);

function topicTerms(keywords: string) {
  const terms = new Set<string>();
  for (const word of keywords.toLowerCase().match(/[a-z][a-z\d]+/g) ?? []) {
    if (!stopWords.has(word)) terms.add(word);
  }
  const topic = keywords.replace(/\d{4}年?|\d{1,2}[月日号]|近[一二两三四五六七八九十\d]+个?月|中国|国内|全国|最近|近期|最新|目前|当前|现在|今年|信息|查询|情况|相关|什么|怎么|发布|新品|整理|收集|参数和图片/g, ' ');
  for (const word of topic.match(/[\u4e00-\u9fff]{2,}/g) ?? []) {
    for (let i = 1; i < word.length; i++) terms.add(word.slice(i - 1, i + 1));
  }
  return [...terms];
}

function dateBound(value: string) {
  const day = /^\d{4}$/.test(value) ? value + '-01-01' : /^\d{4}-\d\d$/.test(value) ? value + '-01' : value;
  if (!/^\d{4}-\d\d-\d\d$/.test(day) || !Number.isFinite(Date.parse(day)) ||
      new Date(day).toISOString().slice(0, 10) !== day) throw new RangeError('无效的搜索日期');
  return day;
}

export function parseSearchQuery(input: string) {
  const original = normalizeText(input);
  const sites: URL[] = [];
  let after = '', before = '';
  const inUrl: string[] = [];
  const words: string[] = [];
  // Engines handle combined site filters inconsistently. Keep constraints
  // separate from the words used to judge relevance, even on fallback.
  const tokens = original.split(' ');
  for (const [i, token] of tokens.entries()) {
    if (/^OR$/i.test(token) && /^\(?site:/i.test(tokens[i - 1]) && /^\(?site:/i.test(tokens[i + 1])) continue;
    const operator = token.match(/^\(?(site|after|before|inurl):([^\s()]+)\)?$/i);
    if (!operator) {
      if (/^\(?site:/i.test(token)) throw new Error('无效的站点限制');
      if (token) words.push(token);
      continue;
    }
    const [, name, value] = operator;
    switch (name.toLowerCase()) {
      case 'site': {
        const url = new URL(/^https?:\/\//i.test(value) ? value : 'https://' + value);
        if (url.username || url.password || url.search || url.hash) throw new Error('无效的站点限制');
        sites.push(url);
        break;
      }
      case 'inurl': inUrl.push(value.toLowerCase()); break;
      case 'after': after = dateBound(value); break;
      case 'before': before = dateBound(value); break;
    }
  }
  if (after && before && after >= before) throw new RangeError('无效的搜索日期');
  if (/(今年|最近|最新|目前|当前|现在)/.test(original) && !/20\d{2}/.test(original)) {
    words.push(new Date().getFullYear() + '年');
  }
  const domains = [...new Set(sites.map(site => site.hostname))];
  const hosts = domains.map(host => 'site:' + host);
  const topic = [...words, ...inUrl].join(' ');
  const terms = topicTerms(words.join(' '));
  return { original, sites, hosts, after, before, inUrl, topic, words, terms };
}

export type SearchQuery = ReturnType<typeof parseSearchQuery>;

// RSS pubDate may be the crawl time. A day in the source URL or title is
// more useful for filtering. An undated hit still needs verification.
function dateScore(hit: SearchHit, path: string, { after, before }: SearchQuery) {
  if (!after && !before) return 0;
  const day = hit.date ?? path.match(/\/(20\d\d[-/]\d\d[-/]\d\d)\b/)?.[1].replaceAll('/', '-')
    ?? hit.title.match(/^(20\d\d-\d\d-\d\d)\b/)?.[1];
  if (day) return day < after || (before && day >= before) ? -1 : 2;
  const year = path.match(/\b(?:january|february|march|april|may|june|july|august|september|october|november|december)-(20\d\d)\b/i)?.[1]
    ?? hit.title.match(/\b(20\d\d)\s*年/)?.[1];
  return year && (year + '-12-31' < after || (before && year + '-01-01' >= before)) ? -1 : 0;
}

function matchesSite(url: URL, site: URL) {
  const path = site.pathname.replace(/\/$/, '');
  return (url.hostname === site.hostname || url.hostname.endsWith('.' + site.hostname))
    && (!site.port || site.port === url.port)
    && (url.pathname === path || url.pathname.startsWith(path + '/'));
}

function sourceUrl(raw: string, query: SearchQuery) {
  if (!/^https?:\/\/\S+$/i.test(raw)) return;
  let url: URL;
  try { url = new URL(raw); } catch { return; }
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (url.username || url.password || /(^|\.)(localhost|local)\.?$/i.test(host) ||
      (isIP(host) && !isPublicImageAddress(host))) return;
  if (/(^|\.)so\.com$/.test(host) && /^\/(?:link|search|s)(?:\/|$)/.test(url.pathname)) return;
  if (/(^|\.)bing\.com$/.test(host) && /^\/(?:search|ck|dict\/search)(?:\/|$)/.test(url.pathname)) return;
  if (query.sites.length && !query.sites.some(site => matchesSite(url, site))) return;
  url.hash = '';
  if (!query.inUrl.every(part => url.href.toLowerCase().includes(part))) return;
  return url;
}

function matches(text: string, term: string) {
  return term.length === 2 && /^[a-z]/.test(term) ? new RegExp('\\b' + term + '\\b').test(text) : text.includes(term);
}

export function rankSearchHits(hits: SearchHit[], query: SearchQuery, limit: number) {
  const unique = new Map<string, SearchHit & { score: number }>();
  for (const hit of hits) {
    const url = sourceUrl(hit.url, query);
    if (!url || !hit.title) continue;
    const title = hit.title.toLowerCase();
    const details = (hit.snippet + ' ' + url.pathname).toLowerCase();
    const date = dateScore(hit, url.pathname, query);
    if (date < 0) continue;
    let score = 0;
    // Ignore a brand repeated across its own site, not keywords from
    // another site in the same OR query.
    const brand = query.sites.length && query.terms.length > 1 ? url.hostname.split('.').at(-2) : undefined;
    for (const term of query.terms) {
      if (term === brand) continue;
      if (matches(title, term)) score += 2;
      else if (matches(details, term)) score++;
    }
    if (query.terms.length && !score) continue;
    score += date;
    if ((unique.get(url.href)?.score ?? -1) < score) unique.set(url.href, { ...hit, url: url.href, score });
  }
  const ranked = [...unique.values()].sort((a, b) => b.score - a.score);
  // One busy repository should not fill all the slots of a multi-project search.
  const seen = new Set<string>();
  const first: SearchHit[] = [], rest: SearchHit[] = [];
  for (const hit of ranked) {
    if (hit.repo && seen.has(hit.repo)) rest.push(hit);
    else first.push(hit);
    if (hit.repo) seen.add(hit.repo);
  }
  return first.concat(rest).slice(0, limit);
}
