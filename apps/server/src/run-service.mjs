import { randomUUID } from 'node:crypto';
import Ajv from 'ajv';
import { guestCanRun, guestCreationQuota } from './guest-policy.mjs';
import { isJsonValue } from '@agent-workflow-studio/workflow-core';
import { startWorkflowRun } from '@agent-workflow-studio/node-runtime';

const ajv = new Ajv({ strict: true });
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function retryCompatible(original, latest, checkpoints) {
  const oldFlow = original.workflow; const nextFlow = latest.workflow;
  if ((oldFlow.runPolicy?.mode ?? 'dag') !== (nextFlow.runPolicy?.mode ?? 'dag')
    || (oldFlow.runPolicy?.mode === 'ordered' && !same(original.plan.order, latest.plan.order))) return false;
  if (oldFlow.id !== nextFlow.id || !same(oldFlow.inputSchema, nextFlow.inputSchema)
    || !same(oldFlow.outputSchema, nextFlow.outputSchema) || !same(oldFlow.edges, nextFlow.edges)
    || oldFlow.nodes.length !== nextFlow.nodes.length) return false;
  const nextNodes = new Map(nextFlow.nodes.map(node => [node.id, node]));
  return oldFlow.nodes.every(node => {
    const next = nextNodes.get(node.id);
    if (!next || node.type !== next.type || !same(node.dependsOn ?? [], next.dependsOn ?? [])
      || !same(node.outputSchema ?? null, next.outputSchema ?? null)) return false;
    return !Object.hasOwn(checkpoints, node.id) || same(node, next);
  });
}

