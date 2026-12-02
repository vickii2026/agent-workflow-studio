import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createConnection, createStore, initializeSchema } from '../apps/server/src/mysql-store.mjs';

test('approval decision is bound, durable and request-idempotent', { skip: process.env.DB_INTEGRATION !== '1' }, async () => {
  const db = createConnection(process.env);
  const runId = randomUUID();
  try {
    await initializeSchema(db);
    const store = createStore(db);
    await store.createRun({ runId, workflowVersionId: 'approval-test:v1', status: 'RUNNING', inputs: {}, result: null });
    await assert.rejects(store.saveApproval(runId, 'empty', { reviewerId: 'operator', target: `target-${runId}`,
      candidate: null, candidateHash: store.hashCandidate(null), baselineVersion: 0, ttlMs: 60_000 }),
    { code: 'INVALID_APPROVAL_CONFIG' });
    const candidate = { value: 'demo', count: 1 };
    const candidateHash = store.hashCandidate(candidate);
    const pending = await store.saveApproval(runId, 'review', { reviewerId: 'operator', target: `target-${runId}`,
      candidate, candidateHash, baselineVersion: 0, ttlMs: 60_000 });
    assert.equal((await store.getApproval(runId)).status, 'PENDING');
    assert.deepEqual((await store.getApproval(runId)).candidate, { count: 1, value: 'demo' });
    assert.equal(store.hashCandidate({ count: 1, value: 'demo' }), candidateHash);
    const base = { runId, approvalId: pending.approvalId, actorId: 'operator', requestId: randomUUID(),
      decision: 'approve', candidateHash, baselineVersion: 0 };
    await assert.rejects(store.decideApproval({ ...base, actorId: 'admin' }), { code: 'APPROVAL_ACTOR_MISMATCH' });
    await assert.rejects(store.decideApproval({ ...base, candidateHash: 'b'.repeat(64) }), { code: 'APPROVAL_CANDIDATE_CHANGED' });
    await assert.rejects(store.decideApproval({ ...base, baselineVersion: 1 }), { code: 'APPROVAL_BASELINE_CHANGED' });
    await db.models.WorkflowApproval.update({ candidate: null }, { where: { approvalId: pending.approvalId } });
    await assert.rejects(store.decideApproval(base), { code: 'APPROVAL_CANDIDATE_CHANGED' });
    await db.models.WorkflowApproval.update({ candidate }, { where: { approvalId: pending.approvalId } });
    const approved = await store.decideApproval(base);
    assert.equal(approved.status, 'APPROVED');
    await db.models.WorkflowApproval.update({ expiresAt: new Date(0) }, { where: { approvalId: pending.approvalId } });
    assert.equal((await store.decideApproval(base)).status, 'APPROVED');
    await assert.rejects(store.decideApproval({ ...base, decision: 'reject' }), { code: 'APPROVAL_DECISION_CONFLICT' });
    assert.equal((await store.listCheckpoints(runId)).review.status, 'COMPLETED');
    assert.ok((await store.listEvents(runId)).some(event => event.type === 'approval.decision' && event.status === 'APPROVED'));
  } finally {
    await db.models.WorkflowCheckpoint?.destroy({ where: { runId } });
    await db.models.WorkflowNodeRun?.destroy({ where: { runId } });
    await db.models.WorkflowEvent?.destroy({ where: { runId } });
    await db.models.WorkflowApproval?.destroy({ where: { runId } });
    await db.models.WorkflowRun?.destroy({ where: { runId } });
    await db.close();
  }
});

test('another pending approval remains selectable and rejection closes the run',
  { skip: process.env.DB_INTEGRATION !== '1' }, async () => {
    const db = createConnection(process.env); const runId = randomUUID();
    try {
      await initializeSchema(db);
      const store = createStore(db);
      await store.createRun({ runId, workflowVersionId: 'approval-test:v1', status: 'WAITING_APPROVAL', inputs: {},
        result: { nodes: { first: { status: 'WAITING_APPROVAL', outputs: null },
          second: { status: 'WAITING_APPROVAL', outputs: null } } } });
      const first = await store.saveApproval(runId, 'first', { reviewerId: 'operator', target: `first-${runId}`,
        candidate: { value: 'first' }, candidateHash: store.hashCandidate({ value: 'first' }), baselineVersion: 0, ttlMs: 60_000 });
      await store.saveApproval(runId, 'second', { reviewerId: 'operator', target: `second-${runId}`,
        candidate: { value: 'second' }, candidateHash: store.hashCandidate({ value: 'second' }), baselineVersion: 0, ttlMs: 60_000 });
      assert.equal((await store.getApproval(runId)).status, 'PENDING');
      await store.decideApproval({ runId, approvalId: first.approvalId, actorId: 'operator', requestId: randomUUID(),
        decision: 'approve', candidateHash: store.hashCandidate({ value: 'first' }), baselineVersion: 0 });
      assert.equal((await store.getApproval(runId)).nodeId, 'second');
      const second = await store.getApproval(runId);
      await store.decideApproval({ runId, approvalId: second.approvalId, actorId: 'operator', requestId: randomUUID(),
        decision: 'reject', candidateHash: store.hashCandidate({ value: 'second' }), baselineVersion: 0 });
      assert.equal((await store.getRun(runId)).result.nodes.second.status, 'REJECTED');
      assert.equal((await store.getRun(runId)).status, 'REJECTED');
    } finally {
      await db.models.WorkflowApproval?.destroy({ where: { runId } });
      await db.models.WorkflowEvent?.destroy({ where: { runId } });
      await db.models.WorkflowNodeRun?.destroy({ where: { runId } });
      await db.models.WorkflowRun?.destroy({ where: { runId } });
      await db.close();
    }
  });

