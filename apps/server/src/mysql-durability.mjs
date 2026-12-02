import { randomUUID, createHash } from 'node:crypto';
import { DataTypes } from 'sequelize';
import { isJsonValue } from '@agent-workflow-studio/workflow-core';
import { RuntimeError } from '@agent-workflow-studio/node-runtime';

const fail = code => { throw new RuntimeError(code); };
function canonicalJson(value) {
  if (Array.isArray(value)) return value.map(canonicalJson);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonicalJson(value[key])]));
  }
  return value;
}
export const hashCandidate = value => createHash('sha256').update(JSON.stringify(canonicalJson(value))).digest('hex');

export function defineDurabilityModels(sequelize) {
  const nodeRun = sequelize.models.WorkflowNodeRun ?? sequelize.define('WorkflowNodeRun', {
    runId: { type: DataTypes.STRING(36), primaryKey: true },
    nodeId: { type: DataTypes.STRING(64), primaryKey: true },
    status: { type: DataTypes.STRING(24), allowNull: false },
    code: { type: DataTypes.STRING(64), allowNull: true },
  }, { tableName: 'workflow_node_runs', timestamps: true });
  const event = sequelize.models.WorkflowEvent ?? sequelize.define('WorkflowEvent', {
    eventId: { type: DataTypes.STRING(36), primaryKey: true },
    runId: { type: DataTypes.STRING(36), allowNull: false },
    sequence: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
    type: { type: DataTypes.STRING(40), allowNull: false },
    payload: { type: DataTypes.JSON, allowNull: false },
  }, { tableName: 'workflow_events', timestamps: true, indexes: [{ fields: ['runId', 'createdAt'] }] });
  const approval = sequelize.models.WorkflowApproval ?? sequelize.define('WorkflowApproval', {
    approvalId: { type: DataTypes.STRING(36), primaryKey: true },
    runId: { type: DataTypes.STRING(36), allowNull: false },
    nodeId: { type: DataTypes.STRING(64), allowNull: false },
    reviewerId: { type: DataTypes.STRING(64), allowNull: false },
    target: { type: DataTypes.STRING(120), allowNull: false },
    candidateHash: { type: DataTypes.STRING(64), allowNull: false },
    candidate: { type: DataTypes.JSON, allowNull: true },
    baselineVersion: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
    expiresAt: { type: DataTypes.DATE(3), allowNull: false },
    status: { type: DataTypes.STRING(16), allowNull: false },
    requestId: { type: DataTypes.STRING(80), allowNull: true },
    decidedBy: { type: DataTypes.STRING(64), allowNull: true },
  }, { tableName: 'workflow_approvals', timestamps: true,
    indexes: [{ unique: true, fields: ['runId', 'nodeId'] }] });
  const operation = sequelize.models.WorkflowOperation ?? sequelize.define('WorkflowOperation', {
    operationId: { type: DataTypes.STRING(80), primaryKey: true },
    runId: { type: DataTypes.STRING(36), allowNull: false },
    target: { type: DataTypes.STRING(120), allowNull: false },
    candidateHash: { type: DataTypes.STRING(64), allowNull: false },
    baselineVersion: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
    status: { type: DataTypes.STRING(16), allowNull: false },
    result: { type: DataTypes.JSON, allowNull: true },
  }, { tableName: 'workflow_operations', timestamps: true });
  const target = sequelize.models.SyntheticTarget ?? sequelize.define('SyntheticTarget', {
    target: { type: DataTypes.STRING(120), primaryKey: true },
    version: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 0 },
    value: { type: DataTypes.JSON, allowNull: true },
    lastOperationId: { type: DataTypes.STRING(80), allowNull: true },
  }, { tableName: 'synthetic_targets', timestamps: true });
  return { nodeRun, event, approval, operation, target };
}

