import test from 'node:test';
import assert from 'node:assert/strict';
import { runTextPolicy, checkWindow } from '../packages/model-gateway/src/policy.mjs';
import { createModelGateway } from '../packages/model-gateway/src/index.mjs';

test('honors retry-after beyond deadline without spending another attempt', async () => {
  let count = 0;
  const gateway = createModelGateway({ env: { DEEPSEEK_API_KEY: 'fixture', LLM_TIMEOUT_MS: '1000' }, fetchImpl: async () => {
    count++; return new Response(null, { status: 429, headers: { 'Retry-After': '600' } });
  } });
  await assert.rejects(gateway.generate({ messages: [{ role: 'user', content: 'hi' }], policy: { maxAttempts: 3 } }),
    { code: 'MODEL_RATE_LIMITED' });
  assert.equal(count, 1);
});

test('abort while backing off never starts the fallback', async () => {
  let count = 0;
  const controller = new AbortController();
  const pending = runTextPolicy({ maxAttempts: 2, signal: controller.signal }, () => {
    count++; setImmediate(() => controller.abort());
    throw Object.assign(Error(), { code: 'MODEL_RATE_LIMITED', retryAfterMs: 5000 });
  });
  await assert.rejects(pending, { code: 'MODEL_CANCELLED' });
  assert.equal(count, 1);
});

test('transient errors switch only to an explicit backup; permanent errors stop', async () => {
  const models = [];
  await runTextPolicy({ model: 'deepseek-flash', fallbackModels: ['deepseek-v4-pro'], maxAttempts: 2 }, async model => {
    models.push(model);
    if (models.length === 1) throw Object.assign(Error(), { code: 'MODEL_UNAVAILABLE' });
  });
  assert.deepEqual(models, ['deepseek-flash', 'deepseek-v4-pro']);
  let count = 0;
  await assert.rejects(runTextPolicy({ maxAttempts: 3 }, () => {
    count++; throw Object.assign(Error(), { code: 'MODEL_NOT_CONFIGURED' });
  }), { code: 'MODEL_NOT_CONFIGURED' });
  assert.equal(count, 1);
});

test('window includes multibyte input and output reserve', () => {
  assert.throws(() => checkWindow({ messages: [{ content: '中'.repeat(200) }] }, 400, 1024),
    { code: 'CONTEXT_WINDOW_EXCEEDED' });
});

test('the selected model may impose a smaller window and rejects before transport', async () => {
  let calls = 0;
  const { generate } = createModelGateway({ env: { DEEPSEEK_API_KEY: 'fixture', LLM_CONTEXT_WINDOW_DEEPSEEK_FLASH: '500' },
    fetchImpl: () => { calls++; throw Error(); } });
  await assert.rejects(generate({ messages: [{ role: 'user', content: 'hi' }], outputTokens: 480,
    policy: { maxAttempts: 3 } }), { code: 'CONTEXT_WINDOW_EXCEEDED' });
  assert.equal(calls, 0);
});
