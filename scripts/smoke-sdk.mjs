import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readdir, readFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';

const sdk = fileURLToPath(new URL('../packages/workflow-sdk/', import.meta.url));
const host = await mkdtemp(join(tmpdir(), 'studio-sdk-host-'));
const installed = join(host, 'node_modules', '@agent-workflow-studio', 'workflow-sdk');
const consume = code => execFileSync(process.execPath, ['--input-type=module', '-e', code], { cwd: host });
try {
  execFileSync('pnpm', ['pack', '--pack-destination', host], { cwd: sdk, stdio: 'pipe' });
  const archive = (await readdir(host)).find(file => file.endsWith('.tgz'));
  assert.ok(archive, 'SDK archive was not produced');
  await mkdir(installed, { recursive: true });
  execFileSync('tar', ['-xzf', join(host, archive), '-C', installed, '--strip-components=1']);
  const manifest = JSON.parse(await readFile(join(installed, 'package.json'), 'utf8'));
  for (const key of ['.', './react']) await readFile(join(installed, manifest.exports[key].types));
  consume(`import assert from 'node:assert/strict';
    import { createWorkflowClient } from '@agent-workflow-studio/workflow-sdk';
    const client = createWorkflowClient({ fetchImpl: async (url, options) => {
      assert.equal(url, '/api/runs/demo'); assert.equal(options.credentials, 'same-origin');
      return Response.json({runId:'demo',status:'COMPLETED'});
    } });
    assert.equal((await client.watchRun('demo')).status, 'COMPLETED');`);
  const browser = {};
  runInNewContext(await readFile(join(installed, manifest.exports['./browser']), 'utf8'), browser);
  assert.equal(typeof browser.WorkflowStudio.openWorkflow, 'function');
  // The React entry is opt-in. Only this consumer gets a host-provided React.
  await symlink(join(sdk, 'node_modules', 'react'), join(host, 'node_modules', 'react'), 'dir');
  consume(`import assert from 'node:assert/strict';
    import { WorkflowLauncher } from '@agent-workflow-studio/workflow-sdk/react';
    assert.equal(typeof WorkflowLauncher, 'function');`);
  process.stdout.write('packed SDK: ESM request, React import, browser global and declarations ok\n');
} finally {
  await rm(host, { recursive: true, force: true });
}
