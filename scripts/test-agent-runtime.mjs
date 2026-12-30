import test from 'node:test'
import assert from 'node:assert/strict'
import { createTsLoader } from './lib/load-typescript.mjs'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const load = createTsLoader()
const { AgentRuntime, newRun, validBatch } = load('src/main/runtime/agentRuntime.ts')
const call = (id, args = { filePath: 'a', content: 'one' }, name = 'write_file') =>
  ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } })
const limits = { rounds: 2, calls: 2 }

test('one receipt per attempt, stable IDs across persisted retries and no repeated writes', async () => {
  const runtime = new AgentRuntime(newRun())
  const writes = []
  const invoke = async args => { writes.push(args); return 'ok' }
  assert.ok(runtime.nextRound(limits))
  const first = await runtime.dispatch(call('a'), limits, invoke)
  const resumed = new AgentRuntime(JSON.parse(JSON.stringify(runtime.state)))
  assert.ok(resumed.nextRound(limits))
  assert.equal((await resumed.dispatch(call('a'), limits, invoke)).status, 'duplicate')
  assert.equal((await resumed.dispatch(call('b', { content: 'one', filePath: 'a' }), limits, invoke)).status, 'duplicate')
  assert.equal(writes.length, 1)
  assert.equal(first.stepId, resumed.state.steps[0].stepId)
  assert.equal(first.attempt,1)
  assert.ok(Number.isFinite(first.timestamp))
  assert.equal(resumed.state.steps[1].attempt,2)
  assert.deepEqual(JSON.parse(JSON.stringify(first.payload)),{tool:'write_file',round:1})
  assert.equal(new Set(resumed.state.steps.map(step => step.stepId)).size, 3)
  assert.equal(resumed.state.calls, 1)
  assert.equal(resumed.nextRound(limits), false)
})

test('malformed batches, incomplete JSON and cancelled or timed-out execution fail closed', async () => {
  assert.equal(validBatch([call('x'), call('x')]), false)
  const controller = new AbortController()
  const runtime = new AgentRuntime(newRun(), controller.signal)
  let count = 0
  const bad = call('bad')
  bad.function.arguments = '{"unfinished":'
  assert.equal(validBatch([call('write'), bad]), false)
  assert.equal((await runtime.dispatch(bad, limits, async () => count++)).status, 'invalid')
  assert.equal(count, 0)
  const never = async () => new Promise(() => {})
  const result = await runtime.dispatch(call('timeout'), limits, never, { timeoutMs: 10 })
  assert.equal(result.status, 'timeout')
  const pending = runtime.dispatch(call('stop', { filePath: 'b' }), limits, never)
  setImmediate(() => controller.abort(new Error('stop')))
  await assert.rejects(pending, /stop/)
  assert.equal(runtime.state.steps.at(-1).status, 'cancelled')
})

const definitions = load('src/main/openaiCompatible.ts')
test('provider schemas reflect runtime validation', () => {
  const { toolSchemas } = load('src/main/tools/schemas.ts')
  for (const { function: fn } of definitions.OPENAI_COMPATIBLE_TOOLS) {
    assert.deepEqual(Object.keys(fn.parameters.properties), Object.keys(toolSchemas[fn.name].shape))
  }
  const read = definitions.OPENAI_COMPATIBLE_TOOLS.find(t => t.function.name === 'read_file')
  const limit = read.function.parameters.properties.limit.maximum
  assert.equal(limit, 1000)
  assert.equal(toolSchemas.read_file.safeParse({ filePath: 'a', limit: limit + 1 }).success, false)
})

const noop = () => {}

test('independent page reads overlap in pairs only when approvals allow it and publish in order', async () => {
  const { orderedTools } = load('src/main/runtime/parallelTools.ts')
  const calls = ['a','b','c'].map(id => ({id, function:{name:'fetch_url', arguments:id}}))
  for (const allowed of [true,false]) {
    let active = 0, peak = 0
    const results = []
    await orderedTools(calls, undefined, async ({id}) => {
      peak = Math.max(peak, ++active)
      if (id === 'a') await new Promise(resolve => setImmediate(resolve))
      active--
      return id
    }, (_, value) => results.push(value), () => false, () => allowed)
    assert.equal(peak, allowed ? 2 : 1)
    assert.deepEqual(results, ['a','b','c'])
  }
})

