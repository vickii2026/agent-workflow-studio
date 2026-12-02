import assert from 'node:assert/strict';
import test from 'node:test';
import { createWorkflowService } from '../apps/server/src/workflow-service.mjs';

const workflow = { id: 'review-demo', inputSchema: { type: 'object', properties: { request: { type: 'string' } }, required: ['request'] },
  outputSchema: { type: 'object' }, nodes: [
    { id: 'start', type: 'start' }, { id: 'prepare', type: 'transform', config: { value: { $ref: 'inputs.request' } } },
    { id: 'check', type: 'transform' }, { id: 'format', type: 'transform' }, { id: 'end', type: 'end' }],
  edges: [{ from: 'start', to: 'prepare' }, { from: 'prepare', to: 'check' },
    { from: 'check', to: 'format' }, { from: 'format', to: 'end' }] };

function fakeStore() {
  const versions = new Map(); const runs = new Map(); const checkpoints = new Map();
  return {
    async listVersions() { return [...versions.values()].map(({ workflowVersionId, contentHash, publishedAt, workflow }) =>
      ({ workflowVersionId, contentHash, publishedAt, workflow })); },
    async getVersion(id) { return versions.get(id) ?? null; },
    async publish(plan) { const number = [...versions.keys()].filter(id => id.startsWith(`${plan.workflowId}:v`)).length + 1;
      const value = { workflowVersionId: `${plan.workflowId}:v${number}`, contentHash: plan.contentHash,
        workflow: structuredClone(plan.workflow), plan: structuredClone(plan), publishedAt: new Date().toISOString() };
      versions.set(value.workflowVersionId, value); return value; },
    async createRun(run) { runs.set(run.runId, structuredClone(run)); },
    async updateRun(id, patch) { Object.assign(runs.get(id), structuredClone(patch)); },
    async getRun(id) { return structuredClone(runs.get(id) ?? null); },
    async listRuns() { return [...runs.values()].map(({ runId, workflowVersionId, status }) => ({ runId, workflowVersionId, status })); },
    async saveCheckpoint(runId, nodeId, state) {
      const nodes = checkpoints.get(runId) ?? {};
      nodes[nodeId] = structuredClone(state); checkpoints.set(runId, nodes);
    },
    async listCheckpoints(id) { return structuredClone(checkpoints.get(id) ?? {}); },
    async claimRecovery(id) { const run = runs.get(id); if (!run || !['RUNNING', 'RECOVERING'].includes(run.status)) return false;
      run.status = 'RECOVERING'; return true; },
  };
}

test('publish binds immutable numbered snapshots and returns server graph', async () => {
  const service = createWorkflowService(fakeStore());
  const first = await service.publish(workflow);
  const changed = structuredClone(workflow); changed.nodes[1].config.value = 'revised';
  const second = await service.publish(changed);
  assert.equal(first.workflowVersionId, 'review-demo:v1');
  assert.equal(second.workflowVersionId, 'review-demo:v2');
  assert.notEqual(first.contentHash, second.contentHash);
  assert.equal((await service.listVersions())[0].executionAvailable, true);
  assert.equal((await service.getVersion(first.workflowVersionId)).workflow.nodes[1].config.value.$ref, 'inputs.request');
});

test('subflow must reference a published version and cannot recurse', async () => {
  const service = createWorkflowService(fakeStore());
  const parent = structuredClone(workflow);
  parent.nodes[1] = { id: 'prepare', type: 'subflow', config: { workflowVersionId: 'missing:v1' } };
  await assert.rejects(service.validate(parent), error => error.code === 'SUBFLOW_NOT_FOUND');
  parent.nodes[1].config.workflowVersionId = 'review-demo:v1';
  await assert.rejects(service.validate(parent), error => error.code === 'RECURSIVE_SUBFLOW');
});

