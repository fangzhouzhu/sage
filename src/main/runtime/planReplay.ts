import type { CompatibleToolCall } from '../openaiCompatible';

type Turn = { ref: string; model: string; signature: string; output: Record<string, unknown>[] };
// Object identity binds a response to its live run. Never serialize replay material.
const turns = new WeakMap<CompatibleToolCall, Turn>();

export function retainTurn(ref: string, model: string, calls: CompatibleToolCall[], output: Turn['output']) {
  const turn = { ref, model, signature: JSON.stringify(calls), output };
  for (const call of calls) turns.set(call, turn);
}

export function hasPlanTurn(call: CompatibleToolCall) { return turns.has(call); }

export function replayTurn(ref: string, model: string, calls: CompatibleToolCall[]) {
  const turn = turns.get(calls[0]);
  if (!turn || !ref || turn.ref !== ref || turn.model !== model ||
      calls.some(call => turns.get(call) !== turn) || JSON.stringify(calls) !== turn.signature) return;
  return turn.output;
}