test('online agent previews public text before completion without committing tool introductions', async () => {
  const previews = [], tokens = [], steps = []
  let round = 0
  const model = async ({ onContent }) => {
    if (!round++) {
      onContent('<think>private</think>先检查文件。<tool_call>private')
      assert.deepEqual(previews, ['先检查文件。'])
      return { content: '先检查文件。', toolCalls: [call('first')] }
    }
    onContent('已完成')
    assert.deepEqual(previews, ['先检查文件。', '已完成'])
    assert.deepEqual(tokens, [])
    return { content: '已完成。', toolCalls: [] }
  }
  const local = createTsLoader({
    electron: { app: { getPath: () => os.tmpdir(), isPackaged: true } },
    './tools': { allTools: [{ name: 'write_file' }] }, './rag': {},
    './tools/policy': { summarizeToolPolicies: () => '' },
    './runtime/trace': { recordTrace: noop },
    './runtime/logger': { writeAppLog: noop },
    './openaiCompatible': { ...definitions, invokeOpenAICompatibleChat: model },
    './runtime/ToolExecutor': { executeTool: async () => ({ result: 'ok' }) },
  })
  const agent = local('src/main/agent.ts')
  agent.applyModelSettings({ agentProvider: 'openai-compatible' })
  await agent.chatWithAgent([], '执行下一步', text => tokens.push(text), noop, noop, undefined, null, undefined,
    { onPreview: text => previews.push(text), onStep: text => steps.push(text) })
  assert.deepEqual(steps, ['先检查文件。'])
  assert.deepEqual(tokens, ['已完成。'])
})
test('a text-only PDF draft is redirected once, never previewed, and only its short receipt is emitted', async () => {
  const tokens = [], steps = [], previews = []
  const file = path.join(os.tmpdir(), 'weekly.pdf')
  const args = { title: '周报', content: '完整正文'.repeat(100), filePath: file }
  let round = 0, writes = 0
  const local = createTsLoader({
    electron: { app: { getPath: () => os.tmpdir(), isPackaged: true } },
    './tools': { allTools: [{ name: 'generate_pdf' }] }, './rag': {},
    './tools/policy': { summarizeToolPolicies: () => '' },
    './runtime/trace': { recordTrace: noop }, './runtime/logger': { writeAppLog: noop },
    './artifactValidation': {
      artifactPathFromToolResult: name => name === 'generate_pdf' ? file : null,
      verifyTaskArtifacts: async () => ({ checks: [{ path: file, ok: true, pages: 3 }] }),
    },
    './openaiCompatible': { ...definitions, invokeOpenAICompatibleChat: async ({ tools, onContent }) => {
      if (++round === 1) {
        onContent(args.content)
        return { content: args.content, toolCalls: [] }
      }
      if (round === 2) {
        assert.deepEqual(Array.from(tools, t => t.function.name), ['generate_pdf'])
        return { content: '我会整理成周报。', toolCalls: [call('report', args, 'generate_pdf')] }
      }
      onContent(args.content)
      return { content: args.content, toolCalls: [] }
    } },
    './runtime/ToolExecutor': { executeTool: async (name, input) => {
      assert.equal(name, 'generate_pdf')
      assert.equal(input.content, args.content)
      writes++
      return { result: 'PDF 已生成：' + file, args: input }
    } },
  })
  const agent = local('src/main/agent.ts')
  agent.applyModelSettings({ agentProvider: 'openai-compatible' })
  await agent.chatWithAgent([], '根据已有资料生成 PDF 周报', text => tokens.push(text), noop, noop, undefined, null, undefined,
    { onPreview: text => previews.push(text), onStep: text => steps.push(text) })
  assert.equal(writes, 1)
  assert.deepEqual(steps, ['我会整理成周报。'])
  assert.deepEqual(previews, [])
  assert.deepEqual(tokens, ['**3 页 PDF 报告已生成。**\n\n报告主题为《周报》。'])
})

