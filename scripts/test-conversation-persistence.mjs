import test from 'node:test';
import assert from 'node:assert/strict';
import { createTsLoader } from './lib/load-typescript.mjs';
const { trackConversationSave, finishReply } = createTsLoader()('src/renderer/src/conversationPersistence.ts');

test('title generation uses the conversation model and respects a project local pin', async () => {
  const modelSelection = { provider: 'openai-compatible', profileId: 'profile', model: 'chat' }
  let pinned, selected, text = '请设计社区读书会', reply = '标题：“社区读书会策划”'
  const { summarizeConversation } = createTsLoader({
    './storage': {
      getConversationMeta: () => ({ projectId: 'project', modelSelection }),
      firstUserText: () => text,
      projectRunStore: () => ({ local: () => pinned }),
    },
    './agent': {
      withConversationModel: (selection, run) => { selected = selection; return run() },
      draftWithChatModel: async (_, question, signal) => {
        assert.equal(question, text.slice(0, 4000))
        assert.equal(signal.aborted, false)
        if (reply instanceof Error) throw reply
        return reply
      },
    },
  })('src/main/conversationTitle.ts')
  assert.equal(await summarizeConversation('id'), '社区读书会策划')
  assert.equal(selected, modelSelection)
  pinned = 'local-chat'
  text = '长问题'.repeat(2000)
  assert.equal(await summarizeConversation('id'), '社区读书会策划')
  assert.deepEqual({ ...selected }, { provider: 'ollama', model: pinned })
  for (reply of [new Error('offline'), '', 'a\nb', 'x'.repeat(61)]) {
    assert.equal(await summarizeConversation('id'), null)
  }
  selected = undefined
  text = '/local on'
  assert.equal(await summarizeConversation('id'), null)
  assert.equal(selected, undefined)
})

test('title fallback retains the question and late summaries cannot replace edits or renames', () => {
  const { canSummarizeTitle, conversationTooltip, generateTitle } = createTsLoader()('src/renderer/src/types/conversation.ts')
  const prompt = { id: 'first', role: 'user', content: '请为二十人设计两天的社区读书会，给出详细的活动计划和预算安排。' }
  const conv = { title: generateTitle(prompt.content), loaded: true, messages: [prompt] }
  assert.equal(conversationTooltip(conv).title, prompt.content)
  assert.equal(canSummarizeTitle(conv, prompt), true)
  assert.equal(canSummarizeTitle({ ...conv, titleSource: 'manual' }, prompt), false)
  assert.equal(canSummarizeTitle({ ...conv, title: '自定义标题' }, prompt), false)
  assert.equal(canSummarizeTitle({ ...conv, messages: [{ ...prompt, content: prompt.content + '修改' }] }, prompt), false)
  const summarized = { ...conv, titleSource: 'ai', title: '社区读书会计划' }
  assert.equal(conversationTooltip(summarized).title, summarized.title)
  assert.equal(canSummarizeTitle(summarized, prompt), true)
})

test('late reply completion never saves an unloaded index entry or a replacement reply', () => {
  const entry = { id: 'chat', loaded: false, messages: [] }
  assert.equal(finishReply(entry, 'old', {}), undefined)
  const live = { ...entry, loaded: true, messages: [{ id: 'prompt' }, { id: 'reply', isStreaming: true, content: '正文' }] }
  assert.equal(finishReply(live, 'old', {}), undefined)
  const done = finishReply(live, 'reply', { durationMs: 120 })
  assert.equal(done.messages[0], live.messages[0])
  assert.deepEqual({ ...done.messages[1] }, { id: 'reply', isStreaming: false, content: '正文', durationMs: 120 })
  assert.equal(finishReply(done, 'reply', {}), undefined)
})

