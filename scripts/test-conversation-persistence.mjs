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
