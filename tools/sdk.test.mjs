import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorkflowClient } from '../packages/workflow-sdk/src/client.ts';

test('SDK resolves only catalog-bound workflows and opens both synthetic applications', async () => {
  const calls = [];
  const catalog = [{ appId: 'config-review-demo', workflowId: 'config-review-flow' },
    { appId: 'incident-analysis-demo', workflowId: 'incident-analysis-flow' }];
  const versions = catalog.map(item => ({ workflowId: item.workflowId,
    workflowVersionId: `${item.workflowId}:v1`, executionAvailable: true }));
  const fetchImpl = async (url, options = {}) => {
    const path = new URL(url, 'http://localhost').pathname;
    calls.push({ path, body: options.body && JSON.parse(options.body) });
    const value = path.endsWith('/catalog') ? { applications: catalog }
      : path.endsWith('/workflows/accepted') ? { versions }
        : path.includes('/workflows/versions/') ? { ...versions.find(item => decodeURIComponent(path).endsWith(item.workflowVersionId)),
          workflow: { inputSchema: { type: 'object' } } }
          : path.endsWith('/runs') ? { runId: `run-${calls.length}`, status: 'RUNNING' }
            : { runId: path.split('/').at(-1), status: 'COMPLETED' };
    return new Response(JSON.stringify(value), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const client = createWorkflowClient({ fetchImpl });
  for (const item of catalog) {
    const handle = await client.openWorkflow({ appId: item.appId, workflowKey: item.workflowId,
      version: 'v1', inputs: { request: 'sample' } });
    assert.equal(handle.version.workflowVersionId, `${item.workflowId}:v1`);
    assert.equal((await handle.getRun()).status, 'COMPLETED');
  }
  assert.equal(calls.filter(call => call.path.endsWith('/runs')).length, 2);
  await assert.rejects(client.resolveVersion({ appId: 'config-review-demo', workflowKey: 'incident-analysis-flow' }),
    /WORKFLOW_NOT_IN_APPLICATION/);
});

test('SDK watch reports terminal once and stops on approval suspension', async () => {
  let reads = 0; const updates = []; const terminals = [];
  const client = createWorkflowClient({ fetchImpl: async () => new Response(JSON.stringify({
    runId: 'run-1', status: ++reads === 1 ? 'RUNNING' : 'COMPLETED',
  }), { headers: { 'content-type': 'application/json' } }) });
  assert.equal((await client.watchRun('run-1', { intervalMs: 100,
    onUpdate: run => updates.push(run.status), onTerminal: run => terminals.push(run.status) })).status, 'COMPLETED');
  assert.deepEqual(updates, ['RUNNING', 'COMPLETED']);
  assert.deepEqual(terminals, ['COMPLETED']);
  const paused = createWorkflowClient({ fetchImpl: async () => new Response(JSON.stringify({
    runId: 'run-2', status: 'WAITING_APPROVAL',
  }), { headers: { 'content-type': 'application/json' } }) });
  assert.equal((await paused.watchRun('run-2', { onTerminal: run => terminals.push(run.status) })).status, 'WAITING_APPROVAL');
  assert.deepEqual(terminals, ['COMPLETED']);
});

test('SDK watch aborts an in-flight request without delivering stale callbacks', async () => {
  const controller = new AbortController(); let called = false;
  const client = createWorkflowClient({ fetchImpl: async (_url, options) => new Promise((_resolve, reject) => {
    options.signal.addEventListener('abort', () => reject(Error('aborted')), { once: true });
  }) });
  const watching = client.watchRun('run-3', { signal: controller.signal, onUpdate: () => { called = true; } });
  controller.abort();
  await assert.rejects(watching, /WATCH_ABORTED/);
  assert.equal(called, false);
});

test('aborting in onUpdate does not deliver a terminal notification', async () => {
  const controller = new AbortController();
  const client = createWorkflowClient({ fetchImpl: async () => Response.json({ status: 'COMPLETED' }) });
  let terminals = 0;
  await assert.rejects(client.watchRun('closed-view', { signal: controller.signal,
    onUpdate: () => controller.abort(), onTerminal: () => terminals++ }), /WATCH_ABORTED/);
  assert.equal(terminals, 0);
});