test('failed saves retain retry snapshot; success clears it and awaited failure still rejects', async () => {
  const pending = new Map(), snapshot = { id: 'chat', content: 'keep me' }, events = [];
  const saved = id => events.push(`saved:${id}`), failed = id => events.push(`failed:${id}`);
  await assert.rejects(trackConversationSave(pending, snapshot, Promise.reject(new Error('disk full')), saved, failed));
  assert.equal(pending.get('chat'), snapshot);
  assert.deepEqual(events, ['failed:chat']);
  await trackConversationSave(pending, snapshot, Promise.resolve(), saved, failed);
  assert.equal(pending.size, 0);
  assert.deepEqual(events, ['failed:chat', 'saved:chat']);
});

test('late completion cannot discard a newer unsaved snapshot', async () => {
  const pending = new Map(), events = [];
  let finish;
  const first = trackConversationSave(pending, { id: 'chat', content: 'old' }, new Promise(resolve => { finish = resolve; }), () => events.push('old saved'), () => {});
  const latest = { id: 'chat', content: 'new' };
  await assert.rejects(trackConversationSave(pending, latest, Promise.reject(new Error('disk full')), () => {}, () => events.push('new failed')));
  finish(); await first;
  assert.equal(pending.get('chat'), latest);
  assert.deepEqual(events, ['new failed']);
});

test('scheduled runs backfill in turn order, update in place and retain ordinary follow-ups', () => {
  const load = createTsLoader()
  const { mergeTaskRuns, isSchedulePrompt } = load('src/renderer/src/taskChat.ts')
  const { toStoredMessage, modelHistory } = load('src/renderer/src/types/conversation.ts')
  const first = { scheduleId: 'news', id: 'a', prompt: '昨日', createdAt: 1, updatedAt: 2,
    status: 'completed', steps: [], result: '**新闻**', outputFiles: [] }
  const second = { ...first, id: 'b', prompt: '今日', createdAt: 5, updatedAt: 6, status: 'running', result: '' }
  const merge = (base, ...tasks) => mergeTaskRuns(base, 'schedule-news', '简报', tasks)
  const chat = merge(undefined, second, { ...first, scheduleId: 'other' })
  assert.equal(chat.id, 'schedule-news')
  assert.equal(chat.messages.length, 2)
  chat.messages.unshift({ role: 'user', id: 'q', createdAt: 3, content: '追问' },
    { role: 'assistant', id: 'r', createdAt: 4, content: '回答' })
  chat.title = '自定义名称'
  const completed = { ...second, status: 'completed', updatedAt: 7, result: '今天的新闻' }
  const history = merge(chat, completed, first, second, first)
  assert.equal(history.title, chat.title)
  assert.equal(history.messages.filter(isSchedulePrompt).length, 2)
  const saved = history.messages.map(toStoredMessage)
  assert.deepEqual(Array.from(modelHistory(saved), m => m.content), ['昨日', '**新闻**', '追问', '回答', '今日', '今天的新闻'])
  assert.equal(merge(history, first, second, completed), history)
  const failed = merge(history, { ...second, updatedAt: 8, status: 'failed', steps: [{ type: 'error', content: '超时' }] })
  assert.equal(failed.messages.length, 6)
  assert.match(failed.messages.at(-1).content, /超时/)
  assert.equal(merge(failed, { ...second, updatedAt: 9, status: 'cancelled' }).messages.at(-1).task.status, 'cancelled')
})

test('bound schedule updates only the originating chat and preserves its history', () => {
  const { runChatId, mergeTaskRuns } = createTsLoader()('src/renderer/src/taskChat.ts')
  const task = { id: 'run', scheduleId: 'daily', scheduleConversationId: 'origin',
    prompt: '汇总', createdAt: 3, updatedAt: 4, status: 'completed', result: '简报', steps: [], outputFiles: [] }
  const chat = { id: 'origin', loaded: true, title: '原话题', updatedAt: 2,
    messages: [{ id: 'first', createdAt: 1, role: 'user', content: '原问题' }, { id: 'second', createdAt: 2, role: 'assistant', content: '回答' }] }
  const other = { ...chat, id: 'another' }
  assert.equal(runChatId(task), chat.id)
  assert.equal(mergeTaskRuns(other, chat.id, '简报', [task]), other)
  assert.equal(mergeTaskRuns(undefined, chat.id, '简报', [task]), undefined)
  const next = mergeTaskRuns(chat, chat.id, '简报', [task])
  assert.equal(next.id, chat.id)
  assert.equal(next.title, chat.title)
  assert.deepEqual(Array.from(next.messages, m => m.content), ['原问题', '回答', '汇总', '简报'])
})

