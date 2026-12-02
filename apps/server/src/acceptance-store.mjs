import { DataTypes } from 'sequelize';

export function defineAcceptance(db) {
  return db.models.WorkflowAcceptance ?? db.define('WorkflowAcceptance', {
    workflowId: { type: DataTypes.STRING(64), primaryKey: true },
    workflowVersionId: { type: DataTypes.STRING(80), allowNull: false },
    versionNumber: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
    evidenceRunId: { type: DataTypes.STRING(36), allowNull: false },
  }, { tableName: 'workflow_acceptances', timestamps: false });
}

export function acceptanceStore(db, { head, version, run }) {
  const accepted = defineAcceptance(db);
  return {
    async getAcceptedVersion(id) {
      const pointer = await accepted.findByPk(id);
      return pointer ? (await version.findByPk(pointer.workflowVersionId))?.toJSON() : null;
    },
    async listAcceptedVersions() {
      const pointers = await accepted.findAll({ attributes: ['workflowVersionId'] });
      return (await version.findAll({ where: { workflowVersionId: pointers.map(p => p.workflowVersionId) },
        attributes: ['workflowVersionId', 'workflowId', 'contentHash', 'publishedAt', 'workflow'],
        order: [['publishedAt', 'DESC'], ['workflowId', 'ASC']] })).map(row => row.toJSON());
    },
    async acceptRun(id) {
      return db.transaction(async transaction => {
        const evidence = await run.findByPk(id, { transaction });
        if (evidence?.tenantId !== 'local' || evidence.status !== 'COMPLETED'
          || evidence.result?.status !== 'COMPLETED') throw Error('ACCEPTANCE_REQUIRES_COMPLETED_RUN');
        const v = await version.findByPk(evidence.workflowVersionId, { transaction });
        if (!v || evidence.result.workflowVersionId !== v.workflowVersionId) throw Error('ACCEPTANCE_VERSION_MISMATCH');
        await head.findByPk(v.workflowId, { transaction, lock: transaction.LOCK.UPDATE });
        const current = await accepted.findByPk(v.workflowId, { transaction, lock: transaction.LOCK.UPDATE });
        if (current && current.versionNumber > v.versionNumber) throw Error('NEWER_VERSION_ALREADY_ACCEPTED');
        await accepted.upsert({ workflowId: v.workflowId, workflowVersionId: v.workflowVersionId,
          versionNumber: v.versionNumber, evidenceRunId: id }, { transaction });
        return v.workflowVersionId;
      });
    },
  };
}
