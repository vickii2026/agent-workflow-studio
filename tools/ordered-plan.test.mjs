import assert from 'node:assert/strict';
import test from 'node:test';
import { createWorkflowRepository } from '@agent-workflow-studio/workflow-core';
import { createExecutorRegistry, startWorkflowRun } from '@agent-workflow-studio/node-runtime';
import { createServerRuntime } from '../apps/server/src/runtime-factory.mjs';

const flow = () => ({ id: 'editorial', runPolicy: { mode: 'ordered' },
  inputSchema: { type: 'object' }, outputSchema: { type: 'object' },
  nodes: [{ id: 'start', type: 'start' }, { id: 'z', type: 'transform' },
    { id: 'a', type: 'transform' }, { id: 'end', type: 'end' }],
  edges: [{ from: 'start', to: 'a' }, { from: 'start', to: 'z' },
    { from: 'a', to: 'end' }, { from: 'z', to: 'end' }] });
function publish(draft) {
  const repo = createWorkflowRepository(); repo.saveDraft(draft); return repo.publish(draft.id);
}

test('ordered uses declaration order, waits at approval and rejects forward dependencies', async () => {
  const draft = flow(); const called = [];
  const registry = createExecutorRegistry({ transform: async ({ node }) => {
    called.push(node.id); await new Promise(resolve => setImmediate(resolve)); called.push(node.id);
    return { outputs: {} };
  }, approval: async () => ({ waitForApproval: true }) });
  assert.equal((await startWorkflowRun({ published: publish(draft), registry, inputs: {} }).completion).status, 'COMPLETED');
  assert.deepEqual(called, ['z', 'z', 'a', 'a']);
  called.length = 0; draft.nodes[1].type = 'approval';
  assert.equal((await startWorkflowRun({ published: publish(draft), registry, inputs: {} }).completion).status, 'WAITING_APPROVAL');
  assert.deepEqual(called, []);
  draft.nodes[1].dependsOn = ['a'];
  assert.throws(() => publish(draft), { code: 'INVALID_DECLARATION_ORDER' });
});

function planDraft() {
  const draft = flow();
  draft.nodes = [draft.nodes[0], { id: 'outline', type: 'plan', config: { prompt: 'Outline a public guide',
    maxItems: 3, concurrency: 2, maxTokens: 90, timeoutMs: 1000 } }, draft.nodes.at(-1)];
  draft.edges = [{ from: 'start', to: 'outline' }, { from: 'outline', to: 'end' }]; return draft;
}
async function runPlan(generate, draft = planDraft()) {
  const published = publish(draft);
  const registry = createServerRuntime({ gateway: { generate } }).registryFor(published);
  return startWorkflowRun({ published, registry, inputs: {} }).completion;
}
const response = value => ({ text: JSON.stringify(value), model: 'fixture', usage: { totalTokens: 2 } });
test('server plans bounded work, aggregates in plan order and meters all model calls', async () => {
  let calls = 0; let active = 0; let peak = 0;
  const run = await runPlan(async () => {
    if (!calls++) return response({ items: ['outline', 'intro', 'summary'] });
    const index = calls; peak = Math.max(peak, ++active);
    await new Promise(resolve => setTimeout(resolve, index === 2 ? 20 : 1)); active--;
    return response({ text: 'section-' + index });
  });
  assert.equal(run.status, 'COMPLETED'); assert.equal(peak, 2);
  assert.deepEqual(run.nodes.outline.outputs.results, ['section-2', 'section-3', 'section-4']);
  assert.equal(run.usage.totalTokens, 8);
});
test('invalid plan makes no worker calls; run budget rejects before downstream', async () => {
  let calls = 0;
  const invalid = await runPlan(async () => { calls++; return response({ items: Array(4).fill('extra') }); });
  assert.equal(calls, 1); assert.equal(invalid.nodes.outline.status, 'FAILED');
  const draft = planDraft(); draft.runPolicy.maxTokens = 3;
  const limited = await runPlan(async () => response(++calls === 2 ? { items: ['intro'] } : { text: 'intro' }), draft);
  assert.equal(limited.nodes.outline.code, 'RUN_TOKEN_LIMIT'); assert.equal(limited.nodes.end.status, 'CANCELLED');
});

test('empty plan completes with only the planning call', async () => {
  let calls = 0;
  const run = await runPlan(async () => { calls++; return response({ items: [] }); });
  assert.equal(run.status, 'COMPLETED'); assert.equal(calls, 1);
  assert.deepEqual(run.nodes.outline.outputs, { items: [], results: [], tokens: 2 });
});

test('failed worker aborts its sibling, never dispatches queued work and preserves the failure', async () => {
  let calls = 0; let siblingStopped = false;
  const run = await runPlan(async ({ signal }) => {
    if (++calls === 1) return response({ items: ['first', 'second', 'queued'] });
    if (calls === 2) return response({ wrong: 'shape' });
    await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
    siblingStopped = true; return response({ text: 'ignored' });
  });
  assert.equal(run.nodes.outline.code, 'INVALID_LLM_OUTPUT'); assert.equal(run.nodes.end.status, 'CANCELLED');
  assert.equal(calls, 3); assert.equal(siblingStopped, true);
});