test('parallel research leaves one call for PDF delivery even if the batch exceeds its budget', async () => {
  let reads = 0, writes = 0, round = 0
  const file = path.join(os.tmpdir(), 'research.pdf')
  const local = createTsLoader({
    electron: { app: { getPath: () => os.tmpdir(), isPackaged: true } },
    './tools': { allTools: [{ name: 'fetch_url' }, { name: 'generate_pdf' }] }, './rag': {},
    './tools/policy': { summarizeToolPolicies: () => '' },
    './runtime/trace': { recordTrace: noop }, './runtime/logger': { writeAppLog: noop },
    './artifactValidation': {
      artifactPathFromToolResult: name => name === 'generate_pdf' ? file : null,
      verifyTaskArtifacts: async () => ({ checks: [{ path: file, ok: true, pages: 2 }] }),
    },
    './openaiCompatible': { ...definitions, invokeOpenAICompatibleChat: async ({ tools }) => {
      if (!round++) return { content: '我会核对来源。', toolCalls: Array.from({ length: 25 }, (_, i) =>
        call('read-' + i, { url: 'https://example.org/' + i }, 'fetch_url')) }
      assert.deepEqual(Array.from(tools, t => t.function.name), ['generate_pdf'])
      return { content: '我会生成报告。', toolCalls: [
        call('pdf', { title: '周报', content: '[原文](https://example.org/1)', filePath: file }, 'generate_pdf'),
      ] }
    } },
    './runtime/ToolExecutor': { executeTool: async (name, args) => {
      if (name === 'fetch_url') {
        reads++
        return { result: '网页标题: 新闻\n链接: ' + args.url + '\n正文: ' + '报告中的更新'.repeat(20), args }
      }
      writes++
      return { result: 'PDF 已生成：' + file, args }
    } },
  })
  const agent = local('src/main/agent.ts')
  agent.applyModelSettings({ agentProvider: 'openai-compatible' })
  const output = await agent.chatWithAgent([], '调研产品更新，生成 PDF 周报', noop, noop, noop)
  assert.equal(reads, 23)
  assert.equal(writes, 1)
  assert.equal(round, 2)
  assert.match(output, /2 页 PDF 报告已生成/)
  assert.doesNotMatch(output, /尚未通过核对/)
})

test('silent steps summarize actual prior web receipts without leaking tool payloads', () => {
  const { stepNote } = load('src/main/runtime/chatPreview.ts')
  const page = '搜索关键词: robot\n1. 新闻\nhttps://example.org/news'
  const note = stepNote('<think>private</think>\n{"args":"private"}', 'fetch_url', [page, page])
  assert.match(note, /1 条候选链接.*查看原文/)
  assert.doesNotMatch(note, /private|example/)
  assert.match(stepNote('', 'web_search', ['联网搜索失败: 错误']), /没找到/)
  assert.match(stepNote('', 'generate_pdf', ['网页标题: 新闻\n正文: 内容']), /1 个网页.*PDF/)
})

test('finished SSE with a truncated argument object cannot reach a tool', async () => {
  const fragment = { index: 0, id: 'cut', function: { name: 'write_file', arguments: '{"content":"part' } }
  const frame = { choices: [{ delta: { tool_calls: [fragment] }, finish_reason: 'tool_calls' }] }
  const local = createTsLoader({}, { TextDecoder, fetch: async () =>
    new Response('data: ' + JSON.stringify(frame) + '\n\n', { headers: { 'Content-Type': 'text/event-stream' } }) })
  const reply = await local('src/main/openaiCompatible.ts').invokeOpenAICompatibleChat({
    settings: { baseUrl: 'https://mock.invalid/v1', apiKey: 'test' }, model: 'mock',
    messages: [{ role: 'user', content: 'write' }], tools: definitions.OPENAI_COMPATIBLE_TOOLS, onProjectProgress: noop,
  })
  const runtime = new AgentRuntime(newRun())
  const result = await runtime.dispatch(reply.toolCalls[0], limits, () => assert.fail('unexpected write'))
  assert.equal(result.status, 'invalid')
  assert.equal(runtime.state.calls, 0)
})

test('denial, budget exhaustion and failed checkpoints prevent execution', async () => {
  const runtime = new AgentRuntime(newRun())
  let count = 0
  const invoke = async () => count++
  assert.equal((await runtime.dispatch(call('a'), limits, invoke, { authorize: () => 'denied' })).status, 'denied')
  assert.equal((await runtime.dispatch(call('b'), { ...limits, calls: 0 }, invoke)).status, 'budget')
  await assert.rejects(runtime.dispatch(call('c'), limits, invoke, {
    before: async () => { throw new Error('checkpoint failed') },
  }), /checkpoint failed/)
  assert.equal(count, 0)
})

