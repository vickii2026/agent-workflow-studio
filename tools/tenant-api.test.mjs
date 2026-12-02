import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createConnection, createStore, initializeSchema } from '../apps/server/src/mysql-store.mjs';

test('two tenants run shared flow concurrently without reading each other runs or assets',
  { skip: process.env.DB_INTEGRATION !== '1' }, async () => {
    const port = 49000 + Math.floor(Math.random() * 1000);
    const flowId = `tenant-demo-${Date.now()}`;
    const tokenA = 'o'.repeat(32); const tokenB = 'b'.repeat(32);
    const db = createConnection(process.env);
    let server; const ids = [];
    try {
      await initializeSchema(db);
      server = spawn(process.execPath, ['--import', 'tsx', 'apps/server/src/main.ts'], {
        cwd: new URL('..', import.meta.url), env: { ...process.env, PORT: String(port),
          STUDIO_SESSION_SECRET: 's'.repeat(48), STUDIO_VIEWER_TOKEN: 'v'.repeat(32),
          STUDIO_OPERATOR_TOKEN: tokenA, STUDIO_ADMIN_TOKEN: 'a'.repeat(32),
          STUDIO_TENANT_TOKENS_JSON: JSON.stringify({ 'tenant-b': { operator: tokenB } }) },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const base = `http://127.0.0.1:${port}/api`;
      let healthy = false;
      for (let i = 0; i < 60; i++) {
        try { healthy = (await fetch(`${base}/health`)).ok; } catch { /* starting */ }
        if (healthy) break;
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      assert.equal(healthy, true);
      const headers = token => ({ authorization: `Bearer ${token}`, 'content-type': 'application/json' });
      const workflow = { id: flowId, inputSchema: { type: 'object' }, outputSchema: { type: 'object' },
        nodes: [{ id: 'start', type: 'start' }, { id: 'work', type: 'transform', config: { value: 'done' } },
          { id: 'end', type: 'end' }],
        edges: [{ from: 'start', to: 'work' }, { from: 'work', to: 'end' }] };
      const published = await fetch(`${base}/workflows/publish`, { method: 'POST', headers: headers('a'.repeat(32)),
        body: JSON.stringify({ workflow }) });
      assert.equal(published.status, 201);
      const { workflowVersionId } = await published.json();
      const [a, b] = await Promise.all([tokenA, tokenB].map(async token => {
        const response = await fetch(`${base}/runs`, { method: 'POST', headers: headers(token),
          body: JSON.stringify({ workflowVersionId, inputs: {} }) });
        assert.equal(response.status, 201);
        return response.json();
      }));
      ids.push(a.runId, b.runId);
      for (let i = 0; i < 40; i++) {
        const states = await Promise.all([[a.runId, tokenA], [b.runId, tokenB]].map(async ([id, token]) =>
          (await (await fetch(`${base}/runs/${id}`, { headers: headers(token) })).json()).status));
        if (states.every(status => status === 'COMPLETED')) break;
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      assert.equal((await fetch(`${base}/runs/${a.runId}`, { headers: headers(tokenB) })).status, 404);
      assert.equal((await fetch(`${base}/runs/${b.runId}/events`, { headers: headers(tokenA) })).status, 404);
      assert.equal((await fetch(`${base}/runs/${b.runId}/trace`, { headers: headers(tokenA) })).status, 404);
      const trace = await fetch(`${base}/runs/${b.runId}/trace`, { headers: headers(tokenB) });
      assert.equal(trace.status, 200);
      assert.ok((await trace.json()).spans.some(item => item.kind === 'run' && item.phase === 'end'));
      for (const action of ['cancel', 'resume', 'retry', 'decision']) {
        assert.equal((await fetch(`${base}/runs/${a.runId}/${action}`, { method: 'POST',
          headers: headers(tokenB), body: '{}' })).status, 404);
      }
      const listA = await (await fetch(`${base}/runs`, { headers: headers(tokenA) })).json();
      const listB = await (await fetch(`${base}/runs`, { headers: headers(tokenB) })).json();
      assert.equal(listA.runs.some(item => item.runId === b.runId), false);
      assert.equal(listB.runs.some(item => item.runId === a.runId), false);
      const asset = await createStore(db).saveAsset({ tenantId: 'tenant-b', runId: b.runId, nodeId: 'render',
        workflowVersionId, kind: 'image', title: 'test', mimeType: 'image/png',
        body: Buffer.from('89504e470d0a1a0a', 'hex') });
      assert.equal((await fetch(`${base}/assets/${asset.assetId}/content`, { headers: headers(tokenA) })).status, 404);
      assert.equal((await fetch(`${base}/assets/${asset.assetId}/content`, { headers: headers(tokenB) })).status, 200);
      assert.equal((await (await fetch(`${base}/assets`, { headers: headers(tokenA) })).json()).assets
        .some(item => item.assetId === asset.assetId), false);
    } finally {
      server?.kill('SIGTERM');
      const models = createStore(db); void models;
      await db.models.GeneratedAsset?.destroy({ where: { runId: ids } });
      await db.models.WorkflowEvent?.destroy({ where: { runId: ids } });
      await db.models.WorkflowNodeRun?.destroy({ where: { runId: ids } });
      await db.models.WorkflowCheckpoint?.destroy({ where: { runId: ids } });
      await db.models.WorkflowRun?.destroy({ where: { runId: ids } });
      await db.models.WorkflowVersion?.destroy({ where: { workflowId: flowId } });
      await db.models.WorkflowHead?.destroy({ where: { workflowId: flowId } });
      await db.close();
    }
  });
