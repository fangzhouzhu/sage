import assert from 'node:assert/strict'
import test from 'node:test'
import os from 'node:os'
import { setTimeout as wait } from 'node:timers/promises'
import { createTsLoader } from './lib/load-typescript.mjs'

const { orderedTools } = createTsLoader()('src/main/runtime/parallelTools.ts')
const call = (id, name = 'web_search', args = { query: id }) =>
  ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } })
const search = (fetch, signal) => {
  const load = createTsLoader({}, { fetch })
  const { webSearchTool } = load('src/main/tools/webTools.ts')
  const run = () => webSearchTool.invoke({ query: 'site:example.org agent' })
  return signal ? load('src/main/runtime/toolContext.ts').withToolSignal(signal, run) : run()
}

test('live search rows finish independently while the model gets ordered tool IDs', async () => {
  const rows = [], results = [], steps = [], previews = [], tokens = []
  const noop = () => {}
  const definitions = createTsLoader()('src/main/openaiCompatible.ts')
  const load = createTsLoader({
    electron: { app: { getPath: () => os.tmpdir(), isPackaged: true } },
    './tools': { allTools: [{ name: 'web_search' }] }, './rag': {},
    './tools/policy': { summarizeToolPolicies: () => '' },
    './runtime/trace': { recordTrace: noop }, './runtime/logger': { writeAppLog: noop },
    './openaiCompatible': { ...definitions, invokeOpenAICompatibleChat: async ({ messages, onContent }) => {
      if (messages.at(-1).role !== 'tool') {
        const content = '<think>private</think>我会核对两份公告。'
        onContent(content)
        return { content, toolCalls: ['slow', 'fast'].map(id => call(id)) }
      }
      assert.deepEqual(Array.from(messages.slice(-2), m => [m.tool_call_id, m.content]),
        [['slow', 'slow page'], ['fast', 'fast page']])
      onContent('完成')
      return { content: '完成', toolCalls: [] }
    } },
    './runtime/ToolExecutor': { executeTool: async (_name, {query}) => {
      if (query === 'slow') await wait(25)
      return { result: query + ' page' }
    } },
  })
  const { pairToolRuns } = load('src/renderer/src/messagePresentation.ts')
  const agent = load('src/main/agent.ts')
  agent.applyModelSettings({ agentProvider: 'openai-compatible' })
  await agent.chatWithAgent([], '执行下一步', text => tokens.push(text), assert.fail, assert.fail, undefined, null, undefined, {
    webOnly: true, onStep: text => steps.push(text), onPreview: text => previews.push(text),
    onWebStart(toolName, input) {
      assert.deepEqual(steps, ['我会核对两份公告。'])
      assert.deepEqual(tokens, [])
      const callId = String(rows.length)
      rows.push({ toolName, input, callId })
      return result => {
        results.push({ toolName, result, callId })
        if (results.length === 1) {
          assert.deepEqual(Array.from(pairToolRuns(rows, results), r => r.result), [undefined, 'fast page'])
        }
      }
    },
  })
  assert.deepEqual(Array.from(pairToolRuns(rows, results), r => r.result), ['slow page','fast page'])
  assert.deepEqual(steps, ['我会核对两份公告。'])
  assert.deepEqual(previews, ['我会核对两份公告。', '完成'])
  assert.deepEqual(tokens, ['完成'])
})

test('four independent searches can overlap but never overtake a write or approval', async () => {
  const batch = ['a','b','c','d','e'].map(id => call(id))
  batch.push(call('write', 'write_file'), call('f'), call('g'))
  for (const allowed of [false, true]) {
    let active = 0, peak = 0
    const results = []
    await orderedTools(batch, undefined, async item => {
      if (item.id === 'write') {
        assert.equal(active, 0)
        assert.equal(results.length, 5)
      }
      peak = Math.max(peak, ++active)
      await wait(item.id === 'a' ? 30 : 1)
      active--
      return 'result-' + item.id
    }, (item, result) => {
      assert.equal(result, 'result-' + item.id)
      results.push(item.id)
    }, () => false, name => allowed && name === 'web_search')
    assert.equal(peak, allowed ? 4 : 1)
    assert.deepEqual(results, batch.map(item => item.id))
  }
})

