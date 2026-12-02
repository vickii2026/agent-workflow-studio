import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorkflowRepository } from '@agent-workflow-studio/workflow-core';
import { createExecutorRegistry, RuntimeError, startWorkflowRun } from '@agent-workflow-studio/node-runtime';

const draft = () => ({ id: 'hardening-demo', inputSchema: { type: 'object', properties: { theme: { type: 'string' } }, required: ['theme'] },
  outputSchema: { type: 'object' }, nodes: [
    { id: 'start', type: 'start', outputSchema: { type: 'object', additionalProperties: false } },
    { id: 'model', type: 'llm', config: { prompt: { $ref: 'inputs.theme' } },
      configSchema: { type: 'object', required: ['prompt'], properties: { prompt: { type: 'string', minLength: 2 } }, additionalProperties: false },
      outputSchema: { type: 'object', required: ['tokens'], properties: { tokens: { type: 'integer' } } } },
    { id: 'after', type: 'tool', outputSchema: { type: 'object' } },
    { id: 'end', type: 'end', outputSchema: { type: 'object', additionalProperties: false } },
  ], edges: [{ from: 'start', to: 'model' }, { from: 'model', to: 'after' }, { from: 'after', to: 'end' }] });
const publish = workflow => { const repo = createWorkflowRepository(); repo.saveDraft(workflow); return repo.publish(workflow.id); };

test('resolved node config is validated before the model and successors execute', async () => {
  const published = publish(draft()); let calls = 0;
  const registry = createExecutorRegistry({ llm: async () => { calls++; return { outputs: { tokens: 1 } }; },
    tool: async () => { calls++; return { outputs: {} }; } });
  const result = await startWorkflowRun({ published, registry, inputs: { theme: 'x' } }).completion;
  assert.equal(result.status, 'FAILED');
  assert.equal(result.nodes.model.code, 'INVALID_NODE_INPUT');
  assert.equal(result.nodes.after.status, 'CANCELLED');
  assert.equal(calls, 0);
});

test('aggregate token cap stops successors after a model response', async () => {
  const workflow = draft(); workflow.runPolicy = { maxTokens: 5 };
  const published = publish(workflow); let next = 0;
  const registry = createExecutorRegistry({ llm: async () => ({ outputs: { tokens: 7 } }),
    tool: async () => { next++; return { outputs: {} }; } });
  const result = await startWorkflowRun({ published, registry, inputs: { theme: 'night sky' } }).completion;
  assert.equal(result.status, 'FAILED');
  assert.equal(result.nodes.model.code, 'RUN_TOKEN_LIMIT');
  assert.equal(result.nodes.after.status, 'CANCELLED');
  assert.equal(next, 0);
});

test('run deadline returns TIMED_OUT and preserves prior checkpoints', async () => {
  const workflow = draft(); workflow.runPolicy = { maxDurationMs: 20 };
  const published = publish(workflow); const saved = {};
  const registry = createExecutorRegistry({ llm: async ({ signal }) => {
    await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
    return { outputs: { tokens: 1 } };
  }, tool: async () => { throw Error('must not run'); } });
  const result = await startWorkflowRun({ published, registry, inputs: { theme: 'night sky' },
    beforeNodeComplete: async (id, state) => { saved[id] = state; } }).completion;
  assert.equal(result.status, 'TIMED_OUT');
  assert.equal(result.nodes.after.status, 'CANCELLED');
  assert.equal(saved.start.status, 'COMPLETED');
});

test('invalid resolved-config schema is rejected when compiling', () => {
  const workflow = draft(); workflow.nodes[1].configSchema = { type: 'not-a-json-schema-type' };
  assert.throws(() => publish(workflow), { code: 'INVALID_SCHEMA' });
});

test('run policy rejects unbounded values at publish time', () => {
  const workflow = draft(); workflow.runPolicy = { maxDurationMs: 0 };
  assert.throws(() => publish(workflow), { code: 'INVALID_RUN_POLICY' });
});

test('strict contract mode requires each node output and resolved executable input schemas', () => {
  const workflow = draft(); workflow.contractMode = 'strict';
  assert.throws(() => publish(workflow), { code: 'NODE_CONTRACT_REQUIRED' });
  workflow.nodes[2].configSchema = { type: 'object' };
  assert.doesNotThrow(() => publish(workflow));
  delete workflow.nodes[2].outputSchema;
  assert.throws(() => publish(workflow), { code: 'NODE_CONTRACT_REQUIRED' });
});

test('tool timeout fails the run and prevents a dependent node from starting', async () => {
  const workflow = draft(); delete workflow.nodes[1].configSchema;
  workflow.nodes[1].type = 'tool'; workflow.nodes[1].config = {};
  const published = publish(workflow); let downstream = 0;
  const registry = createExecutorRegistry({ tool: async ({ node }) => {
    if (node.id === 'model') throw new RuntimeError('TOOL_TIMEOUT');
    downstream++; return { outputs: {} };
  } });
  const result = await startWorkflowRun({ published, registry, inputs: { theme: 'night sky' } }).completion;
  assert.equal(result.status, 'FAILED');
  assert.equal(result.nodes.model.code, 'TOOL_TIMEOUT');
  assert.equal(result.nodes.after.status, 'CANCELLED');
  assert.equal(downstream, 0);
});
