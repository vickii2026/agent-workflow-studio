import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { createConnection, createStore } from '../apps/server/src/mysql-store.mjs';

const enabled = process.env.DB_INTEGRATION === '1';
test('Nest API serves persisted versions and executes a read-only demo', { skip: !enabled }, async () => {
  const port = 45000 + Math.floor(Math.random() * 1000);
  const workflowId = `api-test-${Date.now()}`;
  const mcpId = `mcp-test-${Date.now()}`;
  const tokens = { viewer: 'v'.repeat(32), operator: 'o'.repeat(32), admin: 'a'.repeat(32) };
  const server = spawn(process.execPath, ['--import', 'tsx', 'apps/server/src/main.ts'], {
    cwd: new URL('..', import.meta.url), env: { ...process.env, PORT: String(port),
      STUDIO_SESSION_SECRET: 's'.repeat(48), STUDIO_VIEWER_TOKEN: tokens.viewer,
      STUDIO_OPERATOR_TOKEN: tokens.operator, STUDIO_ADMIN_TOKEN: tokens.admin }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let startupError = '';
  server.stderr.on('data', chunk => { startupError = (startupError + String(chunk)).slice(0, 4000); });
  const base = `http://127.0.0.1:${port}/api`;
  const headers = role => ({ 'content-type': 'application/json', authorization: `Bearer ${tokens[role]}` });
  try {
    let healthy = false;
    for (let attempt = 0; attempt < 60; attempt++) {
      if (server.exitCode !== null) break;
      try { healthy = (await fetch(`${base}/health`)).ok; } catch { /* booting */ }
      if (healthy) break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.equal(healthy, true, `Nest API did not start: ${startupError}`);
    assert.equal((await fetch(`${base}/workflows/versions`)).status, 401);
    assert.equal((await fetch(`${base}/workflows/versions`, { headers: headers('viewer') })).status, 200);
    const login = await fetch(`${base}/session`, { method: 'POST', headers: {
      'content-type': 'application/json', origin: 'http://127.0.0.1:4345',
    }, body: JSON.stringify({ token: tokens.viewer }) });
    assert.equal(login.status, 201);
    const cookie = login.headers.get('set-cookie').split(';')[0];
    assert.equal((await (await fetch(`${base}/session`, { headers: { cookie } })).json()).role, 'viewer');
    assert.equal((await fetch(`${base}/session/logout`, { method: 'POST', headers: {
      cookie, origin: 'http://evil.invalid', 'content-type': 'application/json',
    }, body: '{}' })).status, 403);
    const workflow = { id: workflowId, inputSchema: { type: 'object' }, outputSchema: { type: 'object' },
      nodes: [{ id: 'start', type: 'start' }, { id: 'a', type: 'transform' },
        { id: 'b', type: 'transform' }, { id: 'c', type: 'transform' }, { id: 'end', type: 'end' }],
      edges: [{ from: 'start', to: 'a' }, { from: 'a', to: 'b' }, { from: 'b', to: 'c' }, { from: 'c', to: 'end' }] };
    const invalid = { ...workflow, edges: [{ from: 'missing', to: 'a' }] };
    const rejected = await fetch(`${base}/workflows/validate`, { method: 'POST',
      headers: headers('admin'), body: JSON.stringify({ workflow: invalid }) });
    assert.equal(rejected.status, 422);
    assert.deepEqual(await rejected.json(), { code: 'EDGE_ENDPOINT_NOT_FOUND', location: { edgeIndex: 0 } });
    assert.equal((await fetch(`${base}/workflows/publish`, { method: 'POST', headers: headers('operator'),
      body: JSON.stringify({ workflow }) })).status, 403);
    const publish = await fetch(`${base}/workflows/publish`, { method: 'POST', headers: headers('admin'), body: JSON.stringify({ workflow }) });
    assert.equal(publish.status, 201);
    const { workflowVersionId } = await publish.json();
    const version = await (await fetch(`${base}/workflows/versions/${encodeURIComponent(workflowVersionId)}`,
      { headers: headers('viewer') })).json();
    assert.equal(version.workflow.nodes.length, 5);
    assert.equal((await fetch(`${base}/runs`, { method: 'POST', headers: headers('viewer'),
      body: JSON.stringify({ workflowVersionId, inputs: {} }) })).status, 403);
    const start = await fetch(`${base}/runs`, { method: 'POST', headers: headers('operator'),
      body: JSON.stringify({ workflowVersionId, inputs: {} }) });
    assert.equal(start.status, 201);
    const { runId } = await start.json();
    let run;
    for (let attempt = 0; attempt < 30; attempt++) {
      run = await (await fetch(`${base}/runs/${runId}`, { headers: headers('viewer') })).json();
      if (run.status !== 'RUNNING') break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(run.status, 'COMPLETED');
    const mcpWorkflow = { id: mcpId, inputSchema: { type: 'object' }, outputSchema: { type: 'object' },
      nodes: [{ id: 'start', type: 'start' }, { id: 'lookup', type: 'mcp',
        config: { tool: 'demo-lab.lookup@1', arguments: { value: 'http' } } }, { id: 'end', type: 'end' }],
      edges: [{ from: 'start', to: 'lookup' }, { from: 'lookup', to: 'end' }] };
    const mcpPublish = await fetch(`${base}/workflows/publish`, { method: 'POST', headers: headers('admin'),
      body: JSON.stringify({ workflow: mcpWorkflow }) });
    assert.equal(mcpPublish.status, 201);
    const mcpVersionId = (await mcpPublish.json()).workflowVersionId;
    const mcpStart = await fetch(`${base}/runs`, { method: 'POST', headers: headers('operator'),
      body: JSON.stringify({ workflowVersionId: mcpVersionId, inputs: {} }) });
    assert.equal(mcpStart.status, 201);
    const mcpRunId = (await mcpStart.json()).runId;
    let mcpRun;
    for (let attempt = 0; attempt < 60; attempt++) {
      mcpRun = await (await fetch(`${base}/runs/${mcpRunId}`, { headers: headers('viewer') })).json();
      if (mcpRun.status !== 'RUNNING') break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(mcpRun.status, 'COMPLETED');
    assert.equal(mcpRun.result.nodes.lookup.outputs.result.value, 'fixture:http');
    const connection = createConnection(process.env);
    const store = createStore(connection);
    const checkpoints = await store.listCheckpoints(runId);
    assert.equal(checkpoints.start.status, 'COMPLETED');
    assert.equal(checkpoints.end.status, 'COMPLETED');
    const stranded = randomUUID();
    await store.createRun({ runId: stranded, workflowVersionId, status: 'RUNNING', inputs: {}, result: null });
    await store.saveCheckpoint(stranded, 'start', checkpoints.start);
    await store.saveCheckpoint(stranded, 'a', checkpoints.a);
    assert.equal((await (await fetch(`${base}/runs/${stranded}`, { headers: headers('viewer') })).json()).status, 'INTERRUPTED');
    const resumed = await fetch(`${base}/runs/${stranded}/resume`, { method: 'POST', headers: headers('operator'), body: '{}' });
    assert.equal(resumed.status, 201);
    let recovered;
    for (let attempt = 0; attempt < 30; attempt++) {
      recovered = await (await fetch(`${base}/runs/${stranded}`, { headers: headers('viewer') })).json();
      if (recovered.status !== 'RUNNING') break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    await connection.close();
    assert.equal(recovered.status, 'COMPLETED');
  } finally {
    server.kill('SIGTERM');
    const connection = createConnection(process.env);
    createStore(connection);
    const records = await connection.models.WorkflowRun.findAll({ where: {
      workflowVersionId: [`${workflowId}:v1`, `${mcpId}:v1`],
    }, attributes: ['runId'] });
    await connection.models.WorkflowCheckpoint.destroy({ where: { runId: records.map(item => item.runId) } });
    await connection.models.WorkflowRun.destroy({ where: { workflowVersionId: [`${workflowId}:v1`, `${mcpId}:v1`] } });
    await connection.models.WorkflowVersion.destroy({ where: { workflowId: [workflowId, mcpId] } });
    await connection.models.WorkflowHead.destroy({ where: { workflowId: [workflowId, mcpId] } });
    await connection.close();
  }
});