test('same-origin fetches use at most two slots and abort prevents the next batch', async () => {
  const controller = new AbortController()
  const started = []
  const calls = [1,2,3,4].map(i => call(String(i), 'fetch_url', { url: 'https://example.org/' + i }))
  await assert.rejects(orderedTools(calls, controller.signal, async item => {
    started.push(item.id)
    await wait(5)
    controller.abort()
  }, assert.fail, () => false, () => true), /abort/i)
  assert.deepEqual(started, ['1','2'])
})

test('a slow primary loses to a valid fallback and irrelevant domains cannot win', async () => {
  const start = performance.now()
  let cancelled = false
  const result = await search(async (url, {signal}) => {
    if (new URL(url).hostname === 'cn.bing.com') {
      try { await wait(5000, undefined, { signal }) } finally { cancelled = signal.aborted }
    }
    return new Response('<rss><channel><item><title>Agent noise</title><link>https://other.example.org.bad/item</link></item>' +
      '<item><title>Agent update</title><link>https://news.example.org/post</link></item></channel></rss>')
  })
  await wait(0)
  assert.match(result, /Agent update/)
  assert.doesNotMatch(result, /Agent noise/)
  assert.equal(cancelled, true)
  console.log('Slow primary cancelled after', Math.round(performance.now() - start), 'ms')
})

test('failed providers retain diagnostics and cancellation prevents fallback', async () => {
  const result = await search(async () => new Response('', { status: 503 }))
  assert.match(result, /联网搜索失败.*Bing 网页 HTTP 503.*Bing HTTP 503/)
  const controller = new AbortController()
  let starts = 0
  const pending = search(async (_url, {signal}) => {
    starts++
    await wait(5000, undefined, { signal })
  }, controller.signal)
  await wait(5)
  controller.abort()
  await assert.rejects(pending, /abort/i)
  assert.equal(starts, 1)
})

test('a slow first search does not block slot reuse or reorder the results', async () => {
  const batch = Array.from({ length: 8 }, (_, i) => call(String(i)))
  let unblock
  const first = new Promise(resolve => { unblock = resolve })
  const started = [], results = []
  const run = orderedTools(batch, undefined, async item => {
    started.push(item.id)
    if (item.id === '0') await first
    return item.id
  }, (_, value) => results.push(value), () => false, () => true)
  await new Promise(resolve => setImmediate(resolve))
  unblock()
  assert.deepEqual(started, batch.map(item => item.id))
  assert.deepEqual(results, [])
  await run
  assert.deepEqual(results, started)
})

test('cancellation or a thrown search drains the active reads without starting queued work', async () => {
  for (const abort of [true, false]) {
    const batch = Array.from({ length: 8 }, (_, i) => call(String(i)))
    const controller = new AbortController()
    const finished = []
    await assert.rejects(orderedTools(batch, controller.signal, async item => {
      if (item.id === '2') {
        await wait(1)
        if (abort) controller.abort()
        else throw new Error('failed search')
      } else {
        await wait(25)
        finished.push(item.id)
      }
      return item.id
    }, assert.fail, () => false, () => true), abort ? /abort/i : /failed search/)
    assert.deepEqual(finished.sort(), ['0', '1', '3'])
  }
})

if (process.argv.includes('--bench')) test('offline search replay', async () => {
  // Compare the previous fixed batches with the rolling window at the same concurrency.
  const mixed = [500, 40, 40, 40, 400, 40, 40, 40].map((ms, i) => call(String(i), 'web_search', { query: String(i), ms }))
  for (const rolling of [false, true]) {
    const start = performance.now()
    for (const group of rolling ? [mixed] : [mixed.slice(0, 4), mixed.slice(4)]) {
      await orderedTools(group, undefined, item => wait(JSON.parse(item.function.arguments).ms),
        () => {}, () => false, () => true)
    }
    console.log(rolling ? 'rolling 8' : 'fixed 8', Math.round(performance.now() - start), 'ms')
  }
  // Recorded durations of one four-query turn, scaled down 10x for offline replay.
  const durations = [11190, 10749, 10434, 10667]
  for (const parallel of [false, true]) {
    const start = performance.now()
    await orderedTools(durations.map((_, i) => call(String(i))), undefined,
      item => wait(durations[Number(item.id)] / 10), () => {}, () => false, () => parallel)
    console.log(parallel ? 'parallel' : 'serial', Math.round(performance.now() - start), 'ms')
  }
})
