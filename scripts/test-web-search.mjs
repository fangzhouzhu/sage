import assert from 'node:assert/strict'
import test from 'node:test'
import { createTsLoader } from './lib/load-typescript.mjs'

test('page titles decode numeric punctuation without injecting line breaks or invalid Unicode', () => {
  const { decodeHtmlEntities } = createTsLoader()('src/main/tools/webText.ts')
  assert.equal(decodeHtmlEntities('更新 &#8212; &#x4E2D;&#25991;'), '更新 — 中文')
  assert.equal(decodeHtmlEntities('&#10;&#xD800;&#9999999;'), '&#10;&#xD800;&#9999999;')
})

function fixture(respond) {
  const requests = []
  const load = createTsLoader({ '../runtime/toolPermissions': { isToolAllowed: () => false } }, { fetch: async (raw, options) => {
    const url = new URL(raw)
    requests.push([url.hostname, url.searchParams.get('q')])
    return respond(url, options)
  } })
  const { webSearchTool } = load('src/main/tools/webTools.ts')
  return { requests, search: (query, maxResults) => webSearchTool.invoke({ query, maxResults }) }
}
const item = (url, title, snippet = '') =>
  '<item><title>' + title + '</title><link>' + url + '</link><description>' + snippet + '</description></item>'
const rss = (...items) => new Response('<rss><channel>' + items.join('') + '</channel></rss>')
const heading = (url, title, snippet = '') =>
  '<li class="b_algo"><h2><a href="' + url + '">' + title + '</a></h2><p>' + snippet + '</p></li>'

test('fast English queries use one RSS request, rank distinct direct links before truncation and decode CDATA', async () => {
  const { requests, search } = fixture(() => rss(
    item('https://www.bing.com/ck/a', 'Robot build'),
    item('http://127.0.0.1/robot', 'Robot build'),
    item('https://someone@example.org', 'Robot build'),
    item('https://example.org/one', 'Robot'),
    item('https://example.org/two?a=1&amp;b=2#top', 'Robot'),
    item('https://example.org/two?a=1&amp;b=2', '<![CDATA[Robot build]]>', '<![CDATA[<b>Test</b> &amp; ship]]>'),
  ))
  const result = await search('robot build', 2)
  assert.deepEqual(requests, [['www.bing.com', 'robot build']])
  assert.equal(result, '搜索关键词: robot build\n\n1. Robot build\nhttps://example.org/two?a=1&b=2\nTest & ship\n\n2. Robot\nhttps://example.org/one')
})

test('English search switches to Bing web results on unrelated RSS and matches an emphasized word in the summary', async () => {
  const { requests, search } = fixture(url => url.hostname === 'www.bing.com'
    ? rss(item('https://example.org/news', 'Daily mail'))
    : new Response('<script>' + heading('https://example.org/script', 'AI') + '</script>' +
      heading('https://cn.bing.com/ck/a?target=1', 'AI') + heading('https://news.example.org/story', 'New chips', '<em>AI</em> research')))
  const result = await search('AI')
  assert.deepEqual(requests.map(([host]) => host), ['www.bing.com', 'cn.bing.com'])
  assert.match(result, /1\. New chips\nhttps:\/\/news.example.org\/story\nAI research/)
  assert.doesNotMatch(result, /mail|script|bing\.com/)
})

test('site OR queries split by host, preserve path and date constraints and ignore off-site hits', async () => {
  const query = 'Agent (site:one.example/news OR site:two.example) inurl:release after:2026-12-22 before:2026-12-30'
  const { requests, search } = fixture(url => new Response(url.searchParams.get('q').includes('site:one.example')
    ? heading('https://one.example/news-extra/release', 'Agent wrong path') +
      heading('https://one.example/news/2026/12/01/release', 'Agent old') +
      heading('https://one.example/news/release', 'Agent undated')
    : heading('https://two.example.bad/release', 'Agent wrong host') +
      heading('https://www.two.example/other', 'Agent wrong URL') +
      heading('https://www.two.example/2026-12-30/release', 'Agent late') +
      heading('https://www.two.example/2026-12-22/release', 'Agent current')))
  const result = await search(query)
  assert.deepEqual(requests, [['cn.bing.com', 'Agent release site:one.example'], ['cn.bing.com', 'Agent release site:two.example']])
  assert.ok(result.startsWith('搜索关键词: ' + query + '\n'))
  assert.match(result, /核对日期[\s\S]*1\. Agent current[\s\S]*2\. Agent undated/)
  assert.doesNotMatch(result, /wrong|old|late/)
})

