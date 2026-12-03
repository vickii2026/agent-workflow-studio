import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));

test('offline demo compiles both registrations and pins a published version without execution', () => {
  const output = execFileSync(process.execPath, ['demos/preview.mjs'], {
    cwd: root,
    encoding: 'utf8',
    env: { PATH: process.env.PATH },
  });
  const result = JSON.parse(output);
  assert.deepEqual(result.appIds, ['config-review-demo', 'incident-analysis-demo']);
  assert.equal(result.workflowVersionId, 'config-review-flow:v1');
  assert.match(result.runId, /^[0-9a-f-]{36}$/);
  assert.match(result.contentHash, /^[a-f0-9]{64}$/);
  assert.equal(result.runBoundToVersion, true);
  assert.equal(result.executionStatus, 'not_started');
});
