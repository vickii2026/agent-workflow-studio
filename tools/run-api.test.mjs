import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createConnection, createStore } from '../apps/server/src/mysql-store.mjs';

test('HTTP approval enforces role and reviewer, survives polling and records events',
  { skip: process.env.DB_INTEGRATION !== '1' }, async () => {
    const port = 46000 + Math.floor(Math.random() * 1000);
    const workflowId = `approval-api-${randomUUID().slice(0, 8)}`;
    const tokens = { viewer: 'v'.repeat(32), operator: 'o'.repeat(32), admin: 'a'.repeat(32) };
    const server = spawn(process.execPath, ['--import', 'tsx', 'apps/server/src/main.ts'], {
      cwd: new URL('..', import.meta.url), env: { ...process.env, PORT: String(port),
        STUDIO_SESSION_SECRET: 's'.repeat(48), STUDIO_VIEWER_TOKEN: tokens.viewer,
        STUDIO_OPERATOR_TOKEN: tokens.operator, STUDIO_ADMIN_TOKEN: tokens.admin }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    const base = `http://127.0.0.1:${port}/api`;
    const headers = role => ({ 'content-type': 'application/json', authorization: `Bearer ${tokens[role]}` });
    const post = (path, role, body) => fetch(`${base}/${path}`, { method: 'POST', headers: headers(role), body: JSON.stringify(body) });
    try {
      let ready = false;
      for (let i = 0; i < 60; i++) {
        try { ready = (await fetch(`${base}/health`)).ok; } catch { /* booting */ }
        if (ready) break;
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      assert.equal(ready, true);
      const workflow = { id: workflowId, inputSchema: { type: 'object' }, outputSchema: { type: 'object' },
        nodes: [{ id: 'start', type: 'start' }, { id: 'review', type: 'approval', config: {
          reviewerId: 'operator', target: `target-${workflowId}`, candidate: { value: 'demo' },
          baselineVersion: 0, ttlMs: 60_000,
        } }, { id: 'end', type: 'end' }],
        edges: [{ from: 'start', to: 'review' }, { from: 'review', to: 'end' }] };
      const published = await post('workflows/publish', 'admin', { workflow });
      assert.equal(published.status, 201);
      const { workflowVersionId } = await published.json();
      const started = await post('runs', 'operator', { workflowVersionId, inputs: {} });
      assert.equal(started.status, 201);
      const { runId } = await started.json();
      let waiting;
      for (let i = 0; i < 100; i++) {
        waiting = await (await fetch(`${base}/runs/${runId}`, { headers: headers('viewer') })).json();
        if (waiting.status === 'WAITING_APPROVAL') break;
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      assert.equal(waiting.status, 'WAITING_APPROVAL');
      assert.deepEqual(waiting.approval.candidate, { value: 'demo' });
      const body = { approvalId: waiting.approval.approvalId, requestId: randomUUID(), decision: 'approve',
        candidateHash: waiting.approval.candidateHash, baselineVersion: 0 };
      assert.equal((await post(`runs/${runId}/decision`, 'viewer', body)).status, 403);
      assert.equal((await post(`runs/${runId}/decision`, 'admin', body)).status, 422);
      assert.equal((await post(`runs/${runId}/decision`, 'operator', body)).status, 201);
      let completed;
      for (let i = 0; i < 100; i++) {
        completed = await (await fetch(`${base}/runs/${runId}`, { headers: headers('viewer') })).json();
        if (completed.status === 'COMPLETED') break;
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      assert.equal(completed.status, 'COMPLETED');
      assert.equal((await post(`runs/${runId}/decision`, 'operator', body)).status, 201);
      const events = await (await fetch(`${base}/runs/${runId}/events`, { headers: headers('viewer') })).json();
      assert.ok(events.events.some(event => event.status === 'WAITING_APPROVAL'));
      const nodes = await (await fetch(`${base}/runs/${runId}/nodes`, { headers: headers('viewer') })).json();
      assert.ok(nodes.nodes.some(node => node.nodeId === 'review' && node.status === 'COMPLETED'));
    } finally {
      server.kill('SIGTERM');
      const db = createConnection(process.env); createStore(db);
      const runs = await db.models.WorkflowRun.findAll({ where: { workflowVersionId: `${workflowId}:v1` }, attributes: ['runId'] });
      const ids = runs.map(row => row.runId);
      await db.models.WorkflowCheckpoint.destroy({ where: { runId: ids } });
      await db.models.WorkflowNodeRun.destroy({ where: { runId: ids } });
      await db.models.WorkflowEvent.destroy({ where: { runId: ids } });
      await db.models.WorkflowApproval.destroy({ where: { runId: ids } });
      await db.models.WorkflowRun.destroy({ where: { runId: ids } });
      await db.models.WorkflowVersion.destroy({ where: { workflowId } });
      await db.models.WorkflowHead.destroy({ where: { workflowId } });
      await db.close();
    }
  });