test('operation id reconciles an acknowledged-lost synthetic write without applying twice', { skip: process.env.DB_INTEGRATION !== '1' }, async () => {
  const db = createConnection(process.env);
  const runId = randomUUID(); const operationId = randomUUID(); const target = `target-${runId}`;
  try {
    await initializeSchema(db);
    const store = createStore(db);
    await store.createRun({ runId, workflowVersionId: 'operation-test:v1', status: 'RUNNING', inputs: {}, result: null });
    const candidateHash = store.hashCandidate({ value: 'new' });
    const pending = await store.saveApproval(runId, 'review', { reviewerId: 'operator', target,
      candidate: { value: 'new' }, candidateHash, baselineVersion: 0, ttlMs: 60_000 });
    await store.decideApproval({ runId, approvalId: pending.approvalId, actorId: 'operator', requestId: randomUUID(),
      decision: 'approve', candidateHash, baselineVersion: 0 });
    const args = { runId, approvalNodeId: 'review', operationId, target, candidate: { value: 'new' }, baselineVersion: 0 };
    await assert.rejects(store.executeOperation({ ...args, simulateUnknownAfterApply: true }), { code: 'OPERATION_UNKNOWN' });
    assert.equal((await store.getOperation(operationId)).status, 'UNKNOWN');
    assert.equal((await store.getSyntheticTarget(target)).version, 1);
    const recovered = await Promise.all([store.executeOperation(args), store.executeOperation(args)]);
    assert.deepEqual(recovered.map(item => item.version), [1, 1]);
    assert.equal((await store.getOperation(operationId)).status, 'COMPLETED');
    assert.equal((await store.getSyntheticTarget(target)).version, 1);
    await assert.rejects(store.executeOperation({ ...args, candidate: { value: 'other' } }), { code: 'OPERATION_CONFLICT' });
  } finally {
    await db.models.WorkflowCheckpoint?.destroy({ where: { runId } });
    await db.models.WorkflowNodeRun?.destroy({ where: { runId } });
    await db.models.WorkflowEvent?.destroy({ where: { runId } });
    await db.models.WorkflowApproval?.destroy({ where: { runId } });
    await db.models.WorkflowOperation?.destroy({ where: { operationId } });
    await db.models.SyntheticTarget?.destroy({ where: { target } });
    await db.models.WorkflowRun?.destroy({ where: { runId } });
    await db.close();
  }
});

test('new approval decisions reject expired requests and changed server baseline', { skip: process.env.DB_INTEGRATION !== '1' }, async () => {
  const db = createConnection(process.env);
  const ids = [randomUUID(), randomUUID()];
  const targets = ids.map(id => `target-${id}`);
  try {
    await initializeSchema(db);
    const store = createStore(db);
    for (const runId of ids) await store.createRun({ runId, workflowVersionId: 'approval-test:v1',
      status: 'RUNNING', inputs: {}, result: null });
    const expired = await store.saveApproval(ids[0], 'review', { reviewerId: 'operator', target: targets[0],
      candidate: { value: 'demo' }, candidateHash: store.hashCandidate({ value: 'demo' }), baselineVersion: 0, ttlMs: 1 });
    await new Promise(resolve => setTimeout(resolve, 10));
    const decide = (runId, approvalId) => store.decideApproval({ runId, approvalId, actorId: 'operator',
      requestId: randomUUID(), decision: 'approve', candidateHash: store.hashCandidate({ value: 'demo' }), baselineVersion: 0 });
    await assert.rejects(decide(ids[0], expired.approvalId), { code: 'APPROVAL_EXPIRED' });
    const changed = await store.saveApproval(ids[1], 'review', { reviewerId: 'operator', target: targets[1],
      candidate: { value: 'demo' }, candidateHash: store.hashCandidate({ value: 'demo' }), baselineVersion: 0, ttlMs: 60_000 });
    await db.models.SyntheticTarget.create({ target: targets[1], version: 1, value: { value: 'changed' } });
    await assert.rejects(decide(ids[1], changed.approvalId), { code: 'APPROVAL_BASELINE_CHANGED' });
  } finally {
    await db.models.WorkflowApproval?.destroy({ where: { runId: ids } });
    await db.models.SyntheticTarget?.destroy({ where: { target: targets } });
    await db.models.WorkflowRun?.destroy({ where: { runId: ids } });
    await db.close();
  }
});