test('after a model failure, a restored workflow rejects a new ID for a completed write', async () => {
  const { newWorkflow, runWorkflow } = load('src/main/runtime/taskWorkflow.ts')
  const state = { ...newWorkflow(), phase: 'working' }
  let saved, writes = 0, round = 0
  const host = {
    ready: noop, validateTool: noop, check: () => [], recordTool: noop, event: noop, deliver: noop,
    limits: () => ({ calls: 4, rounds: 4, searches: 1, qualityRetries: 0 }),
    save: async current => { saved = JSON.parse(JSON.stringify(current)) },
    execute: async () => { writes++; return 'ok' },
    model: async () => {
      round++
      if (round === 2) throw new Error('connection lost')
      return round === 4 ? { content: 'done', toolCalls: [] } : { content: '', toolCalls: [call(String(round))] }
    },
  }
  await assert.rejects(runWorkflow(state, host), /connection lost/)
  assert.equal(await runWorkflow(saved, host), 'done')
  assert.equal(writes, 1)
  assert.deepEqual(saved.steps.map(step => step.status), ['completed', 'duplicate'])
})

test('local calls get paired tool IDs and truncated Ollama replies are never executed', async () => {
  let executions = 0
  let round = 0
  async function standardTurn(base,model,messages) {
    if (++round === 1) return {content:'', toolCalls:[call('local-call')]}
    if (round === 3) throw new Error('本地模型的工具参数不完整')
    assert.equal(messages.at(-1).tool_call_id, 'local-call')
    assert.equal(messages.at(-1).tool_call_id, messages.at(-2).tool_calls[0].id)
    return { content:'done', toolCalls:[] }
  }
  const local = createTsLoader({
    electron: { app: { getPath: () => os.tmpdir(), isPackaged: true } },
    './runtime/standardModel': { standardTurn },
    './tools': { allTools: [{ name: 'write_file' }] }, './rag': {},
    './tools/policy': { summarizeToolPolicies: () => '' },
    './runtime/trace': { recordTrace: noop },
    './runtime/logger': { writeAppLog: noop },
    './runtime/ToolExecutor': { executeTool: async () => { executions++; return { result: 'ok' } } },
  })
  const { chatWithAgent } = local('src/main/agent.ts')
  const run = () => chatWithAgent([], '执行下一步', noop, noop, noop, undefined, null, undefined,
    { provider: 'ollama', model: 'mock', webOnly: true })
  assert.equal(await run(), 'done')
  await assert.rejects(run(), /不完整/)
  assert.equal(executions, 1)
})

for (const scenario of ['completed', 'failed', 'cancelled']) {
  test('chat, project and workflow replay the same ' + scenario + ' trajectory', async t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sage-runtime-'))
    t.after(() => fs.rmSync(root, { recursive: true, force: true }))
    const steps = []
    let requests, executions
    const execute = async () => {
      executions++
      if (scenario === 'failed') throw new Error('mock failure')
      return { status: scenario, result: 'ok', output: 'ok', exitCode: 0, durationMs: 1 }
    }
    const model = async () => {
      const next = requests.shift()
      return next ? { toolCalls: [next], content: '' } : { toolCalls: [], content: 'done' }
    }
    const local = createTsLoader({
      electron: { app: { getPath: () => path.join(root, 'data'), getAppPath: () => process.cwd(), isPackaged: true } },
      './tools': { allTools: [{ name: 'write_file' }] }, './rag': {},
      './tools/policy': { summarizeToolPolicies: () => '' },
      './runtime/trace': { createTraceId: () => 'test', recordTrace: noop },
      './runtime/logger': { writeAppLog: (_, scope, msg, receipt) => {
        if (scope === 'project-tool' || scope === 'chat-tool') steps.push(receipt)
      } },
      './openaiCompatible': { ...definitions, invokeOpenAICompatibleChat: model },
      './runtime/ToolExecutor': { executeTool: execute },
      './runtime/projectCommandRunner': { runProjectCommand: execute },
    })
    const agent = local('src/main/agent.ts')
    agent.applyModelSettings({ agentProvider: 'openai-compatible' })
    const project = path.join(root, 'project')
    fs.mkdirSync(project)
    const grant = local('src/main/runtime/projects.ts').openProject(project)
    local('src/main/runtime/workspaces.ts').updateWorkspace(grant.id, { allowWrite: true, allowDelete: true, execution: 'host' })
    const { withProjectRoot } = local('src/main/runtime/projectContext.ts')
    const { newWorkflow, runWorkflow } = local('src/main/runtime/taskWorkflow.ts')
    const chat = () => agent.chatWithAgent([], '执行下一步', noop, noop, noop)
    for (const entry of ['chat', 'project', 'task']) {
      steps.length = executions = 0
      requests = (scenario === 'failed' ? ['a'] : ['a', 'b']).map(id => entry === 'project'
        ? call(id, { command: 'create_file', filePath: 'a', stdin: 'one' }, 'run_project_command') : call(id))
      if (entry === 'chat') await chat()
      if (entry === 'project') await withProjectRoot(project, chat)
      if (entry === 'task') {
        const state = { ...newWorkflow(), phase: 'working' }
        const run = runWorkflow(state, { model, execute, ready: noop, save: noop, validateTool: noop,
          limits: () => ({ calls: 4, rounds: 4, searches: 1, qualityRetries: 0 }),
          check: () => [], recordTool: noop, event: noop, deliver: noop })
        if (scenario === 'cancelled') await assert.rejects(run, { code: 'TOOL_CANCELLED' })
        else await run
        steps.push(...state.steps)
      }
      assert.equal(executions, 1, entry)
      assert.deepEqual(steps.map(s => s.status), scenario === 'completed' ? ['completed', 'duplicate'] : [scenario], entry)
      assert.equal(steps[0].callId, 'a')
      if (scenario === 'cancelled') assert.equal(requests.length, 1, entry)
    }
  })
}

