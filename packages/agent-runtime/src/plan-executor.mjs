import { RuntimeError } from '@agent-workflow-studio/node-runtime';
import { bounded } from './common.mjs';

const object = (key, schema) => ({ type: 'object', additionalProperties: false,
  required: [key], properties: { [key]: schema } });
const workerSchema = object('text', { type: 'string', minLength: 1, maxLength: 2000 });

// The model may propose text tasks, never executable code, tool names or endpoints.
export function createPlanExecutor(registry) {
  return async ({ config, signal, traceCall }) => {
    const { prompt, model, maxItems = 6, concurrency = 2, maxTokens = 4000, timeoutMs = 30_000 } = config;
    if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 10000 || !bounded(maxItems, 16)
      || !bounded(concurrency, 4) || !bounded(maxTokens, 100_000) || !bounded(timeoutMs, 300_000)) {
      throw new RuntimeError('INVALID_PLAN_CONFIG');
    }
    const stop = new AbortController();
    const local = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal;
    let tokens = 0;
    const ask = async (systemPrompt, input, outputSchema) => {
      if (local.aborted) throw new RuntimeError('CANCELLED');
      if (tokens >= maxTokens) throw new RuntimeError('TOKEN_LIMIT');
      const { outputs } = await registry.execute('llm', { signal: local, traceCall,
        config: { model, prompt: input, systemPrompt, outputSchema, timeoutMs, maxTokens } });
      tokens += outputs.tokens;
      if (tokens > maxTokens) throw new RuntimeError('TOKEN_LIMIT');
      return outputs.value;
    };
    const { items } = await ask('Split the request into at most ' + maxItems +
      ' independent text tasks. Return only JSON: {"items":["task"]}.', prompt,
      object('items', { type: 'array', maxItems, uniqueItems: true, items: { type: 'string', minLength: 1, maxLength: 500 } }));
    const results = Array(items.length);
    let cursor = 0; let failure;
    const worker = async () => {
      try {
        while (!local.aborted && cursor < items.length) {
          const index = cursor++;
          const answer = await ask('Complete only the assigned text task. Return only JSON: {"text":"answer"}.',
            JSON.stringify({ request: prompt, task: items[index] }), workerSchema);
          results[index] = answer.text;
        }
      } catch (error) { failure ??= error; stop.abort(); }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
    if (failure) throw failure;
    if (local.aborted) throw new RuntimeError('CANCELLED');
    return { outputs: { items, results, tokens } };
  };
}
