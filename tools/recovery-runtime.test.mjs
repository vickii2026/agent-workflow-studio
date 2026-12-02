import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorkflowRepository } from '../packages/workflow-core/src/index.mjs';
import { createExecutorRegistry, startWorkflowRun } from '../packages/node-runtime/src/index.mjs';

const workflow = { id: 'resume-demo', inputSchema: { type: 'object' }, outputSchema: { type: 'object' },
  nodes: [{ id: 'start', type: 'start' }, { id: 'first', type: 'transform' },
    { id: 'second', type: 'transform' }, { id: 'end', type: 'end' }],
  edges: [{ from: 'start', to: 'first' }, { from: 'first', to: 'second' }, { from: 'second', to: 'end' }] };
const repository = createWorkflowRepository();
repository.saveDraft(workflow);
const published = repository.publish(workflow.id);

test('resume skips committed nodes and keeps original run ID', async () => {
  const calls = []; const checkpoints = {};
  const registry = createExecutorRegistry({ transform: async ({ node }) => {
    calls.push(node.id); return { outputs: { value: node.id } };
  } });
  const first = startWorkflowRun({ published, registry, inputs: {}, runId: 'original-run',
    beforeNodeComplete: async (id, state) => { checkpoints[id] = state; } });
  assert.equal((await first.completion).status, 'COMPLETED');
  calls.length = 0;
  const second = startWorkflowRun({ published, registry, inputs: {}, runId: 'original-run',
    initialNodes: Object.fromEntries(Object.entries(checkpoints).filter(([id]) => id !== 'second' && id !== 'end')) });
  const result = await second.completion;
  assert.equal(result.status, 'COMPLETED');
  assert.deepEqual(calls, ['second']);
  assert.equal(result.runId, 'original-run');
});

test('checkpoint failure fails run before successor starts', async () => {
  const calls = [];
  const registry = createExecutorRegistry({ transform: async ({ node }) => {
    calls.push(node.id); return { outputs: { value: node.id } };
  } });
  const run = startWorkflowRun({ published, registry, inputs: {},
    beforeNodeComplete: async id => { if (id === 'first') throw Error('database unavailable'); } });
  const result = await run.completion;
  assert.equal(result.status, 'FAILED');
  assert.deepEqual(calls, ['first']);
  assert.equal(result.nodes.second.status, 'CANCELLED');
});

test('resume rejects a condition checkpoint with an impossible route', () => {
  const conditional = { id: 'resume-condition', inputSchema: { type: 'object' }, outputSchema: { type: 'object' },
    nodes: [{ id: 'start', type: 'start' }, { id: 'choice', type: 'condition' },
      { id: 'yes', type: 'transform' }, { id: 'end', type: 'end' }],
    edges: [{ from: 'start', to: 'choice' }, { from: 'choice', to: 'yes', when: 'yes' },
      { from: 'yes', to: 'end' }] };
  const versions = createWorkflowRepository();
  versions.saveDraft(conditional);
  assert.throws(() => startWorkflowRun({ published: versions.publish(conditional.id),
    registry: createExecutorRegistry(), inputs: {}, initialNodes: {
      start: { status: 'COMPLETED', outputs: {}, route: null },
      choice: { status: 'COMPLETED', outputs: {}, route: 'unknown' },
    } }), { code: 'INVALID_CHECKPOINT' });
});

test('approval pause is persisted before WAITING_APPROVAL and persistence failure stops the run', async () => {
  const draft = { id: 'approval-pause', inputSchema: { type: 'object' }, outputSchema: { type: 'object' },
    nodes: [{ id: 'start', type: 'start' }, { id: 'approval', type: 'approval' },
      { id: 'after', type: 'transform' }, { id: 'end', type: 'end' }],
    edges: [{ from: 'start', to: 'approval' }, { from: 'approval', to: 'after' }, { from: 'after', to: 'end' }] };
  const versions = createWorkflowRepository(); versions.saveDraft(draft);
  const pinned = versions.publish(draft.id);
  const calls = [];
  const registry = createExecutorRegistry({ approval: async () => ({ waitForApproval: true, approval: { reviewerId: 'operator' } }),
    transform: async () => { calls.push('after'); return { outputs: {} }; } });
  const waiting = await startWorkflowRun({ published: pinned, registry, inputs: {},
    beforeNodePause: async (id, result) => { calls.push(id); assert.equal(result.approval.reviewerId, 'operator'); } }).completion;
  assert.equal(waiting.status, 'WAITING_APPROVAL');
  assert.deepEqual(calls, ['approval']);
  const failed = await startWorkflowRun({ published: pinned, registry, inputs: {},
    beforeNodePause: async () => { throw Error('database unavailable'); } }).completion;
  assert.equal(failed.status, 'FAILED');
  assert.equal(failed.nodes.approval.code, 'CHECKPOINT_FAILED');
  assert.deepEqual(calls, ['approval']);
});
