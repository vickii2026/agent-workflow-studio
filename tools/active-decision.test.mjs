import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorkflowRepository } from '../packages/workflow-core/src/index.mjs';
import { createExecutorRegistry } from '../packages/node-runtime/src/index.mjs';
import { createRunService } from '../apps/server/src/run-service.mjs';

test('reads spanning the final commit never report an interrupted run', async () => {
  const repo = createWorkflowRepository();
  repo.saveDraft({ id: 'poll-race', inputSchema: { type: 'object' }, outputSchema: { type: 'object' },
    nodes: [{ id: 'start', type: 'start' }, { id: 'end', type: 'end' }], edges: [{ from: 'start', to: 'end' }] });
  const version = repo.publish('poll-race');
  const reads = Promise.withResolvers(); const events = Promise.withResolvers(); const commit = Promise.withResolvers();
  let row;
  const snapshot = async () => { const value = structuredClone(row); await reads.promise; return value; };
  const store = { createRun: record => { row = structuredClone(record); }, saveCheckpoint() {},
    recordEvent: () => events.promise, async updateRun(id, patch) { Object.assign(row, patch); commit.resolve(); },
    getRun: snapshot, listRuns: async () => [await snapshot()] };
  const service = createRunService(store, { registryFor: () => createExecutorRegistry() }, () => version, Error);
  const { runId } = await service.startRun({ workflowVersionId: version.workflowVersionId, inputs: {} });
  const detail = service.getRun(runId); const history = service.listRuns();
  events.resolve(); await commit.promise; await new Promise(resolve => setImmediate(resolve)); reads.resolve();
  for (const status of [(await detail).status, (await history)[0].status]) {
    assert.ok(['RUNNING', 'COMPLETED'].includes(status), status);
  }
  assert.equal((await service.getRun(runId)).status, 'COMPLETED');
});

test('an identical recorded decision is replay-safe while the resumed run is active', async () => {
  const versions = createWorkflowRepository();
  versions.saveDraft({ id: 'decision-replay', inputSchema: { type: 'object' }, outputSchema: { type: 'object' },
    nodes: [{ id: 'start', type: 'start' }, { id: 'review', type: 'approval' }, { id: 'end', type: 'end' }],
    edges: [{ from: 'start', to: 'review' }, { from: 'review', to: 'end' }] });
  const published = versions.publish('decision-replay');
  const rows = new Map(); let release;
  const gate = new Promise(resolve => { release = resolve; });
  let approval;
  const store = {
    async createRun(row) { rows.set(row.runId, structuredClone(row)); },
    async updateRun(id, patch) { Object.assign(rows.get(id), patch); },
    async getRun(id) { return rows.get(id) ?? null; },
    async saveCheckpoint() {},
    async saveApproval(runId, nodeId) { approval = { approvalId: 'approval-1', runId, nodeId,
      reviewerId: 'operator', target: 'demo', candidateHash: 'a'.repeat(64), baselineVersion: 0,
      status: 'PENDING' }; return approval; },
    async getApproval() { return approval; },
    async getApprovalById() { return approval; },
    async decideApproval() { assert.fail('duplicate must not decide twice'); },
    async recordEvent() { await gate; },
  };
  class ServiceError extends Error { constructor(code, status = 400) { super(code); this.code = code; this.status = status; } }
  const runtime = { registryFor: () => createExecutorRegistry({ approval: async () => ({ waitForApproval: true }) }) };
  const service = createRunService(store, runtime, async () => published, ServiceError);
  const started = await service.startRun({ workflowVersionId: published.workflowVersionId, inputs: {} });
  for (let i = 0; i < 20 && !approval; i++) await new Promise(resolve => setTimeout(resolve, 0));
  assert.ok(approval);
  approval = { ...approval, status: 'APPROVED', requestId: 'same', decidedBy: 'operator' };
  const replay = await service.decideRun(started.runId, { approvalId: approval.approvalId,
    requestId: 'same', decision: 'approve', candidateHash: approval.candidateHash,
    baselineVersion: 0 }, 'operator');
  assert.equal(replay.approval.status, 'APPROVED');
  release();
});
