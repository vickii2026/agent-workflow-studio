import { randomUUID } from 'node:crypto';
import { DataTypes, Op } from 'sequelize';
import { Sequelize } from 'sequelize-typescript';
import { createDurabilityStore, defineDurabilityModels } from './mysql-durability.mjs';
import { createAssetStore, defineAssetModel } from './asset-store.mjs';
import { acceptanceStore, defineAcceptance } from './acceptance-store.mjs';

export function createConnection(env = process.env) {
  if (!env.MYSQL_DATABASE || !env.MYSQL_USER || env.MYSQL_PASSWORD === undefined) {
    throw Error('MYSQL_CONFIG_REQUIRED');
  }
  return new Sequelize(env.MYSQL_DATABASE, env.MYSQL_USER, env.MYSQL_PASSWORD, {
    dialect: 'mysql', logging: false, pool: { max: 5, min: 0, idle: 10_000 },
    ...(env.MYSQL_SOCKET ? { dialectOptions: { socketPath: env.MYSQL_SOCKET } }
      : { host: env.MYSQL_HOST ?? '127.0.0.1', port: Number(env.MYSQL_PORT ?? 3306) }),
  });
}

function models(sequelize) {
  const head = sequelize.models.WorkflowHead ?? sequelize.define('WorkflowHead', {
    workflowId: { type: DataTypes.STRING(64), primaryKey: true },
    latestVersion: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 0 },
  }, { tableName: 'workflow_heads', timestamps: false });
  const version = sequelize.models.WorkflowVersion ?? sequelize.define('WorkflowVersion', {
    workflowVersionId: { type: DataTypes.STRING(80), primaryKey: true },
    workflowId: { type: DataTypes.STRING(64), allowNull: false },
    versionNumber: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
    contentHash: { type: DataTypes.STRING(64), allowNull: false },
    workflow: { type: DataTypes.JSON, allowNull: false },
    plan: { type: DataTypes.JSON, allowNull: false },
    publishedAt: { type: DataTypes.DATE(3), allowNull: false },
  }, { tableName: 'workflow_versions', timestamps: false,
    indexes: [{ unique: true, fields: ['workflowId', 'versionNumber'] }] });
  const run = sequelize.models.WorkflowRun ?? sequelize.define('WorkflowRun', {
    runId: { type: DataTypes.STRING(36), primaryKey: true },
    tenantId: { type: DataTypes.STRING(64), allowNull: false, defaultValue: 'local' },
    workflowVersionId: { type: DataTypes.STRING(80), allowNull: false },
    parentRunId: { type: DataTypes.STRING(36), allowNull: true },
    recoveryNonce: { type: DataTypes.STRING(36), allowNull: true },
    status: { type: DataTypes.STRING(24), allowNull: false },
    inputs: { type: DataTypes.JSON, allowNull: false },
    result: { type: DataTypes.JSON, allowNull: true },
  }, { tableName: 'workflow_runs', timestamps: true });
  const checkpoint = sequelize.models.WorkflowCheckpoint ?? sequelize.define('WorkflowCheckpoint', {
    runId: { type: DataTypes.STRING(36), primaryKey: true },
    nodeId: { type: DataTypes.STRING(64), primaryKey: true },
    state: { type: DataTypes.JSON, allowNull: false },
  }, { tableName: 'workflow_checkpoints', timestamps: true });
  return { head, version, run, checkpoint };
}

export async function initializeSchema(sequelize) {
  models(sequelize);
  defineDurabilityModels(sequelize);
  defineAssetModel(sequelize);
  defineAcceptance(sequelize);
  await sequelize.authenticate();
  await sequelize.sync();
  const columns = await sequelize.getQueryInterface().describeTable('workflow_runs');
  for (const name of ['parentRunId', 'recoveryNonce']) {
    if (!columns[name]) await sequelize.getQueryInterface().addColumn('workflow_runs', name, {
      type: DataTypes.STRING(36), allowNull: true,
    });
  }
  if (!columns.tenantId) await sequelize.getQueryInterface().addColumn('workflow_runs', 'tenantId', {
    type: DataTypes.STRING(64), allowNull: false, defaultValue: 'local',
  });
  const assetColumns = await sequelize.getQueryInterface().describeTable('generated_assets');
  if (!assetColumns.tenantId) await sequelize.getQueryInterface().addColumn('generated_assets', 'tenantId', {
    type: DataTypes.STRING(64), allowNull: false, defaultValue: 'local',
  });
  const approvalColumns = await sequelize.getQueryInterface().describeTable('workflow_approvals');
  if (!approvalColumns.candidate) await sequelize.getQueryInterface().addColumn('workflow_approvals', 'candidate', {
    type: DataTypes.JSON, allowNull: true,
  });
}

