import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import type { LanguageModelV4Prompt } from '@ai-sdk/provider';
import type { CompatibleMessage, CompatibleToolDefinition, CompatibleToolCall } from '../openaiCompatible';

// No SDK executor, automatic steps or model fallback. The kernel owns every call.
function promptFor(messages: CompatibleMessage[]): LanguageModelV4Prompt {
  const names = new Map<string, string>();
  return messages.map(m => {
    const text = typeof m.content === 'string' ? m.content : '';
    if (m.role === 'system') return { role: 'system', content: text };
    if (m.role === 'tool') {
      const id = m.tool_call_id ?? '';
      const name = names.get(id);
      if (!name) throw new Error('工具回执缺少原调用。');
      names.delete(id);
      return { role: 'tool', content: [{ type: 'tool-result', toolCallId: id, toolName: name, output: { type: 'text', value: text } }] };
    }
    if (m.role === 'assistant') return { role: 'assistant', content: [
      ...(text ? [{ type: 'text' as const, text }] : []),
      ...(m.tool_calls ?? []).map(c => {
        names.set(c.id, c.function.name);
        return { type: 'tool-call' as const, toolCallId: c.id, toolName: c.function.name, input: JSON.parse(c.function.arguments) };
      }),
    ] };
    if (!Array.isArray(m.content)) return { role: 'user', content: [{ type: 'text', text }] };
    return { role: 'user', content: m.content.map(p => {
      if (p.type === 'text') return p;
      const match = /^data:(image\/[\w.+-]+);base64,(.+)$/.exec(p.image_url.url);
      if (!match) throw new Error('仅支持内嵌图片。');
      return { type: 'file' as const, mediaType: match[1], data: { type: 'data' as const, data: match[2] } };
    }) };
  });
}

import {observeModel} from './modelEvents'
export function standardTurn(...args:Parameters<typeof invoke>){
  return observeModel('ollama',args[1],args[4],()=>invoke(...args))
}
async function invoke(baseURL: string, model: string, messages: CompatibleMessage[],
  definitions: CompatibleToolDefinition[], signal: AbortSignal, transport: typeof fetch = fetch) {
  signal.throwIfAborted();
  const provider = createOpenAICompatible({ name: 'ollama', baseURL,
    fetch: (url, init) => transport(url, { ...init, redirect: 'error' }) });
  const result = await Promise.resolve(provider.chatModel(model).doGenerate({
    prompt: promptFor(messages), abortSignal: signal,
    tools: definitions.map(({ function: fn }) => ({ type: 'function', name: fn.name, description: fn.description, inputSchema: fn.parameters })),
  })).catch(error => {
    signal.throwIfAborted();
    const status = typeof error?.statusCode === 'number' ? ' HTTP ' + error.statusCode : '';
    throw new Error(/does not support tools/i.test(error?.message) ? 'Model does not support tools' : 'Ollama 请求失败' + status);
  });
  signal.throwIfAborted();
  const toolCalls: CompatibleToolCall[] = [];
  let content = '';
  for (const part of result.content) {
    if (part.type === 'text') content += part.text;
    if (part.type === 'tool-call') toolCalls.push({ id: part.toolCallId, type: 'function', function: { name: part.toolName, arguments: part.input } });
  }
  const finishReason = result.finishReason.unified;
  if (toolCalls.length && !['stop','tool-calls'].includes(finishReason)) throw new Error('本地模型的工具参数不完整，未执行这一批。');
  const inputTokens = result.usage.inputTokens.total, outputTokens = result.usage.outputTokens.total;
  return { content, toolCalls, finishReason, metadata: { actualModel: result.response?.modelId, inputTokens, outputTokens,
    totalTokens: inputTokens == null || outputTokens == null ? undefined : inputTokens + outputTokens } };
}
