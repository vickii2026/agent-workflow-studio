import { setTimeout as sleep } from 'node:timers/promises';
import { boundedInteger, ModelGatewayError, profiles } from './common.mjs';

// Deliberately conservative admission estimate, not a provider tokenizer or a bill.
export function checkWindow(input, outputTokens, window = 32768) {
  const limit = boundedInteger(window, 32768, 2_000_000);
  const estimatedInput = Buffer.byteLength(JSON.stringify(input), 'utf8') + 64;
  if (estimatedInput + outputTokens > limit) throw new ModelGatewayError('CONTEXT_WINDOW_EXCEEDED', 400);
  return { estimatedInput, outputTokens, window: limit };
}

export function windowFor(model, env) {
  const name = 'LLM_CONTEXT_WINDOW_' + model.toUpperCase().replaceAll('-', '_');
  return Math.min(boundedInteger(env.LLM_CONTEXT_WINDOW, 32768, 2_000_000),
    boundedInteger(env[name], 2_000_000, 2_000_000));
}

export function classifyTransient(response) {
  const code = response.status === 429 ? 'MODEL_RATE_LIMITED'
    : [502, 503, 504].includes(response.status) ? 'MODEL_UNAVAILABLE' : null;
  if (!code) return;
  const error = new ModelGatewayError(code, response.status);
  const value = response.headers?.get('retry-after');
  if (value) {
    const delay = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
    if (Number.isFinite(delay)) error.retryAfterMs = Math.max(0, delay);
  }
  throw error;
}

export async function runTextPolicy({ model = 'deepseek-flash', maxAttempts = 1, fallbackModels = [],
  timeoutMs = 60000, signal, repair, deadlineCode = 'MODEL_TIMEOUT' }, call) {
  const attempts = boundedInteger(maxAttempts, 1, 5);
  const limit = boundedInteger(timeoutMs, 60000, 120000);
  if (!Array.isArray(fallbackModels) || fallbackModels.length > 4
    || ![model, ...fallbackModels].every(id => typeof id === 'string' && Object.hasOwn(profiles, id))) {
    throw new ModelGatewayError('MODEL_NOT_ALLOWED', 400);
  }
  const deadline = Date.now() + limit;
  const timer = AbortSignal.timeout(limit);
  const stop = signal ? AbortSignal.any([signal, timer]) : timer;
  const stopped = () => new ModelGatewayError(signal?.aborted ? 'MODEL_CANCELLED' : deadlineCode);
  let next = 0;
  const route = [model, ...fallbackModels];
  for (let i = 0; i < attempts; i++) {
    if (stop.aborted || Date.now() >= deadline) throw stopped();
    try { return await call(route[next], stop); }
    catch (error) {
      if (stop.aborted) throw stopped();
      if (i + 1 === attempts) throw error;
      if (repair?.(error)) continue;
      if (!['MODEL_RATE_LIMITED', 'MODEL_UNAVAILABLE'].includes(error?.code)) throw error;
      const delay = Math.max(error.retryAfterMs ?? 0, Math.floor((0.5 + Math.random() / 2) * 200 * 2 ** i));
      if (delay >= deadline - Date.now()) throw error;
      try { await sleep(delay, undefined, { signal: stop }); } catch { throw stopped(); }
      next = Math.min(next + 1, route.length - 1);
    }
  }
}
