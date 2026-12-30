import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createTsLoader } from './lib/load-typescript.mjs'

function fixture(t, mocks = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sage-research-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const load = createTsLoader({
    electron: { app: { getPath: () => root, getAppPath: () => process.cwd(), isPackaged: false } },
    '../storage': { isRestorePending: () => false },
    ...mocks,
  })
  return { load, root, create: load('src/main/runtime/chatResearch.ts').createChatResearch }
}

test('only explicit data work and public research opt in; time range crosses calendar boundaries', t => {
  const { load } = fixture(t)
  const { wantsChatResearch } = load('src/main/runtime/commandRouting.ts')
  for (const query of ['运行 Python 统计这些数据', '用 Node.js 去重', '执行 Get-Date', '调研最近 7 天 GitHub 热门开源项目，生成 PDF'])
    assert.equal(wantsChatResearch(query), true, query)
  for (const query of ['如何运行 Python', '请运行 python script.py', '不要执行命令，调研最新消息', '只回复运行 Python', '修改当前项目', '你好'])
    assert.equal(wantsChatResearch(query), false, query)
  const { resolveTaskStrategy } = load('src/main/runtime/taskStrategy.ts')
  assert.match(resolveTaskStrategy('调研最近七天动态', new Date(2027, 0, 2)).timeScope, /2026-12-27 至 2027-01-02/)
})

test('no shell escape, workspace flags, cross-scope usage or implicit consent even for a valid script', async t => {
  const { load, create } = fixture(t)
  const { setApprovalMode, withApprovalScope } = load('src/main/runtime/approvalMode.ts')
  const { defaultToolPermissions, withToolPermissions } = load('src/main/runtime/toolPermissions.ts')
  const chat = create('session')
  assert.equal((await chat.run({ command: 'Get-Date' })).status, 'completed')
  setApprovalMode('full')
  for (const args of [{ command: 'Get-Date; whoami' }, { command: 'Get-Date', stdin: 'x' },
    { command: 'node -', cwd: '.', stdin: '1' }, { command: 'python -c whoami' },
    { command: 'node -', stdin: '中'.repeat(6000) }, { command: 'node -' }]) await assert.rejects(chat.run(args))
  await withApprovalScope('task', async () => {
    assert.equal(create('session'), undefined)
    await assert.rejects(chat.run({ command: 'Get-Date' }))
  })
  await withToolPermissions({ ...defaultToolPermissions, enabledToolNames: ['fetch_url'] }, async () => {
    assert.equal(create('session'), undefined)
    await assert.rejects(chat.run({ command: 'node -', stdin: '1' }))
  })
  setApprovalMode('ask')
  const script = { command: 'node -', stdin: 'console.log(42)' }
  await assert.rejects(chat.run(script), /需要用户确认/)
  const result = await chat.run(script, { confirm: async request => {
    assert.ok(request.preview.includes(script.stdin))
    assert.deepEqual([...request.policy.risk], ['system'])
    return false
  } })
  assert.equal(result.status, 'cancelled')
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(chat.run(script, { signal: controller.signal }), /abort/i)
})

test('Windows data scripts see only records, no workspace, child process or inherited secret', { skip: process.platform !== 'win32' }, async t => {
  const { root, create, load } = fixture(t)
  const secret = path.join(root, 'private.txt')
  fs.writeFileSync(secret, 'must not leak')
  const input = '中文");throw Error("injection"); //\n\''
  const chat = create('session', [{ title: input, url: 'https://example.com/', host: 'example.com', excerpt: 'x', fetchedAt: 1 }])
  const file = JSON.stringify(secret)
  const node = await chat.run({ command: 'node -', stdin: [
    'console.log(records[0].title)',
    'if(process.env.PATH || process.env.NODE_OPTIONS) throw Error("environment")',
    'try { require("fs").readFileSync(' + file + '); process.exit(2) } catch {}',
    'try { require("child_process").execFileSync("whoami"); process.exit(3) } catch {}',
  ].join('\n') })
  assert.equal(node.status, 'completed', node.result)
  assert.ok(JSON.parse(node.result).output.includes(input))
  try { load('src/main/runtime/restrictedNode.ts').pythonLauncher() }
  catch { t.diagnostic('No supported Python installation'); return }
  const python = await chat.run({ command: 'python -', stdin: [
    'import json, statistics, datetime', 'print(records[0]["title"])',
    'try:', '    open(' + file + ')', '    raise Exception("unexpected host access")', 'except OSError: pass',
  ].join('\n') })
  assert.equal(python.status, 'completed', python.result)
  assert.ok(JSON.parse(python.result).output.replaceAll('\r\n', '\n').includes(input), python.result)
})

