import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

test('export follows the project rules in isolation and refuses ignored tracked files', async t => {
  const root = await mkdtemp(join(tmpdir(), 'public-check-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  for (const name of ['scripts', 'docs/plans', 'apps/server/src', 'tools']) await mkdir(join(root, name), { recursive: true });
  for (const name of ['.gitignore', '.env.example', '.npmrc', 'scripts/check-public.mjs']) {
    await cp(new URL('../' + name, import.meta.url), join(root, name));
  }
  const run = (bin, args) => spawnSync(bin, args, { cwd: root, encoding: 'utf8' });
  const check = () => run(process.execPath, ['scripts/check-public.mjs', '--export']);
  for (const file of ['.env.local', 'handoff.md', 'docs/plans/draft.md', 'apps/server/src/local.private.ts',
    'tools/session.json', 'apps/server/src/app.ts', 'README.md']) await writeFile(join(root, file), 'sample');
  const result = check(); assert.equal(result.status, 0, result.stderr);
  const out = result.stdout.trim(); t.after(() => rm(out, { force: true, recursive: true }));
  const files = await readdir(out, { recursive: true });
  assert.ok(files.includes('apps/server/src/app.ts'));
  for (const no of ['.env.local', 'handoff.md', 'docs/plans/draft.md', 'apps/server/src/local.private.ts', 'tools/session.json']) {
    assert.ok(!files.includes(no), no);
  }
  assert.equal(run('git', ['init', '--quiet', '--template=']).status, 0);
  assert.equal(run('git', ['add', '-f', '.env.local']).status, 0);
  assert.notEqual(check().status, 0);
  assert.equal(run('git', ['rm', '--cached', '.env.local']).status, 0);
  await writeFile(join(root, '.npmrc'), '//registry.npmjs.org/:_authToken=sample');
  assert.notEqual(check().status, 0);
  assert.equal(run('git', ['add', '.npmrc']).status, 0);
  await writeFile(join(root, '.npmrc'), 'registry=https://registry.npmjs.org/\n');
  assert.notEqual(check().status, 0, 'the index still has the private npm config');
  assert.equal(run('git', ['add', '.npmrc']).status, 0);
  const template = await readFile(join(root, '.env.example'), 'utf8');
  await writeFile(join(root, '.env.example'), template.replace('DEEPSEEK_API_KEY=\n', 'DEEPSEEK_API_KEY=sample\n'));
  assert.notEqual(check().status, 0);
});