test('simultaneous conversations isolate routes, credentials and thinking across awaits', async () => {
  const requests = []
  const local = createTsLoader({
    electron: { app: { getPath: () => os.tmpdir(), isPackaged: true } },
    './tools': { allTools: [] }, './rag': {}, './runtime/ToolExecutor': {},
    './openaiCompatible': {
      buildCompatibleUserContent: text => text,
      streamOpenAICompatibleChat: async ({ settings, model, thinkingLevel }) => {
        requests.push([settings.apiKey, model, thinkingLevel])
        return 'done'
      },
    },
  })
  const agent = local('src/main/agent.ts')
  const onlineProfiles = ['one', 'two'].map((id, i) => ({
    id, name: id, provider: 'Custom', apiKey: id, baseUrl: 'https://example.invalid/' + id,
    models: ['same'], modelConfigs: { same: { thinking: i ? 'low' : 'high' } },
  }))
  agent.applyModelSettings({ chatModel: 'default', onlineProfiles })
  const run = profileId => agent.withConversationModel({ provider: 'openai-compatible', model: 'same', profileId }, async () => {
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(agent.getChatModel(), 'same')
    assert.equal(agent.getAgentModel(), 'same')
    assert.equal(agent.getRagModel(), 'same')
    assert.equal(agent.describeRouteModel('chat'), profileId + ' · same')
    assert.equal(agent.getModelSettingsSnapshot().activeOnlineProfileId, profileId)
    await agent.chatStream([], '你好', () => {})
  })
  await Promise.all([run('one'), run('two'), agent.withConversationModel({ provider: 'ollama', model: 'A' }, async () => {
    await Promise.resolve()
    assert.equal(agent.getAgentModel(), 'A')
    assert.equal(agent.getAgentProvider(), 'ollama')
  })])
  assert.deepEqual(requests.sort(), [['one', 'same', 'high'], ['two', 'same', 'low']])
  assert.throws(() => run('removed'), /重新选择/)
  assert.equal(agent.getChatModel(), 'default')
})

test('shared loop emits bounded correlated model events and cancels before a new round', async () => {
  const stop = new AbortController()
  const runtime = new AgentRuntime(newRun(),stop.signal)
  const run = async () => {
    for(const round of runtime.rounds(()=>limits)) {
      assert.equal(round,1)
      await runtime.stream(async (_,activity)=>{ activity(); return {content:'private fixture',metadata:{totalTokens:9}} })
      stop.abort()
    }
  }
  await assert.rejects(run(),/abort/i)
  const events = runtime.state.events
  assert.equal(events.at(-1).status,'cancelled')
  assert.equal(events.find(e=>e.status==='completed').payload.tokens,9)
  assert.ok(!JSON.stringify(events).includes('private fixture'))
  for(let i=0;i<150;i++) runtime.event('phase','started')
  assert.equal(events.length,128)
})

