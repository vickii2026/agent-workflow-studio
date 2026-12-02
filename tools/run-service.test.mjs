import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createConnection, createStore, initializeSchema } from '../apps/server/src/mysql-store.mjs';
import { createWorkflowService } from '../apps/server/src/workflow-service.mjs';
import { createExecutorRegistry } from '@agent-workflow-studio/node-runtime';

const enabled = process.env.DB_INTEGRATION === '1';
const waitFor = async (service, id, status) => {
  let last;
  for (let i = 0; i < 200; i++) {
    const row = await service.getRun(id);
    last = row;
    if (row.status === status) return row;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.fail(`Run ${id} did not reach ${status}; last=${JSON.stringify({ status: last?.status, nodes: last?.result?.nodes })}`);
};

test('approval survives pause, then an unknown effect reconciles on snapshot retry', { skip: !enabled }, async () => {
  const db = createConnection(process.env);
  const workflowId = `durable-${randomUUID().slice(0, 8)}`;
  const target = `target-${randomUUID()}`;
  const operationId = randomUUID();
  const secondTarget = `target-${randomUUID()}`;
  const secondOperationId = randomUUID();
  try {
    await initializeSchema(db);
    const store = createStore(db); const service = createWorkflowService(store);
    const inputSchema = { type: 'object', properties: {
      target: { type: 'string' }, candidate: { type: 'object' }, baselineVersion: { type: 'integer' },
      operationId: { type: 'string' },
    }, required: ['target', 'candidate', 'baselineVersion', 'operationId'], additionalProperties: false };
    const workflow = { id: workflowId, inputSchema, outputSchema: { type: 'object' }, nodes: [
      { id: 'start', type: 'start' },
      { id: 'review', type: 'approval', config: { reviewerId: 'operator', target: { $ref: 'inputs.target' },
        candidate: { $ref: 'inputs.candidate' }, baselineVersion: { $ref: 'inputs.baselineVersion' }, ttlMs: 60_000 } },
      { id: 'apply', type: 'effect', config: { approvalNodeId: 'review', operationId: { $ref: 'inputs.operationId' },
        target: { $ref: 'inputs.target' }, candidate: { $ref: 'inputs.candidate' },
        baselineVersion: { $ref: 'inputs.baselineVersion' }, simulateUnknownAfterApply: true } },
      { id: 'end', type: 'end' },
    ], edges: [{ from: 'start', to: 'review' }, { from: 'review', to: 'apply' }, { from: 'apply', to: 'end' }] };
    const published = await service.publish(workflow);
    const started = await service.startRun({ workflowVersionId: published.workflowVersionId,
      inputs: { target, candidate: { value: 'new' }, baselineVersion: 0, operationId } });
    await assert.rejects(service.decideRun(started.runId, {}, 'operator'), { code: 'RUN_ACTIVE' });
    const waiting = await waitFor(service, started.runId, 'WAITING_APPROVAL');
    assert.equal(waiting.approval.reviewerId, 'operator');
    assert.ok((await store.listEvents(started.runId)).some(event => event.status === 'WAITING_APPROVAL'));
    assert.ok((await store.listNodeRuns(started.runId)).some(node => node.nodeId === 'review' && node.status === 'WAITING_APPROVAL'));
    const decision = { approvalId: waiting.approval.approvalId, requestId: randomUUID(), decision: 'approve',
      candidateHash: waiting.approval.candidateHash, baselineVersion: 0 };
    const restoredService = createWorkflowService(store);
    await assert.rejects(restoredService.decideRun(started.runId, decision, 'admin'), { code: 'APPROVAL_ACTOR_MISMATCH' });
    await restoredService.decideRun(started.runId, decision, 'operator');
    const failed = await waitFor(restoredService, started.runId, 'FAILED');
    assert.equal(failed.result.nodes.apply.code, 'OPERATION_UNKNOWN');
    assert.equal((await store.getSyntheticTarget(target)).version, 1);
    const retry = await restoredService.retryRun(started.runId, { mode: 'snapshot' });
    const completed = await waitFor(restoredService, retry.runId, 'COMPLETED');
    assert.equal(completed.parentRunId, started.runId);
    assert.equal(completed.result.nodes.review.outputs.approvalId, completed.approval.approvalId);
    assert.ok((await store.listNodeRuns(retry.runId)).some(node => node.nodeId === 'review' && node.status === 'COMPLETED'));
    assert.equal((await store.getSyntheticTarget(target)).version, 1);
    assert.equal((await store.getOperation(operationId)).status, 'COMPLETED');
    const changed = structuredClone(workflow); changed.outputSchema = { type: 'object', properties: { value: { type: 'string' } } };
    await service.publish(changed);
    await assert.rejects(restoredService.retryRun(started.runId, { mode: 'latest' }), { code: 'RETRY_VERSION_INCOMPATIBLE' });
    const compatible = structuredClone(workflow);
    compatible.nodes.find(node => node.id === 'apply').config.simulateUnknownAfterApply = false;
    await service.publish(compatible);
    const latestRetry = await restoredService.retryRun(started.runId, { mode: 'latest' });
    const latestCompleted = await waitFor(restoredService, latestRetry.runId, 'COMPLETED');
    assert.equal(latestCompleted.workflowVersionId, `${workflowId}:v3`);
    assert.equal((await store.getSyntheticTarget(target)).version, 1);
    const laterFailure = structuredClone(compatible);
    laterFailure.nodes.splice(3, 0, { id: 'fail-later', type: 'llm' });
    laterFailure.edges = [{ from: 'start', to: 'review' }, { from: 'review', to: 'apply' },
      { from: 'apply', to: 'fail-later' }, { from: 'fail-later', to: 'end' }];
    const fourth = await service.publish(laterFailure);
    const second = await restoredService.startRun({ workflowVersionId: fourth.workflowVersionId,
      inputs: { target: secondTarget, candidate: { value: 'new' }, baselineVersion: 0, operationId: secondOperationId } });
    const secondWaiting = await waitFor(restoredService, second.runId, 'WAITING_APPROVAL');
    await restoredService.decideRun(second.runId, { approvalId: secondWaiting.approval.approvalId,
      requestId: randomUUID(), decision: 'approve', candidateHash: secondWaiting.approval.candidateHash,
      baselineVersion: 0 }, 'operator');
    const secondFailed = await waitFor(restoredService, second.runId, 'FAILED');
    assert.equal(secondFailed.result.nodes.apply.status, 'COMPLETED');
    assert.equal((await store.getSyntheticTarget(secondTarget)).version, 1);
    const secondRetry = await restoredService.retryRun(second.runId, { mode: 'snapshot' });
    await waitFor(restoredService, secondRetry.runId, 'FAILED');
    assert.equal((await store.getSyntheticTarget(secondTarget)).version, 1);
    assert.equal((await store.listEvents(secondRetry.runId)).some(event => event.nodeId === 'apply' && event.status === 'RUNNING'), false);
  } finally {
    const runs = await db.models.WorkflowRun?.findAll({ where: { workflowVersionId: [1, 2, 3, 4].map(n => `${workflowId}:v${n}`) }, attributes: ['runId'] });
    const ids = runs?.map(row => row.runId) ?? [];
    await db.models.WorkflowCheckpoint?.destroy({ where: { runId: ids } });
    await db.models.WorkflowNodeRun?.destroy({ where: { runId: ids } });
    await db.models.WorkflowEvent?.destroy({ where: { runId: ids } });
    await db.models.WorkflowApproval?.destroy({ where: { runId: ids } });
    await db.models.WorkflowOperation?.destroy({ where: { operationId: [operationId, secondOperationId] } });
    await db.models.SyntheticTarget?.destroy({ where: { target: [target, secondTarget] } });
    await db.models.WorkflowRun?.destroy({ where: { runId: ids } });
    await db.models.WorkflowVersion?.destroy({ where: { workflowId } });
    await db.models.WorkflowHead?.destroy({ where: { workflowId } });
    await db.close();
  }
});

test('timed-out run retries from committed checkpoints into a linked run', { skip: !enabled }, async () => {
  const db = createConnection(process.env);
  const workflowId = `timeout-${randomUUID().slice(0, 8)}`;
  let runIds = [];
  try {
    await initializeSchema(db);
    const store = createStore(db);
    let attempts = 0;
    const runtime = { registryFor: () => createExecutorRegistry({ transform: async ({ signal }) => {
      if (++attempts === 1) await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
      return { outputs: { value: 'done' } };
    } }) };
    const service = createWorkflowService(store, { runtime });
    const published = await service.publish({ id: workflowId, inputSchema: { type: 'object' },
      outputSchema: { type: 'object' }, runPolicy: { maxDurationMs: 100 },
      nodes: [{ id: 'start', type: 'start' }, { id: 'work', type: 'transform' }, { id: 'end', type: 'end' }],
      edges: [{ from: 'start', to: 'work' }, { from: 'work', to: 'end' }] });
    const first = await service.startRun({ workflowVersionId: published.workflowVersionId, inputs: {} });
    runIds.push(first.runId);
    const timedOut = await waitFor(service, first.runId, 'TIMED_OUT');
    assert.equal(timedOut.result.nodes.start.status, 'COMPLETED');
    assert.equal(timedOut.result.nodes.end.status, 'CANCELLED');
    const retry = await service.retryRun(first.runId, { mode: 'snapshot' });
    runIds.push(retry.runId);
    const completed = await waitFor(service, retry.runId, 'COMPLETED');
    assert.equal(completed.parentRunId, first.runId);
    assert.equal(completed.result.nodes.work.outputs.value, 'done');
    assert.equal(attempts, 2);
    assert.equal((await store.listEvents(retry.runId)).some(event => event.nodeId === 'start' && event.status === 'RUNNING'), false);
  } finally {
    await db.models.WorkflowCheckpoint?.destroy({ where: { runId: runIds } });
    await db.models.WorkflowNodeRun?.destroy({ where: { runId: runIds } });
    await db.models.WorkflowEvent?.destroy({ where: { runId: runIds } });
    await db.models.WorkflowRun?.destroy({ where: { runId: runIds } });
    await db.models.WorkflowVersion?.destroy({ where: { workflowId } });
    await db.models.WorkflowHead?.destroy({ where: { workflowId } });
    await db.close();
  }
});
