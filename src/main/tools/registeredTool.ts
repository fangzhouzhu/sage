import type { z } from 'zod';

export interface RegisteredTool {
  name: string;
  description: string;
  schema: z.AnyZodObject;
  invoke(input: unknown, options?: { signal?: AbortSignal }): Promise<string>;
}

export function tool<S extends z.AnyZodObject>(handler: (args: z.output<S>) => Promise<string>,
  config: { name: string; description: string; schema: S }): RegisteredTool {
  return { ...config, async invoke(input, options) {
    options?.signal?.throwIfAborted();
    return handler(config.schema.parse(input));
  } };
}