test('agent preview refreshes trailing text, links and code without waiting for another token', () => {
  let now = 1000, timer
  const { createChatPreview } = createTsLoader({}, {
    Date: { now: () => now },
    setTimeout: (callback, delay) => { timer = { callback, delay }; return timer },
    clearTimeout: id => { if (id === timer) timer = undefined },
  })('src/main/runtime/chatPreview.ts')
  const previews = []
  const preview = createChatPreview(text => previews.push(text))
  const tick = () => { const event = timer; timer = undefined; now += event.delay; event.callback() }
  preview.append('先说明。<thi')
  preview.append('nk>隐藏内容</think>\n[参考')
  tick()
  assert.deepEqual(previews, ['先说明。'])
  preview.append('链接](https://example.test/)\n\n```js\n')
  preview.append('if (x < 3) return 2')
  assert.ok(timer.delay <= 33)
  tick()
  assert.equal(previews.at(-1), '先说明。\n[参考链接](https://example.test/)\n\n```js\nif (x < 3) return 2')
  preview.append('\n```\n\n' + '正文'.repeat(4100))
  tick()
  preview.append('后续<tool_')
  tick()
  assert.ok(previews.at(-1).endsWith('后续'))
  preview.append('call>秘密</tool_call>\n{"tool":"private"}')
  tick()
  assert.ok(previews.every(value => !/隐藏内容|秘密|private|<tool/.test(value)))
  preview.append('即将关闭')
  preview.close()
  assert.equal(timer, undefined)
})

test('no late draft after abort and no raw tool or interactive envelopes', () => {
  const { createChatPreview } = load('src/main/runtime/chatPreview.ts')
  const controller = new AbortController()
  for (const input of ['[{"name":"tool"}]', '```json\n{"name":"tool"}', '<｜｜DSML｜｜calls>secret', '```sage-ui\nsecret', '<arg_value>secret']) {
    const preview = createChatPreview(assert.fail)
    preview.append(input)
    preview.close()
  }
  const preview = createChatPreview(assert.fail, controller.signal)
  controller.abort()
  preview.append('late')
  preview.close()
})

test('turn planning groups operations by goal, keeps scopes independent and never advances on denial', () => {
  const { createTurnPlan } = load('src/main/runtime/turnPlan.ts')
  const notes = []
  const plan = createTurnPlan(note => notes.push(note))
  const steps = ['核对两份账单的币种', '逐月比较开销', '核对总计']
  const start = { current: 1, steps, message: '我会先检查币种，再逐月对比这两份账单，最后用总额复核差异。' }
  assert.match(plan.update(start, []), /已记录计划/)
  assert.match(plan.update({ ...start, current: 3 }, []), /按顺序/)
  const second = { current: 2, message: '两份账单使用相同币种，可以直接比较各月开销。' }
  assert.match(plan.update(second, [{ status: 'denied' }]), /还没有执行回执/)
  assert.match(plan.update(second, [{ status: 'failed' }]), /未成功/)
  const receipts = [{ status: 'completed' }, { status: 'completed' }]
  plan.before('read_csv', '逐条读取', [])
  plan.before('calculator', '重复操作', [])
  assert.match(plan.update(second, receipts), /已记录计划/)
  assert.match(plan.guidance(receipts), /第 2\/3 阶段.*已有 0 次/)
  assert.match(plan.update(second, receipts), /已记录计划/)
  assert.equal(createTurnPlan(assert.fail).guidance(receipts), '')
  assert.deepEqual(notes, [start.message, second.message])
})

test('without plan metadata, web comparisons and local file processing coalesce adjacent operations', () => {
  const { createTurnPlan } = load('src/main/runtime/turnPlan.ts')
  const notes = []
  const plan = createTurnPlan(note => notes.push(note))
  for (const [name, text] of [
    ['web_search', '我会对照两款相机的规格。'], ['fetch_url', '再读一个网页。'],
    ['read_file', '读取资料。'], ['unit_convert', '我会统一重量单位。'],
    ['calculator', '再算一次。'], ['write_file', '我会把差异整理成表格。'],
    ['write_csv', '写表格。'], ['read_csv', '我会回读并核对表头。'],
  ]) plan.before(name, text, [])
  assert.deepEqual(notes, ['我会对照两款相机的规格。', '我会统一重量单位。', '我会把差异整理成表格。', '我会回读并核对表头。'])
  const count = notes.length
  plan.update({ current: 1, steps: ['a','b'], message: '<think>private</think>' }, [])
  plan.update({ current: 1, steps: ['a','b'], message: '调用', command: 'whoami' }, [])
  assert.equal(notes.length, count)
})
