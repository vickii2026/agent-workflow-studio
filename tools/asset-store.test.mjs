import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createConnection, createStore, initializeSchema } from '../apps/server/src/mysql-store.mjs';

const png = Buffer.from('89504e470d0a1a0a0000000049454e44ae426082', 'hex');

test('asset store persists bounded images and JSON, lists metadata and deduplicates a node',
  { skip: process.env.DB_INTEGRATION !== '1' }, async () => {
    const db = createConnection(process.env);
    const runId = randomUUID();
    try {
      await initializeSchema(db);
      const store = createStore(db);
      const first = await store.saveAsset({ runId, nodeId: 'render', workflowVersionId: 'creative-image-demo:v1',
        kind: 'image', title: 'Night sky', mimeType: 'image/png', body: png,
        metadata: { theme: 'Night sky', source: 'model' } });
      assert.match(first.assetId, /^[0-9a-f-]{36}$/);
      assert.equal(first.byteLength, png.length);
      assert.equal(first.body, undefined);
      assert.equal((await store.findAssetForNode(runId, 'render')).assetId, first.assetId);
      assert.deepEqual((await store.getAsset(first.assetId)).body, png);
      assert.equal((await store.listAssets({ kind: 'image' })).some(item => item.assetId === first.assetId), true);
      assert.equal((await store.saveAsset({ runId, nodeId: 'render', workflowVersionId: 'creative-image-demo:v1',
        kind: 'image', title: 'Night sky', mimeType: 'image/png', body: png,
        metadata: { theme: 'Night sky', source: 'model' } })).assetId, first.assetId);
      await assert.rejects(store.saveAsset({ runId, nodeId: 'render', workflowVersionId: 'creative-image-demo:v1',
        kind: 'image', title: 'Night sky', mimeType: 'image/png', body: Buffer.concat([png, Buffer.from('different')]),
        metadata: {} }), { code: 'ASSET_CONFLICT' });
      const quiz = { title: 'A test', questions: [] };
      const second = await store.saveAsset({ runId, nodeId: 'save', workflowVersionId: 'quiz-creation-demo:v1',
        kind: 'quiz', title: 'A test', mimeType: 'application/json', body: Buffer.from(JSON.stringify(quiz)), metadata: {} });
      assert.deepEqual(JSON.parse((await store.getAsset(second.assetId)).body.toString()), quiz);
      await assert.rejects(store.saveAsset({ runId, nodeId: 'bad', workflowVersionId: 'x:v1',
        kind: 'image', title: 'Bad', mimeType: 'image/png', body: Buffer.from('bad'), metadata: {} }),
      { code: 'ASSET_INVALID' });
    } finally {
      await db.models.GeneratedAsset?.destroy({ where: { runId } });
      await db.close();
    }
  });