export function createRunService(store, runtime, getVersion, ServiceError) {
  const active = new Map();
  const claiming = new Set();
  const persistenceFailures = new Set();
  const reserve = guestCreationQuota();
  const reserveAttempt = (tenant, published) => {
    if (!reserve(tenant, published.workflow.id)) throw new ServiceError('GUEST_CREATION_LIMIT', 429);
  };
  async function checkGuest(published, tenantId) {
    if (!tenantId.startsWith('guest-')) return;
    if (!guestCanRun(published.workflow)
      || (await store.getAcceptedVersion(published.workflow.id))?.workflowVersionId !== published.workflowVersionId) {
      throw new ServiceError('GUEST_WORKFLOW_NOT_ALLOWED', 403);
    }
  }
  function visibleStatus(row, wasActive) {
    if (persistenceFailures.has(row.runId)) return 'PERSISTENCE_ERROR';
    if (active.has(row.runId)) return 'RUNNING';
    // A DB read may have observed RUNNING just before the final commit removed the owner.
    if (['RUNNING', 'RECOVERING'].includes(row.status)) return wasActive ? 'RUNNING' : 'INTERRUPTED';
    return row.status;
  }
  async function ownedRun(id, tenantId) {
    const row = await store.getRun(id);
    if (!row || (row.tenantId ?? 'local') !== tenantId) throw new ServiceError('RUN_NOT_FOUND', 404);
    return row;
  }

  function launch(record, published, initialNodes = {}) {
    const registry = runtime.registryFor(published, id => store.getVersion(id));
    const execution = startWorkflowRun({ published, registry, runId: record.runId,
      inputs: record.inputs, metadata: { tenantId: record.tenantId ?? 'local' }, initialNodes,
      beforeNodeComplete: (nodeId, state) => store.saveCheckpoint(record.runId, nodeId, state),
      beforeNodePause: (nodeId, result) => store.saveApproval(record.runId, nodeId, result.approval) });
    active.set(record.runId, execution);
    const persistedEvents = (async () => {
      for await (const event of execution.events) await store.recordEvent?.(record.runId, event);
    })().catch(error => { execution.cancel(); return error; });
    void execution.completion.then(async result => {
      const eventError = await persistedEvents;
      if (eventError) throw eventError;
      await store.updateRun(record.runId, { status: result.status, result });
    },
      () => store.updateRun(record.runId, { status: 'FAILED', result: null })).catch(() => {
      persistenceFailures.add(record.runId);
      process.stderr.write(`RUN_PERSISTENCE_FAILED ${record.runId}\n`);
    }).finally(() => active.delete(record.runId));
    return { runId: record.runId, workflowVersionId: record.workflowVersionId, status: 'RUNNING' };
  }

  return {
    async listRuns(tenantId = 'local') {
      const atRead = new Set(active.keys());
      const rows = await store.listRuns(tenantId);
      return rows.map(row => ({ ...row, status: visibleStatus(row, atRead.has(row.runId)) }));
    },
    async startRun({ workflowVersionId, inputs, requireAccepted = false } = {}, tenantId = 'local') {
      if (typeof workflowVersionId !== 'string') throw new ServiceError('INVALID_VERSION_ID');
      const published = await getVersion(workflowVersionId);
      await checkGuest(published, tenantId);
      if (requireAccepted && (await store.getAcceptedVersion(published.workflow.id))?.workflowVersionId !== workflowVersionId) {
        throw new ServiceError('VERSION_NOT_ACCEPTED', 409);
      }
      if (tenantId !== 'local' && published.workflow.nodes.some(node =>
        ['approval', 'effect', 'subflow'].includes(node.type))) throw new ServiceError('TENANT_WORKFLOW_NOT_ALLOWED', 403);
      if (!isJsonValue(inputs) || JSON.stringify(inputs).length > 100_000
        || !ajv.compile(published.workflow.inputSchema)(inputs)) throw new ServiceError('INVALID_RUN_INPUT', 422);
      const record = { runId: randomUUID(), tenantId, workflowVersionId, status: 'RUNNING', inputs, result: null };
      reserveAttempt(tenantId, published);
      await store.createRun(record);
      try { return launch(record, published); }
      catch (error) { await store.updateRun(record.runId, { status: 'FAILED' }); throw error; }
    },
    async getRun(id, tenantId = 'local') {
      const wasActive = active.has(id);
      const run = await ownedRun(id, tenantId);
      const approval = await store.getApproval?.(id);
      const visible = { ...run, ...(approval ? { approval: {
        approvalId: approval.approvalId, nodeId: approval.nodeId, reviewerId: approval.reviewerId,
        target: approval.target, candidate: approval.candidate, candidateHash: approval.candidateHash,
        baselineVersion: approval.baselineVersion, expiresAt: approval.expiresAt, status: approval.status,
      } } : {}) };
      return { ...visible, status: visibleStatus(run, wasActive) };
    },
    async listRunEvents(id, tenantId = 'local') {
      await ownedRun(id, tenantId);
      return store.listEvents?.(id) ?? [];
    },
    async getTrace(id, tenantId = 'local') {
      const events = await this.listRunEvents(id, tenantId);
      return events.filter(event => event.type === 'trace.span');
    },
    async listNodeRuns(id, tenantId = 'local') {
      await ownedRun(id, tenantId);
      return store.listNodeRuns?.(id) ?? [];
    },
    async decideRun(id, body, actorId, tenantId = 'local') {
      await ownedRun(id, tenantId);
      if (!store.decideApproval) throw new ServiceError('APPROVAL_STORE_NOT_CONFIGURED', 503);
      if (active.has(id) || claiming.has(id)) {
        const recorded = await store.getApprovalById?.(body?.approvalId);
        if (recorded?.runId === id && recorded.decidedBy === actorId && recorded.requestId === body.requestId
          && recorded.candidateHash === body.candidateHash && recorded.baselineVersion === body.baselineVersion
          && recorded.status === (body.decision === 'approve' ? 'APPROVED' : 'REJECTED')) return this.getRun(id, tenantId);
        throw new ServiceError('RUN_ACTIVE', 409);
      }
      await store.decideApproval({ ...body, runId: id, actorId });
      const row = await ownedRun(id, tenantId);
      if (row?.status === 'RECOVERING' && !active.has(id) && !claiming.has(id)) {
        try { await this.resumeRun(id, tenantId); }
        catch (error) { if (!['RUN_ACTIVE', 'RUN_ALREADY_CLAIMED'].includes(error?.code)) throw error; }
      }
      return this.getRun(id, tenantId);
    },
    async retryRun(id, { mode = 'snapshot' } = {}, tenantId = 'local') {
      if (!['snapshot', 'latest', 'accepted'].includes(mode)) throw new ServiceError('INVALID_RETRY_MODE');
      const previous = await ownedRun(id, tenantId);
      if (active.has(id)) throw new ServiceError('RUN_ACTIVE', 409);
      if (!['FAILED', 'TIMED_OUT', 'CANCELLED'].includes(previous.status)) throw new ServiceError('RUN_NOT_RETRYABLE', 409);
      const original = await getVersion(previous.workflowVersionId);
      const initialNodes = await store.listCheckpoints(id);
      let published = original;
      if (mode !== 'snapshot') {
        published = mode === 'accepted' ? await store.getAcceptedVersion(original.workflow.id)
          : await store.getLatestVersion?.(original.workflow.id);
        if (!published) throw new ServiceError('VERSION_NOT_FOUND', 404);
        if (!retryCompatible(original, published, initialNodes)) {
          throw new ServiceError('RETRY_VERSION_INCOMPATIBLE', 409);
        }
      }
      await checkGuest(published, tenantId);
      const record = { runId: randomUUID(), parentRunId: id, tenantId, workflowVersionId: published.workflowVersionId,
        status: 'RUNNING', inputs: previous.inputs, result: null };
      reserveAttempt(tenantId, published);
      const copiedNodes = await store.createRetryRun(record, id, initialNodes);
      try { return launch(record, published, copiedNodes); }
      catch (error) { await store.updateRun(record.runId, { status: 'FAILED' }); throw error; }
    },
    async resumeRun(id, tenantId = 'local') {
      await ownedRun(id, tenantId);
      if (active.has(id) || claiming.has(id)) throw new ServiceError('RUN_ACTIVE', 409);
      claiming.add(id);
      try {
        const record = await ownedRun(id, tenantId);
        if (!['RUNNING', 'RECOVERING'].includes(record.status)) throw new ServiceError('RUN_NOT_RECOVERABLE', 409);
        const published = await getVersion(record.workflowVersionId);
        await checkGuest(published, tenantId);
        const initialNodes = await store.listCheckpoints(id);
        reserveAttempt(tenantId, published);
        if (!await store.claimRecovery(id)) throw new ServiceError('RUN_ALREADY_CLAIMED', 409);
        try { return launch(record, published, initialNodes); }
        catch (error) { await store.updateRun(id, { status: 'FAILED' }); throw error; }
      } finally { claiming.delete(id); }
    },
    async cancelRun(id, tenantId = 'local') {
      await ownedRun(id, tenantId);
      const execution = active.get(id);
      if (!execution) throw new ServiceError('RUN_NOT_ACTIVE', 409);
      execution.cancel();
      return { runId: id, status: 'CANCELLING' };
    },
  };
}