export function createStore(sequelize) {
  const { head, version, run, checkpoint } = models(sequelize);
  return {
    ...createDurabilityStore(sequelize),
    ...createAssetStore(sequelize),
    ...acceptanceStore(sequelize, { head, version, run }),
    async listVersions() {
      const records = await version.findAll({ attributes: ['workflowVersionId', 'workflowId', 'contentHash', 'publishedAt', 'workflow'],
        order: [['publishedAt', 'DESC'], ['versionNumber', 'DESC']], limit: 200 });
      return records.map(item => item.toJSON());
    },
    async getVersion(id) {
      const record = await version.findByPk(id);
      return record?.toJSON() ?? null;
    },
    async getLatestVersion(workflowId) {
      const current = await head.findByPk(workflowId);
      if (!current?.latestVersion) return null;
      const record = await version.findByPk(`${workflowId}:v${current.latestVersion}`);
      return record?.toJSON() ?? null;
    },
    async publish(plan) {
      await head.findOrCreate({ where: { workflowId: plan.workflowId }, defaults: { latestVersion: 0 } });
      return sequelize.transaction(async transaction => {
        const current = await head.findByPk(plan.workflowId, { transaction, lock: transaction.LOCK.UPDATE });
        const next = current.latestVersion + 1;
        const published = {
          workflowVersionId: `${plan.workflowId}:v${next}`, workflowId: plan.workflowId, versionNumber: next,
          contentHash: plan.contentHash, workflow: plan.workflow, plan, publishedAt: new Date(),
        };
        await version.create(published, { transaction });
        await current.update({ latestVersion: next }, { transaction });
        return { ...published, publishedAt: published.publishedAt.toISOString() };
      });
    },
    async createRun(record) { await run.create(record); },
    async createRetryRun(record, sourceRunId, initialNodes) {
      const approval = sequelize.models.WorkflowApproval;
      const nodeRun = sequelize.models.WorkflowNodeRun;
      return sequelize.transaction(async transaction => {
        await run.create(record, { transaction });
        const copied = structuredClone(initialNodes);
        const rows = await approval.findAll({ where: { runId: sourceRunId, status: 'APPROVED',
          nodeId: Object.keys(initialNodes) }, transaction });
        for (const row of rows) {
          const newId = randomUUID();
          await approval.create({ ...row.toJSON(), approvalId: newId, runId: record.runId,
            requestId: null }, { transaction });
          if (copied[row.nodeId]?.outputs?.approvalId === row.approvalId) {
            copied[row.nodeId].outputs.approvalId = newId;
          }
        }
        for (const [nodeId, state] of Object.entries(copied)) {
          await checkpoint.create({ runId: record.runId, nodeId, state }, { transaction });
          await nodeRun.create({ runId: record.runId, nodeId, status: 'COMPLETED', code: null }, { transaction });
        }
        return copied;
      });
    },
    async updateRun(id, patch) { await run.update(patch, { where: { runId: id } }); },
    async getRun(id) { const record = await run.findByPk(id); return record?.toJSON() ?? null; },
    async listRuns(tenantId = 'local') {
      const rows = await run.findAll({ where: { tenantId }, attributes: ['runId', 'workflowVersionId', 'status', 'createdAt'],
        order: [['createdAt', 'DESC']], limit: 50 });
      return rows.map(row => row.toJSON());
    },
    async saveCheckpoint(runId, nodeId, state) { await checkpoint.upsert({ runId, nodeId, state }); },
    async listCheckpoints(runId) {
      const rows = await checkpoint.findAll({ where: { runId } });
      return Object.fromEntries(rows.map(row => [row.nodeId, row.state]));
    },
    async claimRecovery(id) {
      const [count] = await run.update({ status: 'RECOVERING', recoveryNonce: randomUUID() }, {
        where: { runId: id, status: { [Op.in]: ['RUNNING', 'RECOVERING'] } },
      });
      return count === 1;
    },
  };
}