test('an irrelevant site result cannot win on the brand, operator or URL alone', async () => {
  const { search } = fixture(url => url.hostname === 'cn.bing.com'
    ? new Response(heading('https://vendor.example/releases', 'Vendor homepage'))
    : rss(item('https://vendor.example.bad/releases', 'Robot'), item('https://docs.vendor.example/releases', 'Robot release')))
  const result = await search('Vendor Robot site:vendor.example inurl:releases')
  assert.match(result, /1\. Robot release\nhttps:\/\/docs.vendor.example\/releases/)
  assert.doesNotMatch(result, /homepage|example\.bad/)
})

test('rate limiting pauses one engine, but subsequent queries still have a fallback', async () => {
  const { requests, search } = fixture(url => url.hostname === 'www.bing.com'
    ? new Response('', { status: 429 }) : new Response(heading('https://example.org/news', '科技新闻')))
  assert.match(await search('科技'), /科技新闻/)
  assert.match(await search('新闻'), /科技新闻/)
  assert.deepEqual(requests.map(([host]) => host), ['www.bing.com', 'cn.bing.com', 'cn.bing.com'])
})

test('invalid scopes never trigger a broader network search and fan-out stays bounded', async () => {
  const { requests, search } = fixture(() => new Response('no results'))
  for (const query of ['  ', 'site: robot', 'site:user:password@example.org robot', 'robot after:2026-02-30',
    'robot after:2026-12-30 before:2026-12-22']) {
    assert.match(await search(query), /^联网搜索失败/)
  }
  assert.deepEqual(requests, [])
  const scopes = Array.from({ length: 20 }, (_, i) => 'site:news' + i + '.example').join(' OR ')
  assert.match(await search('robot ' + scopes), /^联网搜索失败/)
  assert.equal(requests.length, 5)
})

test('a provider outage leaves partial results intact and cancellation also stops unresponsive reads', async () => {
  const { search } = fixture(url => url.searchParams.get('q').includes('site:one.example')
    ? new Response(heading('https://one.example/robot', 'Robot news'))
    : new Response('', { status: 503 }))
  assert.match(await search('robot site:one.example OR site:two.example'), /Robot news/)
  const controller = new AbortController()
  const load = createTsLoader({}, { fetch: () => new Promise(() => {}) })
  const { webSearchTool } = load('src/main/tools/webTools.ts')
  const pending = load('src/main/runtime/toolContext.ts').withToolSignal(controller.signal,
    () => webSearchTool.invoke({ query: 'robot' }))
  await new Promise(resolve => setImmediate(resolve))
  controller.abort(new Error('cancelled'))
  await assert.rejects(pending, /cancelled/)
})

test('a search miss allows a bounded same-site index lookup only when public reads are allowed', async () => {
  for (const mode of ['allowed', 'disabled', 'approval', 'redirect']) {
    const pages = []
    const load = createTsLoader({
      '../runtime/toolPermissions': {
        isToolAllowed: name => name === 'fetch_url' && mode !== 'disabled',
        requiresToolConfirmation: () => mode === 'approval',
      },
      '../runtime/reportImageRequest': { requestReportImage: async url => {
        pages.push(url)
        if (mode === 'redirect') return Response.redirect('https://bad.example/sitemap.xml')
        if (pages.length === 1) return new Response('<sitemapindex><sitemap><loc>https://one.example/sitemap-release.xml</loc></sitemap></sitemapindex>')
        return new Response('<urlset><url><loc>https://bad.example/robot</loc></url><url><loc>https://one.example/robot-release</loc></url></urlset>')
      } },
    }, { fetch: async url => {
      if (new URL(url).hostname === 'www.bing.com') return rss(item('https://bad.example/', 'Robot'))
      return new Response('no results')
    } })
    const result = await load('src/main/tools/webTools.ts').webSearchTool.invoke({ query: 'Robot release site:one.example' })
    if (mode === 'allowed') {
      assert.deepEqual(pages, ['https://one.example/sitemap.xml', 'https://one.example/sitemap-release.xml'])
      assert.match(result, /站点地图[\s\S]+https:\/\/one.example\/robot-release/)
    } else {
      assert.equal(pages.length, mode === 'redirect' ? 1 : 0)
      assert.match(result, /^联网搜索失败.*没有符合/)
    }
    assert.doesNotMatch(result, /bad\.example/)
  }
})

