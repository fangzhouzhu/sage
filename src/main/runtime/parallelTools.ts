import type { CompatibleToolCall } from '../openaiCompatible';

const parallel = new Set(['read_file', 'read_json', 'read_csv', 'path_stat', 'file_exists', 'list_directory',
  'search_files', 'search_file_content', 'calculator', 'unit_convert']);

export const isWebRead = (name: string) => name === 'web_search' || name === 'fetch_url';

function origin(call: CompatibleToolCall) {
  try { return new URL(JSON.parse(call.function.arguments).url).origin; }
  catch { return ''; }
}

// Never cross an approval, a repeated request or a write. Keep up to four
// independent lookups together, with at most two page reads per origin.
export async function orderedTools<T>(calls: CompatibleToolCall[], signal: AbortSignal | undefined,
  invoke: (call: CompatibleToolCall, buffered: boolean) => Promise<T>, publish: (call: CompatibleToolCall, value: T, buffered: boolean) => void,
  stopped: () => boolean, canBatch: (name: string) => boolean = () => false) {
  for (let i = 0; i < calls.length && !stopped();) {
    signal?.throwIfAborted();
    const group = [calls[i++]];
    const name = group[0].function.name;
    const web = isWebRead(name);
    if (web ? canBatch(name) : parallel.has(name)) {
      const seen = new Set([group[0].function.arguments]);
      while (i < calls.length && (web || group.length < 4)) {
        const next = calls[i];
        if (web ? next.function.name !== name : !parallel.has(next.function.name)) break;
        if (seen.has(next.function.arguments)) break;
        seen.add(next.function.arguments);
        group.push(next);
        i++;
      }
    }
    if (group.length === 1) {
      const value = await invoke(group[0], false);
      signal?.throwIfAborted();
      publish(group[0], value, false);
      continue;
    }

    // Refill a free slot immediately, even when an earlier lookup is slow.
    // Keep both dispatch and publication in request order.
    const origins = name === 'fetch_url' ? group.map(origin) : undefined;
    const pending = new Map<number, Promise<{ index: number; value: T }>>();
    const ready = new Map<number, T>();
    let next = 0, published = 0;
    try {
      do {
        while (next < group.length && pending.size < 4 && !stopped()) {
          signal?.throwIfAborted();
          if (origins && [...pending.keys()].filter(j => origins[j] === origins[next]).length >= 2) break;
          const index = next++;
          pending.set(index, invoke(group[index], true).then(value => ({ index, value })));
        }
        if (!pending.size) break;
        const { index, value } = await Promise.race(pending.values());
        pending.delete(index);
        signal?.throwIfAborted();
        ready.set(index, value);
        while (ready.has(published)) {
          signal?.throwIfAborted();
          publish(group[published], ready.get(published)!, true);
          ready.delete(published++);
        }
      } while (pending.size || next < group.length);
    } finally {
      await Promise.allSettled(pending.values());
    }
  }
}