test('interactive model plans before real date and weekly lookup, shares duplicate public reads, keeps script records local', async t => {
  const calls = [], steps = []
  let round = 0, source = ''
  const noop = () => {}
  const definitions = createTsLoader()('src/main/openaiCompatible.ts')
  const call = (id, name, args) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } })
  const { load } = fixture(t, {
    './tools': { allTools: [{ name: 'fetch_url' }] }, './rag': {},
    './tools/policy': { summarizeToolPolicies: () => '' },
    './runtime/trace': { recordTrace: noop }, './runtime/logger': { writeAppLog: noop },
    './projectCommandRunner': { runProjectCommand: async (command, options) => {
      assert.equal(command, 'node -')
      assert.equal(options.dataOnly, true)
      source = options.stdin
      return { status: 'completed', output: '2' }
    } },
    './runtime/ToolExecutor': { executeTool: async (name, args) => {
      assert.equal(name, 'fetch_url')
      assert.equal(args.publicOnly, true)
      calls.push(args.url)
      const result = '网页标题: 示例\n链接: ' + args.url + '\n正文: ' + '公开网页内容'.repeat(20)
      return { status: 'completed', args, result }
    } },
    './openaiCompatible': { ...definitions, invokeOpenAICompatibleChat: async ({ tools, messages }) => {
      assert.ok(tools.some(tool => tool.function.name === 'run_project_command'))
      if (++round === 1) {
        assert.ok(tools.some(tool => tool.function.name === 'update_plan'))
        assert.ok(!messages.some(m => m.role === 'tool'))
        return { content: '', toolCalls: [
          call('plan', 'update_plan', { current: 1, steps: ['确认日期与发布记录', '汇总去重'], message: '我会先确认近 7 天的日期范围，再对照 GitHub 周榜和发布记录，汇总去重后的来源。' }),
          call('date', 'run_project_command', { command: 'Get-Date' }),
          call('weekly', 'fetch_url', { url: 'https://github.com/trending?since=weekly' }),
        ] }
      }
      if (round === 2) {
        assert.match(messages.find(m => m.tool_call_id === 'date').content, /Get-Date/)
        assert.match(messages[0].content, /第 1\/2 阶段/)
        return { content: '核对原始发布记录。', toolCalls: ['a', 'b'].map(id =>
          call(id, 'fetch_url', { url: 'https://example.org/news#' + id, publicOnly: false })) }
      }
      if (round === 3) return { content: '统计来源。', toolCalls: [
        call('next', 'update_plan', { current: 2, message: '原始记录已取得。我会统计不同来源。' }),
        call('count', 'run_project_command', { command: 'node -', stdin: 'console.log(records.length)' })] }
      return { content: '参考 https://example.org/news', toolCalls: [] }
    } },
  })
  const agent = load('src/main/agent.ts')
  agent.applyModelSettings({ agentProvider: 'openai-compatible' })
  await agent.chatWithAgent([], '调研最近 7 天 GitHub 热门项目，整理来源', noop, noop, noop, undefined, null, undefined,
    { session: 'demo', researchChat: true, onStep: text => steps.push(text) })
  assert.deepEqual(calls, ['https://github.com/trending?since=weekly', 'https://example.org/news#a'])
  assert.match(steps[0], /确认近 7 天的日期范围.*GitHub/)
  assert.equal((source.match(/公开网页内容/g) ?? []).length, 40)
  assert.equal(steps.length, 2)
  assert.match(steps[1], /统计不同来源/)
  assert.equal(round, 4)
})

test('script budget and output truncation apply per turn and data is never shared across sessions', async t => {
  const scripts = []
  const { create } = fixture(t, { './projectCommandRunner': { runProjectCommand: async (_, options) => {
    scripts.push(options.stdin)
    assert.equal(options.timeoutMs, 8000)
    return { output: 'x'.repeat(13000), status: 'completed' }
  } } })
  const chat = create('one', [{ title: 'private turn', excerpt: 'example' }])
  const input = { command: 'node -', stdin: 'console.log(records.length)' }
  for (let i = 0; i < 4; i++) {
    const receipt = JSON.parse((await chat.run(input)).result)
    assert.equal(receipt.outputTruncated, true)
    assert.ok(receipt.output.length < 12100)
  }
  await assert.rejects(chat.run(input), /次数/)
  await create('two').run(input)
  assert.equal(scripts.length, 5)
  assert.match(scripts[0], /private turn/)
  assert.doesNotMatch(scripts[4], /private turn/)
})

test('public research refuses local addresses, private redirects and oversized responses', async () => {
  const { fetchUrlTool } = createTsLoader()('src/main/tools/webTools.ts')
  assert.match(await fetchUrlTool.invoke({ url: 'http://127.0.0.1/', publicOnly: true }), /^网页抓取失败/)
  const requests = []
  const load = createTsLoader({
    '../runtime/reportImageRequest': { requestReportImage: async url => {
      requests.push(url)
      if (url.endsWith('/redirect')) return new Response('', { status: 302, headers: { location: 'http://localhost/' } })
      if (url.includes('localhost')) throw new Error('local address')
      return new Response('x'.repeat(3 * 1024 * 1024 + 1))
    } },
  })
  const read = url => load('src/main/tools/webTools.ts').fetchUrlTool.invoke({ url, publicOnly: true })
  assert.match(await read('https://example.org/redirect'), /local address/)
  assert.equal(requests[1], 'http://localhost/')
  assert.match(await read('https://example.org/huge'), /超过 3 MiB/)
})
