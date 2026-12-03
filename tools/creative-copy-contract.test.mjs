import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { createServerRuntime } from '../apps/server/src/runtime-factory.mjs';
import { createModelGateway } from '@agent-workflow-studio/model-gateway';

const node = JSON.parse(await readFile(new URL('../demos/creative-demo/draft/nodes/copy.json', import.meta.url)));
const config = { ...node.config, prompt: 'Synthetic seasonal poster' };
const copy = { headline: 'Winter lights', caption: 'An evening in the snow.',
  imagePrompt: 'A vertical paper collage in green and gold.', styleTags: ['collage'] };

function harness(responses, overrides) {
  const bodies = [];
  const gateway = createModelGateway({ env: { DEEPSEEK_API_KEY: 'fixture' }, fetchImpl: async (_url, options) => {
    bodies.push(JSON.parse(options.body));
    return Response.json({ choices: [{ index: 0, message: { role: 'assistant', content: responses[bodies.length - 1] }, finish_reason: 'stop' }],
      usage: { total_tokens: 100 } });
  } });
  const registry = createServerRuntime({ gateway }).registryFor({ workflow: { id: 'creative-image-demo' } });
  return { bodies, execute: () => registry.execute('llm', { config: { ...config, ...overrides } }) };
}

test('creative copy sends the contract and retries one schema mismatch without echoing model text', async () => {
  const bad = JSON.stringify({ ...copy, styleTags: 'untrusted-response-text' });
  const h = harness([bad, JSON.stringify(copy)]);
  const { outputs } = await h.execute();
  assert.deepEqual(outputs.value, copy);
  assert.equal(outputs.tokens, 200);
  assert.equal(h.bodies.length, 2);
  assert.deepEqual(h.bodies[0].response_format, { type: 'json_object' });
  assert.ok(h.bodies[0].messages[0].content.includes(JSON.stringify(config.outputSchema)));
  assert.match(h.bodies[1].messages[0].content, /#\/properties\/styleTags\/type/);
  assert.ok(!JSON.stringify(h.bodies[1]).includes('untrusted-response-text'));
});

test('malformed JSON never reaches the renderer and diagnostics contain no model text', async () => {
  const h = harness(['not-json-private-value', 'not-json-private-value']);
  await assert.rejects(h.execute(), error => error.code === 'INVALID_LLM_OUTPUT'
    && error.partial.validation.kind === 'invalid_json' && !JSON.stringify(error.partial).includes('private-value'));
  assert.equal(h.bodies.length, 2);
});

test('invalid output at the token ceiling does not trigger another paid request', async () => {
  const h = harness(['{}'], { maxTokens: 100 });
  await assert.rejects(h.execute(), { code: 'INVALID_LLM_OUTPUT' });
  assert.equal(h.bodies.length, 1);
});
