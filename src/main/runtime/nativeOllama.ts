import { randomUUID } from 'node:crypto';
import type { CompatibleMessage, CompatibleToolCall, CompatibleToolDefinition } from '../openaiCompatible';

export function nativeMessages(messages: CompatibleMessage[]) {
  const names = new Map<string, string>();
  return messages.map(m => {
    const parts = Array.isArray(m.content) ? m.content : [];
    const images = parts.flatMap(p => p.type === 'image_url' ? [p.image_url.url.replace(/^data:image\/[\w.+-]+;base64,/, '')] : []);
    if (images.some(i => !/^[a-zA-Z0-9+/]+=*$/.test(i))) throw new Error('本地模型只支持内嵌图片。');
    const calls = m.tool_calls?.map(c => {
      names.set(c.id, c.function.name);
      return { id: c.id, function: { name: c.function.name, arguments: JSON.parse(c.function.arguments) } };
    });
    return { role: m.role, content: typeof m.content === 'string' ? m.content : parts.flatMap(p => p.type === 'text' ? [p.text] : []).join('\n'),
      ...(images.length ? { images } : {}), ...(calls?.length ? { tool_calls: calls } : {}),
      ...(m.tool_call_id ? { tool_name: names.get(m.tool_call_id), tool_call_id: m.tool_call_id } : {}) };
  });
}

// Native project options (num_ctx and num_predict) are not portable Chat Completions fields.
import {observeModel} from './modelEvents'
export function nativeOllama(...args:Parameters<typeof invoke>){
  return observeModel('ollama',args[1],args[6],()=>invoke(...args))
}
async function invoke(base: string, model: string, messages: CompatibleMessage[],
  tools: CompatibleToolDefinition[], window: number, maxTokens: number, signal: AbortSignal,
  progress: (count: number, text: string) => void, transport: typeof fetch) {
  signal.throwIfAborted();
  const response = await transport(base + '/api/chat', { method: 'POST', signal, redirect: 'error',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model, stream: true,
      messages: nativeMessages(messages), tools: tools.length ? tools : undefined,
      options: { num_ctx: window, num_predict: maxTokens } }) });
  if (!response.ok || !response.body) throw new Error('Ollama HTTP ' + response.status);
  const reader = response.body.getReader(), decoder = new TextDecoder();
  const toolCalls: CompatibleToolCall[] = [];
  let buffer = '', content = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      signal.throwIfAborted();
      buffer += decoder.decode(value, { stream: !done });
      const lines = buffer.split(/\r?\n/);
      buffer = done ? '' : lines.pop() ?? '';
      for (const line of lines) {
        if (!line.trim()) continue;
        const frame = JSON.parse(line);
        if (frame.error) throw new Error('Ollama 生成失败。');
        if (typeof frame.message?.content === 'string' && frame.message.content) {
          content += frame.message.content;
          progress(content.length, content);
        }
        for (const call of frame.message?.tool_calls ?? []) {
          const args = call.function?.arguments;
          if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('本地模型的工具参数不完整。');
          toolCalls.push({ id: call.id || randomUUID(), type: 'function',
            function: { name: call.function.name, arguments: JSON.stringify(args) } });
        }
        if (frame.done === true) {
          signal.throwIfAborted();
          if (toolCalls.length && frame.done_reason && frame.done_reason !== 'stop' && frame.done_reason !== 'tool_calls')
            throw new Error('本地模型工具调用不完整。');
          const inputTokens = frame.prompt_eval_count, outputTokens = frame.eval_count;
          return { content, toolCalls, finishReason: frame.done_reason, metadata: {
            actualModel: frame.model, inputTokens, outputTokens,
            totalTokens: inputTokens == null || outputTokens == null ? undefined : inputTokens + outputTokens } };
        }
      }
      if (done) throw new Error('Ollama 流未完成。');
    }
  } finally { await reader.cancel().catch(() => undefined); }
}
