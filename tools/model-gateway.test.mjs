import test from 'node:test';
import assert from 'node:assert/strict';
import { createModelGateway, ModelGatewayError } from '../packages/model-gateway/src/index.mjs';

const env = { DEEPSEEK_API_KEY: 'test-deepseek-secret', OPENAI_API_KEY: 'test-openai-secret' };
const messages = [{ role: 'user', content: 'Reply with OK.' }];

test('default and per-request model selection isolate provider credentials', async () => {
  const calls = [];
  const gateway = createModelGateway({
    env,
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return new Response(JSON.stringify({
        choices: [{ message: { content: 'OK' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 },
      }), { status: 200 });
    },
  });

  const first = await gateway.generate({ messages });
  const second = await gateway.generate({ model: 'gpt-6-luna', messages });
  assert.equal(first.model, 'deepseek-flash');
  assert.equal(second.model, 'gpt-6-luna');
  assert.equal(first.text, 'OK');
  assert.deepEqual(first.usage, { inputTokens: 3, outputTokens: 1, totalTokens: 4 });
  assert.equal(calls[0].url, 'https://api.deepseek.com/chat/completions');
  assert.equal(calls[1].url, 'https://api.openai.com/v1/chat/completions');
  assert.equal(calls[0].options.headers.Authorization, 'Bearer test-deepseek-secret');
  assert.equal(calls[1].options.headers.Authorization, 'Bearer test-openai-secret');
  assert.equal(JSON.parse(calls[0].options.body).thinking.type, 'disabled');
  assert.equal(JSON.parse(calls[1].options.body).reasoning_effort, 'none');
  assert.equal(gateway.listModels().length, 5);
  assert.equal(JSON.stringify(first).includes('secret'), false);
});

test('all five models have explicit API model ids and provider settings', async () => {
  const requests = [];
  const gateway = createModelGateway({
    env,
    fetchImpl: async (_url, options) => {
      requests.push(JSON.parse(options.body));
      return new Response(JSON.stringify({ choices: [{ message: { content: 'OK' }, finish_reason: 'stop' }] }), { status: 200 });
    },
  });
  for (const model of ['deepseek-flash', 'deepseek-v4-pro', 'gpt-6-astra', 'gpt-6-sol', 'gpt-6-luna']) {
    await gateway.generate({ model, messages });
  }
  assert.deepEqual(requests.map(request => request.model), [
    'deepseek-flash', 'deepseek-v4-pro', 'gpt-6-astra', 'gpt-6-sol', 'gpt-6-luna',
  ]);
  assert.equal(requests[2].reasoning_effort, 'low');
  assert.equal(requests[3].reasoning_effort, 'none');
});

test('missing key, unknown model, invalid messages and upstream errors fail closed', async () => {
  const gateway = createModelGateway({ env: { DEEPSEEK_API_KEY: 'test-key' }, fetchImpl: async () => {
    throw new Error('network error with secret test-key');
  } });
  await assert.rejects(() => gateway.generate({ model: 'gpt-6-luna', messages }), { code: 'MODEL_NOT_CONFIGURED' });
  await assert.rejects(() => gateway.generate({ model: 'unknown', messages }), { code: 'MODEL_NOT_ALLOWED' });
  await assert.rejects(() => gateway.generate({ messages: [{ role: 'system', content: '' }] }), { code: 'MODEL_INPUT_INVALID' });
  await assert.rejects(() => gateway.generate({ messages }), error => {
    assert.equal(error instanceof ModelGatewayError, true);
    assert.equal(error.code, 'MODEL_TRANSPORT_ERROR');
    assert.equal(error.message.includes('test-key'), false);
    return true;
  });
});

test('upstream status and malformed success are sanitized', async () => {
  const rateLimited = createModelGateway({ env, fetchImpl: async () => new Response('secret test-deepseek-secret', { status: 429 }) });
  await assert.rejects(() => rateLimited.generate({ messages }), { code: 'MODEL_RATE_LIMITED' });
  const malformed = createModelGateway({ env, fetchImpl: async () => new Response('{}', { status: 200 }) });
  await assert.rejects(() => malformed.generate({ messages }), { code: 'MODEL_RESPONSE_INVALID' });
  const truncated = createModelGateway({ env, fetchImpl: async () => new Response(JSON.stringify({
    choices: [{ message: { content: 'partial' }, finish_reason: 'length' }],
  }), { status: 200 }) });
  await assert.rejects(() => truncated.generate({ messages }), { code: 'MODEL_OUTPUT_TRUNCATED' });
  const filtered = createModelGateway({ env, fetchImpl: async () => new Response(JSON.stringify({
    choices: [{ message: { content: 'partial' }, finish_reason: 'content_filter' }],
  }), { status: 200 }) });
  await assert.rejects(() => filtered.generate({ messages }), { code: 'MODEL_OUTPUT_INCOMPLETE' });
});

test('Astra receives a larger default output budget and cancellation propagates', async () => {
  let body;
  const gateway = createModelGateway({ env, fetchImpl: async (_url, options) => {
    body = JSON.parse(options.body);
    return new Response(JSON.stringify({ choices: [{ message: { content: 'OK' }, finish_reason: 'stop' }] }), { status: 200 });
  } });
  await gateway.generate({ model: 'gpt-6-astra', messages });
  assert.equal(body.max_completion_tokens, 4096);

  const controller = new AbortController();
  const cancellable = createModelGateway({ env, fetchImpl: async (_url, options) => {
    await new Promise((resolve, reject) => {
      options.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      controller.abort();
    });
  } });
  await assert.rejects(() => cancellable.generate({ messages, signal: controller.signal }), { code: 'MODEL_CANCELLED' });
});

test('rejects oversized aggregate input and an already cancelled request before transport', async () => {
  let calls = 0;
  const gateway = createModelGateway({ env, fetchImpl: async () => { calls += 1; throw new Error('unexpected'); } });
  await assert.rejects(() => gateway.generate({ messages: [
    { role: 'user', content: 'x'.repeat(60_000) },
    { role: 'user', content: 'x'.repeat(60_000) },
  ] }), { code: 'MODEL_INPUT_INVALID' });
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(() => gateway.generate({ messages, signal: controller.signal }), { code: 'MODEL_CANCELLED' });
  assert.equal(calls, 0);
});