test('ordinary tasks keep one turn through retries, including bookmarks, files and follow-ups', () => {
  const { mergeTaskRuns, isTaskPrompt, runChatId } = createTsLoader()('src/renderer/src/taskChat.ts')
  const task = { id: 'id1', conversationId: 'task-id1', prompt: '生成报告', agentProfileId: 'writer',
    createdAt: 1, updatedAt: 2, status: 'running', steps: [], outputFiles: [], result: '' }
  const merge = (current, ...runs) => mergeTaskRuns(current, runChatId(task), '报告', runs)
  const chat = merge(undefined, task)
  assert.equal(chat.id, 'task-id1')
  assert.equal(chat.agentProfileId, 'writer')
  assert.ok(isTaskPrompt(chat.messages[0]))
  const { modelHistory } = createTsLoader()('src/renderer/src/types/conversation.ts')
  assert.equal(chat.messages[1].content, '')
  assert.equal(modelHistory(chat.messages).length, 0)
  chat.messages[1].bookmarked = true
  chat.messages.push({ id: 'follow', role: 'user', content: '追问', createdAt: 3 })
  const done = { ...task, updatedAt: 4, status: 'completed', result: '    code\n', outputFiles: ['report.md'] }
  const next = merge(chat, done, task)
  assert.equal(next.messages[1].content, done.result)
  assert.deepEqual(Array.from(modelHistory(next.messages), message => message.content), ['生成报告', done.result, '追问'])
  assert.equal(next.messages[1].task.outputFiles[0], 'report.md')
  assert.equal(merge(next, task, done), next)
  const rerun = merge(next, { ...task, prompt: '新报告', updatedAt: 5 })
  assert.equal(rerun.messages.length, 3)
  assert.equal(rerun.messages[0].content, '新报告')
  assert.ok(rerun.messages[1].bookmarked)
  assert.equal(rerun.messages[2].id, 'follow')
})

test('chat tasks match the original assistant by task id and keep the user message intact', () => {
  const { mergeTaskRuns } = createTsLoader()('src/renderer/src/taskChat.ts')
  const task = { id: 'id1', conversationId: 'origin', prompt: '整理', createdAt: 1, updatedAt: 2,
    status: 'running', steps: [], outputFiles: [], result: '' }
  const messages = [{ id: 'q', role: 'user', content: '原始请求' }, { id: 'uuid', role: 'assistant', task }]
  const chat = { id: 'origin', title: '自定义', messages, updatedAt: 3 }
  const done = { ...task, status: 'completed', updatedAt: 4, result: '**结果**' }
  const merge = current => mergeTaskRuns(current, 'origin', '报告', [done])
  assert.equal(merge(undefined), undefined)
  const next = merge(chat)
  assert.equal(next.messages.length, 2)
  assert.equal(next.messages[0], messages[0])
  assert.equal(next.messages[1].id, 'uuid')
  assert.equal(next.messages[1].content, done.result)
  assert.equal(next.title, chat.title)
})

test('only explicit run navigation can replace a deleted task destination', () => {
  const { routeTask, runChatId } = createTsLoader()('src/renderer/src/taskChat.ts')
  for (const task of [{ id: 'one', conversationId: 'old' },
    { id: 'two', scheduleId: 'daily', scheduleConversationId: 'old' }]) {
    const fallback = task.scheduleId ? 'schedule-daily' : 'task-one'
    assert.equal(runChatId(routeTask(task, new Set())), 'old')
    assert.equal(runChatId(routeTask(task, new Set(), true)), fallback)
    assert.equal(runChatId(routeTask(task, new Set([fallback]))), fallback)
    assert.equal(runChatId(routeTask(task, new Set([fallback, 'old']))), 'old')
  }
})
