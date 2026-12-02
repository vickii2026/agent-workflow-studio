import assert from 'node:assert/strict';
import test from 'node:test';
import { nodeStatus, readRunSnapshot } from '../apps/workbench/src/run-snapshot.ts';

const version = { workflowVersionId: 'image:v1' };
const running = { ...version, runId: 'demo', status: 'RUNNING', result: null };
test('current run reads the persisted node projection before there is a final result', async () => {
  const paths = [];
  const run = await readRunSnapshot('demo', undefined, async path => {
    paths.push(path); return path.endsWith('/nodes') ? { nodes: [{ nodeId: 'copy', status: 'COMPLETED' },
      { nodeId: 'render', status: 'RUNNING' }] } : running;
  });
  assert.deepEqual(paths, ['runs/demo', 'runs/demo/nodes']);
  assert.equal(nodeStatus(version, run, 'render'), 'RUNNING');
  assert.equal(nodeStatus(version, run, 'copy'), 'COMPLETED');
  assert.equal(nodeStatus(version, run, 'end'), 'PENDING');
  assert.equal(nodeStatus({ workflowVersionId: 'image:v2' }, run, 'render'), 'IDLE');
});
test('a finished node uses its final result, not an obsolete live status or a failed inner call', async () => {
  const snapshot = { ...running, status: 'COMPLETED', liveNodes: { render: 'FAILED' },
    result: { nodes: { render: { status: 'COMPLETED' }, branch: { status: 'SKIPPED' } } } };
  const run = await readRunSnapshot('demo', undefined, async path => { assert.equal(path, 'runs/demo'); return snapshot; });
  assert.equal(nodeStatus(version, run, 'render'), 'COMPLETED');
  assert.equal(nodeStatus(version, run, 'branch'), 'SKIPPED');
  assert.equal(nodeStatus(version, null, 'render'), 'IDLE');
});
test('a resumed run ignores stale paused results; interrupted work is not labelled as executing', () => {
  const run = { ...running, result: { nodes: { review: { status: 'WAITING_APPROVAL' } } }, liveNodes: { review: 'RUNNING' } };
  assert.equal(nodeStatus(version, run, 'review'), 'RUNNING');
  assert.equal(nodeStatus(version, { ...run, status: 'INTERRUPTED' }, 'review'), 'INTERRUPTED');
});