test('run uses a published snapshot and persists final result', async () => {
  const service = createWorkflowService(fakeStore());
  const published = await service.publish(workflow);
  const started = await service.startRun({ workflowVersionId: published.workflowVersionId, inputs: { request: 'hello' } });
  assert.equal(started.workflowVersionId, published.workflowVersionId);
  let result;
  for (let attempt = 0; attempt < 20; attempt++) {
    result = await service.getRun(started.runId);
    if (result.status !== 'RUNNING') break;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.equal(result.status, 'COMPLETED');
  assert.equal(result.result.nodes.prepare.outputs.value, 'hello');
});

test('new LLM executor is present and invalid input fails before a run is created', async () => {
  const service = createWorkflowService(fakeStore());
  const unsupported = structuredClone(workflow); unsupported.nodes[1].type = 'llm';
  const published = await service.publish(unsupported);
  const started = await service.startRun({ workflowVersionId: published.workflowVersionId, inputs: { request: 'hello' } });
  for (let attempt = 0; attempt < 20 && (await service.getRun(started.runId)).status === 'RUNNING'; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.equal((await service.getRun(started.runId)).status, 'FAILED');
  assert.equal((await service.getRun(started.runId)).result.nodes.prepare.code, 'INVALID_LLM_CONFIG');
  const runnable = await service.publish(workflow);
  await assert.rejects(service.startRun({ workflowVersionId: runnable.workflowVersionId, inputs: {} }),
    error => error.code === 'INVALID_RUN_INPUT');
});

test('subflow preload stops at the same depth bound as the compiler', async () => {
  let lookups = 0;
  const store = { ...fakeStore(), async getVersion(id) {
    lookups++;
    const level = Number(id.match(/child-([0-9]+):v1/)?.[1]);
    return { workflowVersionId: id, workflow: { ...structuredClone(workflow), id: `child-${level}`,
      nodes: [{ id: 'start', type: 'start' }, { id: 'nested', type: 'subflow',
        config: { workflowVersionId: `child-${level + 1}:v1` } }, { id: 'end', type: 'end' }],
      edges: [{ from: 'start', to: 'nested' }, { from: 'nested', to: 'end' }] } };
  } };
  const parent = structuredClone(workflow);
  parent.nodes[1] = { id: 'prepare', type: 'subflow', config: { workflowVersionId: 'child-0:v1' } };
  await assert.rejects(createWorkflowService(store).validate(parent), error => error.code === 'SUBFLOW_DEPTH_EXCEEDED');
  assert.ok(lookups <= 16);
});

test('failed child workflow fails its parent subflow and skips successors', async () => {
  const service = createWorkflowService(fakeStore());
  const child = structuredClone(workflow); child.id = 'child-fault';
  child.nodes[1] = { id: 'prepare', type: 'llm', config: {} };
  const publishedChild = await service.publish(child);
  const parent = structuredClone(workflow); parent.id = 'parent-fault';
  parent.nodes[1] = { id: 'prepare', type: 'subflow', config: { workflowVersionId: publishedChild.workflowVersionId } };
  const publishedParent = await service.publish(parent);
  const started = await service.startRun({ workflowVersionId: publishedParent.workflowVersionId, inputs: { request: 'fixture' } });
  let run;
  for (let attempt = 0; attempt < 30; attempt++) {
    run = await service.getRun(started.runId);
    if (run.status !== 'RUNNING') break;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.equal(run.status, 'FAILED');
  assert.equal(run.result.nodes.prepare.code, 'SUBFLOW_FAILED');
  assert.equal(run.result.nodes.check.status, 'CANCELLED');
});

test('run persistence failure is surfaced without an unhandled rejection', async () => {
  const store = { ...fakeStore(), async updateRun() { throw Error('database unavailable'); } };
  const service = createWorkflowService(store);
  const published = await service.publish(workflow);
  const started = await service.startRun({ workflowVersionId: published.workflowVersionId, inputs: { request: 'hello' } });
  let run;
  for (let attempt = 0; attempt < 20; attempt++) {
    run = await service.getRun(started.runId);
    if (run.status === 'PERSISTENCE_ERROR') break;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.equal(run.status, 'PERSISTENCE_ERROR');
  assert.equal((await service.listRuns()).find(item => item.runId === started.runId).status, 'PERSISTENCE_ERROR');
});