export function createDurabilityStore(sequelize) {
  const { nodeRun, event, approval, operation, target } = defineDurabilityModels(sequelize);
  const checkpoint = sequelize.models.WorkflowCheckpoint;
  const run = sequelize.models.WorkflowRun;
  return {
    hashCandidate,
    async recordEvent(runId, entry) {
      await sequelize.transaction(async transaction => {
        await event.create({ eventId: randomUUID(), runId, sequence: entry.sequence,
          type: entry.type, payload: entry }, { transaction });
        if (entry.type === 'node.status') {
          await nodeRun.upsert({ runId, nodeId: entry.nodeId, status: entry.status,
            code: entry.code ?? null }, { transaction });
        }
      });
    },
    async listEvents(runId) {
      const rows = await event.findAll({ where: { runId }, order: [['createdAt', 'ASC'], ['eventId', 'ASC']] });
      return rows.map(row => row.payload);
    },
    async listNodeRuns(runId) {
      const rows = await nodeRun.findAll({ where: { runId }, order: [['nodeId', 'ASC']] });
      return rows.map(row => row.toJSON());
    },
    async saveApproval(runId, nodeId, request) {
      if (!request || typeof request.reviewerId !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(request.reviewerId)
        || typeof request.target !== 'string' || !request.target || request.target.length > 120
        || request.candidate === null || !isJsonValue(request.candidate)
        || JSON.stringify(request.candidate).length > 10_000
        || !/^[a-f0-9]{64}$/.test(request.candidateHash)
        || hashCandidate(request.candidate) !== request.candidateHash
        || !Number.isSafeInteger(request.baselineVersion) || request.baselineVersion < 0
        || !Number.isSafeInteger(request.ttlMs) || request.ttlMs < 1 || request.ttlMs > 7 * 24 * 60 * 60_000) {
        fail('INVALID_APPROVAL_CONFIG');
      }
      return sequelize.transaction(async transaction => {
        const [row] = await approval.findOrCreate({ where: { runId, nodeId }, defaults: {
          approvalId: randomUUID(), runId, nodeId, reviewerId: request.reviewerId, target: request.target,
          candidateHash: request.candidateHash, candidate: request.candidate,
          baselineVersion: request.baselineVersion,
          expiresAt: new Date(Date.now() + request.ttlMs), status: 'PENDING',
        }, transaction });
        if (row.reviewerId !== request.reviewerId || row.target !== request.target
          || row.candidateHash !== request.candidateHash || row.baselineVersion !== request.baselineVersion
          || hashCandidate(row.candidate) !== request.candidateHash) {
          fail('APPROVAL_CONFLICT');
        }
        await run.update({ status: 'WAITING_APPROVAL' }, { where: { runId }, transaction });
        return row.toJSON();
      });
    },
    async getApproval(runId) {
      const row = await approval.findOne({ where: { runId, status: 'PENDING' }, order: [['createdAt', 'ASC']] })
        ?? await approval.findOne({ where: { runId }, order: [['createdAt', 'DESC']] });
      return row?.toJSON() ?? null;
    },
    async getApprovalById(id) {
      const row = await approval.findByPk(id);
      return row?.toJSON() ?? null;
    },
    async decideApproval({ runId, approvalId, actorId, requestId, decision, candidateHash, baselineVersion }) {
      if (typeof requestId !== 'string' || !/^[a-zA-Z0-9:_-]{1,80}$/.test(requestId)
        || !['approve', 'reject'].includes(decision)) fail('INVALID_APPROVAL_DECISION');
      return sequelize.transaction(async transaction => {
        const row = await approval.findByPk(approvalId, { transaction, lock: transaction.LOCK.UPDATE });
        if (!row || row.runId !== runId) fail('APPROVAL_NOT_FOUND');
        if (row.reviewerId !== actorId) fail('APPROVAL_ACTOR_MISMATCH');
        if (row.candidate === null || !isJsonValue(row.candidate)
          || hashCandidate(row.candidate) !== row.candidateHash) {
          fail('APPROVAL_CANDIDATE_CHANGED');
        }
        if (row.candidateHash !== candidateHash) fail('APPROVAL_CANDIDATE_CHANGED');
        if (row.baselineVersion !== baselineVersion) fail('APPROVAL_BASELINE_CHANGED');
        if (row.requestId === requestId) {
          if (row.status !== (decision === 'approve' ? 'APPROVED' : 'REJECTED')) fail('APPROVAL_DECISION_CONFLICT');
          return row.toJSON();
        }
        if (row.status !== 'PENDING') fail('APPROVAL_ALREADY_DECIDED');
        const currentRun = await run.findByPk(runId, { transaction, lock: transaction.LOCK.UPDATE });
        if (!currentRun || ['COMPLETED', 'FAILED', 'REJECTED', 'CANCELLED'].includes(currentRun.status)) {
          fail('APPROVAL_ALREADY_DECIDED');
        }
        if (row.expiresAt.getTime() <= Date.now()) fail('APPROVAL_EXPIRED');
        const current = await target.findByPk(row.target, { transaction, lock: transaction.LOCK.UPDATE });
        if ((current?.version ?? 0) !== row.baselineVersion) fail('APPROVAL_BASELINE_CHANGED');
        const status = decision === 'approve' ? 'APPROVED' : 'REJECTED';
        await row.update({ status, requestId, decidedBy: actorId }, { transaction });
        await event.create({ eventId: randomUUID(), runId, sequence: 0, type: 'approval.decision',
          payload: { type: 'approval.decision', runId, nodeId: row.nodeId, status, actorId } }, { transaction });
        if (decision === 'approve') {
          await checkpoint.upsert({ runId, nodeId: row.nodeId, state: { status: 'COMPLETED', route: null,
            outputs: { decision: 'approved', approvalId: row.approvalId } } }, { transaction });
          await nodeRun.upsert({ runId, nodeId: row.nodeId, status: 'COMPLETED', code: null }, { transaction });
          await run.update({ status: 'RECOVERING' }, { where: { runId }, transaction });
        } else {
          await nodeRun.upsert({ runId, nodeId: row.nodeId, status: 'REJECTED', code: null }, { transaction });
          await approval.update({ status: 'CANCELLED' }, { where: { runId, status: 'PENDING' }, transaction });
          const result = currentRun.result ?? { nodes: {} };
          const nodes = { ...result.nodes };
          for (const [id, state] of Object.entries(nodes)) {
            if (id === row.nodeId) nodes[id] = { ...state, status: 'REJECTED', code: 'APPROVAL_REJECTED' };
            else if (['PENDING', 'READY', 'WAITING_APPROVAL'].includes(state.status)) {
              nodes[id] = { ...state, status: 'CANCELLED' };
            }
          }
          await currentRun.update({ status: 'REJECTED', result: { ...result, status: 'REJECTED', nodes } }, { transaction });
        }
        return row.toJSON();
      });
    },
    async getSyntheticTarget(id) {
      const row = await target.findByPk(id);
      return row?.toJSON() ?? { target: id, version: 0, value: null, lastOperationId: null };
    },
    async getOperation(id) { const row = await operation.findByPk(id); return row?.toJSON() ?? null; },
    async executeOperation({ runId, approvalNodeId, operationId, target: targetId, candidate,
      baselineVersion, simulateUnknownAfterApply = false }) {
      if (typeof operationId !== 'string' || !/^[a-zA-Z0-9:_-]{1,80}$/.test(operationId)
        || typeof targetId !== 'string' || !targetId || targetId.length > 120
        || !isJsonValue(candidate) || JSON.stringify(candidate).length > 10_000
        || !Number.isSafeInteger(baselineVersion) || baselineVersion < 0) fail('INVALID_OPERATION_CONFIG');
      const candidateHash = hashCandidate(candidate);
      await sequelize.transaction(async transaction => {
        const existing = await operation.findByPk(operationId, { transaction });
        if (existing && (existing.target !== targetId || existing.candidateHash !== candidateHash
          || existing.baselineVersion !== baselineVersion)) fail('OPERATION_CONFLICT');
        const grant = await approval.findOne({ where: { runId, nodeId: approvalNodeId }, transaction });
        if (!grant || grant.status !== 'APPROVED' || grant.target !== targetId
          || grant.candidateHash !== candidateHash || grant.baselineVersion !== baselineVersion) fail('OPERATION_NOT_APPROVED');
        const [row] = await operation.findOrCreate({ where: { operationId }, defaults: {
          operationId, runId, target: targetId, candidateHash, baselineVersion, status: 'PENDING', result: null,
        }, transaction });
        if (row.target !== targetId || row.candidateHash !== candidateHash || row.baselineVersion !== baselineVersion) {
          fail('OPERATION_CONFLICT');
        }
      });
      let applied = false;
      const result = await sequelize.transaction(async transaction => {
        const row = await operation.findByPk(operationId, { transaction, lock: transaction.LOCK.UPDATE });
        if (row.status === 'COMPLETED') return row.result;
        await target.findOrCreate({ where: { target: targetId }, defaults: { target: targetId,
          version: 0, value: null, lastOperationId: null }, transaction });
        const current = await target.findByPk(targetId, { transaction, lock: transaction.LOCK.UPDATE });
        if (current.lastOperationId !== operationId) {
          if (current.version !== baselineVersion) fail('OPERATION_BASELINE_CHANGED');
          await current.update({ version: baselineVersion + 1, value: candidate,
            lastOperationId: operationId }, { transaction });
          applied = true;
        }
        return { target: targetId, version: current.version, value: current.value };
      });
      if (simulateUnknownAfterApply && applied) {
        await operation.update({ status: 'UNKNOWN' }, { where: { operationId, status: 'PENDING' } });
        fail('OPERATION_UNKNOWN');
      }
      await operation.update({ status: 'COMPLETED', result }, { where: { operationId } });
      return result;
    },
  };
}