test('site indexes keep a single matching documentation translation and honor explicit paths', async () => {
  const load = createTsLoader({
    '../runtime/toolPermissions': { isToolAllowed: () => true, requiresToolConfirmation: () => false },
    '../runtime/reportImageRequest': { requestReportImage: async () => new Response('<urlset>' +
      ['de', 'en', 'zh-CN'].map(lang => '<url><loc>https://one.example/docs/' + lang + '/robot</loc></url>').join('') + '</urlset>') },
  }, { fetch: async () => new Response('no results') })
  const { webSearchTool } = load('src/main/tools/webTools.ts')
  for (const [query, lang] of [['robot', 'en'], ['查找 robot', 'zh-CN'], ['robot site:one.example/docs/de', 'de']]) {
    const result = await webSearchTool.invoke({ query: query.includes('site:') ? query : query + ' site:one.example' })
    assert.deepEqual(result.match(/^https?:\/\/\S+$/gm), ['https://one.example/docs/' + lang + '/robot'])
  }
})

test('dated searches use first-party feeds only with read permission and rerank cached public entries', async () => {
  for (const approval of [false, true]) {
    const requests = []
    const load = createTsLoader({
      '../runtime/toolPermissions': { isToolAllowed: () => true, requiresToolConfirmation: () => approval },
    }, { fetch: async (url, options) => {
      requests.push(url)
      if (approval) return new Response(heading('https://openai.com/news/one', 'Robot news'))
      assert.equal(options.redirect, 'error')
      const entry = (title, day) => item('https://openai.com/news/' + title, title)
        .replace('</item>', '<pubDate>Wed, ' + day + ' Dec 2026 00:00:00 GMT</pubDate></item>')
      return rss(entry('Robot', 23), entry('Robot-old', 16), entry('Agent', 24), item('https://other.example/Robot', 'Robot'))
    } })
    const { webSearchTool } = load('src/main/tools/webTools.ts')
    const search = topic => webSearchTool.invoke({ query: 'site:openai.com ' + topic + ' after:2026-12-22 before:2026-12-30' })
    const result = await search('Robot')
    if (approval) {
      assert.equal(new URL(requests[0]).hostname, 'cn.bing.com')
      assert.match(result, /Robot news/)
    } else {
      assert.match(result, /发布于 2026-12-23/)
      assert.doesNotMatch(result, /Robot-old|other.example/)
      assert.match(await search('Agent'), /发布于 2026-12-24/)
      assert.deepEqual(requests, ['https://openai.com/news/rss.xml'])
    }
  }
})

test('GitHub release discovery limits requests to indexed repositories and verifies links and publication dates', async () => {
  const release = (repo, day, version) => ({
    html_url: 'https://github.com/' + repo + '/releases/tag/' + version,
    tag_name: version, published_at: day + 'T12:00:00Z',
  })
  const paths = []
  const { search } = fixture(url => {
    paths.push(url.hostname + url.pathname)
    if (url.pathname === '/search/repositories') return Response.json({ items:
      ['One/NewTool', 'bad/Other', '../NewTool', 'More/NewTool', 'Two/NextTool'].map(full_name => ({ full_name })) })
    if (url.pathname.includes('/One/')) return Response.json([
      release('One/NewTool', '2026-12-28', 'v3'), release('One/NewTool', '2026-12-27', 'v2'),
      release('One/NewTool', '2025-01-01', 'old'), release('bad/NewTool', '2026-12-26', 'unrelated'),
    ])
    return Response.json([release('Two/NextTool', '2026-12-24', 'v1')])
  })
  const result = await search('site:github.com/releases OR site:github.com inurl:releases NewTool NextTool after:2026-12-22 before:2026-12-30')
  assert.deepEqual(paths, ['api.github.com/search/repositories', 'api.github.com/repos/One/NewTool/releases', 'api.github.com/repos/Two/NextTool/releases'])
  assert.match(result, /1\. One\/NewTool · v3[\s\S]*2\. Two\/NextTool · v1[\s\S]*3\. One\/NewTool · v2/)
  assert.doesNotMatch(result, /old|unrelated/)
  paths.length = 0
  const exact = await search('site:github.com/One/NewTool/releases after:2026-12-27 before:2026-12-30')
  assert.deepEqual(paths, ['api.github.com/repos/One/NewTool/releases'])
  assert.match(exact, /One\/NewTool · v3/)
  assert.doesNotMatch(exact, /old|unrelated/)
})
