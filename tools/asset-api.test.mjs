import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createConnection, createStore, initializeSchema } from '../apps/server/src/mysql-store.mjs';

test('asset HTTP API authorizes list, preview and download without exposing stored bytes in JSON',
  { skip: process.env.DB_INTEGRATION !== '1' }, async () => {
    const db = createConnection(process.env);
    const runId = randomUUID();
    const port = 47000 + Math.floor(Math.random() * 1000);
    const token = 'v'.repeat(32);
    let server;
    try {
      await initializeSchema(db);
      const bytes = Buffer.from('89504e470d0a1a0a0000000049454e44ae426082', 'hex');
      const store = createStore(db);
      const asset = await store.saveAsset({ runId, nodeId: 'render', workflowVersionId: 'creative-image-demo:v1',
        kind: 'image', title: 'Test image', mimeType: 'image/png', body: bytes, metadata: { source: 'test' } });
      server = spawn(process.execPath, ['--import', 'tsx', 'apps/server/src/main.ts'], {
        cwd: new URL('..', import.meta.url), env: { ...process.env, PORT: String(port),
          STUDIO_SESSION_SECRET: 's'.repeat(48), STUDIO_VIEWER_TOKEN: token,
          STUDIO_OPERATOR_TOKEN: 'o'.repeat(32), STUDIO_ADMIN_TOKEN: 'a'.repeat(32) },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const base = `http://127.0.0.1:${port}/api`;
      let ready = false;
      for (let i = 0; i < 60; i++) {
        try { ready = (await fetch(`${base}/health`)).ok; } catch { /* booting */ }
        if (ready) break;
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      assert.equal(ready, true);
      assert.equal((await fetch(`${base}/assets`)).status, 401);
      const headers = { Authorization: `Bearer ${token}` };
      const list = await fetch(`${base}/assets?kind=image`, { headers });
      assert.equal(list.status, 200);
      const listed = await list.json();
      assert.ok(listed.assets.some(item => item.assetId === asset.assetId && !Object.hasOwn(item, 'body')));
      const content = await fetch(`${base}/assets/${asset.assetId}/content`, { headers });
      assert.equal(content.status, 200);
      assert.equal(content.headers.get('content-type'), 'image/png');
      assert.equal(content.headers.get('x-content-type-options'), 'nosniff');
      assert.deepEqual(Buffer.from(await content.arrayBuffer()), bytes);
      const download = await fetch(`${base}/assets/${asset.assetId}/content?download=1`, { headers });
      assert.match(download.headers.get('content-disposition') ?? '', /attachment/);
      assert.equal((await fetch(`${base}/assets/not-found/content`, { headers })).status, 404);
    } finally {
      server?.kill('SIGTERM');
      await db.models.GeneratedAsset?.destroy({ where: { runId } });
      await db.close();
    }
  });
