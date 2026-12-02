import { createHash, randomUUID } from 'node:crypto';
import { DataTypes } from 'sequelize';
import { isJsonValue } from '@agent-workflow-studio/workflow-core';
import { RuntimeError } from '@agent-workflow-studio/node-runtime';

const fail = code => { throw new RuntimeError(code); };
const pngSignature = Buffer.from('89504e470d0a1a0a', 'hex');

export function defineAssetModel(sequelize) {
  return sequelize.models.GeneratedAsset ?? sequelize.define('GeneratedAsset', {
    assetId: { type: DataTypes.STRING(36), primaryKey: true },
    tenantId: { type: DataTypes.STRING(64), allowNull: false, defaultValue: 'local' },
    runId: { type: DataTypes.STRING(36), allowNull: false },
    nodeId: { type: DataTypes.STRING(64), allowNull: false },
    workflowVersionId: { type: DataTypes.STRING(80), allowNull: false },
    kind: { type: DataTypes.STRING(16), allowNull: false },
    title: { type: DataTypes.STRING(160), allowNull: false },
    mimeType: { type: DataTypes.STRING(40), allowNull: false },
    byteLength: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
    sha256: { type: DataTypes.STRING(64), allowNull: false },
    metadata: { type: DataTypes.JSON, allowNull: false },
    body: { type: DataTypes.BLOB('medium'), allowNull: false },
  }, { tableName: 'generated_assets', timestamps: true,
    indexes: [{ unique: true, fields: ['runId', 'nodeId'] }, { fields: ['kind', 'createdAt'] }] });
}

function validBody(kind, mimeType, body) {
  if (!Buffer.isBuffer(body) || !body.length || body.length > 8_000_000) return false;
  if (kind === 'quiz') {
    if (mimeType !== 'application/json') return false;
    try { return isJsonValue(JSON.parse(body.toString('utf8'))); } catch { return false; }
  }
  if (kind !== 'image') return false;
  if (mimeType === 'image/png') return body.subarray(0, 8).equals(pngSignature);
  if (mimeType === 'image/jpeg') return body.length > 3 && body[0] === 0xff && body[1] === 0xd8 && body[2] === 0xff;
  if (mimeType === 'image/webp') return body.toString('ascii', 0, 4) === 'RIFF'
    && body.toString('ascii', 8, 12) === 'WEBP';
  return false;
}

const publicAsset = row => {
  if (!row) return null;
  const { body, ...meta } = row.toJSON();
  return meta;
};

export function createAssetStore(sequelize) {
  const model = defineAssetModel(sequelize);
  return {
    async saveAsset({ tenantId = 'local', runId, nodeId, workflowVersionId, kind, title, mimeType, body, metadata = {} }) {
      if (typeof tenantId !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(tenantId)) fail('ASSET_INVALID');
      if (typeof runId !== 'string' || runId.length > 36 || !runId
        || typeof nodeId !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(nodeId)
        || typeof workflowVersionId !== 'string' || !workflowVersionId || workflowVersionId.length > 80
        || typeof title !== 'string' || !title.trim() || title.length > 160
        || !isJsonValue(metadata) || Array.isArray(metadata) || metadata === null
        || JSON.stringify(metadata).length > 32_000 || !validBody(kind, mimeType, body)) fail('ASSET_INVALID');
      const sha256 = createHash('sha256').update(body).digest('hex');
      const [row] = await model.findOrCreate({ where: { runId, nodeId }, defaults: {
        assetId: randomUUID(), tenantId, runId, nodeId, workflowVersionId, kind, title, mimeType,
        byteLength: body.length, sha256, metadata, body,
      } });
      if (row.tenantId !== tenantId || row.workflowVersionId !== workflowVersionId || row.kind !== kind
        || row.mimeType !== mimeType || row.sha256 !== sha256) fail('ASSET_CONFLICT');
      return publicAsset(row);
    },
    async findAssetForNode(runId, nodeId, tenantId = 'local') {
      return publicAsset(await model.findOne({ where: { runId, nodeId, tenantId } }));
    },
    async listAssets({ kind, tenantId = 'local' } = {}) {
      if (kind !== undefined && !['image', 'quiz'].includes(kind)) fail('ASSET_INVALID_FILTER');
      const rows = await model.findAll({ where: kind ? { kind, tenantId } : { tenantId },
        attributes: { exclude: ['body'] }, order: [['createdAt', 'DESC']], limit: 100 });
      return rows.map(publicAsset);
    },
    async getAsset(assetId, tenantId = 'local') {
      if (typeof assetId !== 'string' || !/^[0-9a-f-]{36}$/.test(assetId)) return null;
      const row = await model.findOne({ where: { assetId, tenantId } });
      return row ? { ...publicAsset(row), body: row.getDataValue('body') } : null;
    },
  };
}
