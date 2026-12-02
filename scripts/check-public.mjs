import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const textExtensions = new Set(['.mjs', '.js', '.ts', '.tsx', '.json', '.md', '.html', '.css', '.txt', '.yaml', '.yml', '']);
const blocked = [
  new RegExp(['\\/Us', 'ers\\/[^/\\s]+|\\/ho', 'me\\/[^/\\s]+|[A-Z]:\\\\Us', 'ers\\\\'].join('')),
  /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/,
  /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i,
  /\b1[3-9][0-9]{9}\b|\bgh[pousr]_[a-zA-Z0-9]{30,}|\bgithub_pat_[a-zA-Z0-9_]{30,}/,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b|\bsk-[A-Za-z0-9_-]{20,}\b|\bglpat-[\w-]{20,}/,
];
// Organization-specific literals are supplied locally, never distributed in this source.
const privateLiterals = (process.env.STUDIO_PRIVATE_MARKERS ?? '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
const forbidden = text => blocked.some(pattern => pattern.test(text)) || privateLiterals.some(s => text.toLowerCase().includes(s));
const failures = [];
const files = [];

const gitEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
function git(args, optional = false) {
  const result = spawnSync('git', args, { cwd: root, env: { ...gitEnv, GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1', GIT_OPTIONAL_LOCKS: '0' }, maxBuffer: 16 * 1024 * 1024 });
  if (result.status === 0) return result.stdout;
  if (optional && result.status === 128) return null;
  throw Error('Release audit requires a working Git installation and readable file list');
}
const paths = bytes => bytes.toString('utf8').split('\0').filter(Boolean);
function inspect(name, bytes) {
    if (forbidden(name)) { failures.push('blocked path marker'); return; }
    if (!textExtensions.has(extname(name)) && name !== '.env.example') {
      failures.push(`${name}: unreviewed file type`); return;
    }
    const content = bytes.toString('utf8');
    if (bytes.includes(0) || !Buffer.from(content).equals(bytes) || forbidden(content)) {
      failures.push(`${name}: invalid text or blocked marker`); return;
    }
    if (name === '.npmrc' && content.trim() !== 'registry=https://registry.npmjs.org/') {
      failures.push('.npmrc: only the public registry declaration is releasable');
    }
    if (name === '.env.example' && content.split(/\r?\n/).some(line =>
      /^\s*#?\s*[A-Z][A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PROXY|TOKENS_JSON)\s*=\s*\S/i.test(line))) {
      failures.push('.env.example: sensitive fields must be empty');
    }
    if (['.mjs', '.js', '.ts', '.tsx'].includes(extname(name))) {
      for (const match of content.matchAll(/(?:import|from)\s*(?:\(|\s*)['"](\.\.?\/[^'"]+)['"]/g)) {
        const target = resolve(root, dirname(name), match[1]);
        if (!target.startsWith(root + sep)) failures.push(`${name}: import escapes public root`);
      }
    }
}

// Use an empty index and only the project's release rules, never the parent repo's history or global ignores.
const indexRepo = await mkdtemp(join(tmpdir(), 'studio-audit-'));
try {
  git(['init', '--bare', '--quiet', '--template=', indexRepo]);
  const candidates = new Set(paths(git(['--git-dir=' + indexRepo, '--work-tree=' + root,
    'ls-files', '--others', '--exclude-from=' + join(root, '.gitignore'), '-z'])));
  if (!candidates.has('.gitignore')) throw Error('Release rules missing or invalid');
  if (git(['rev-parse', '--show-toplevel'], true)) {
    // Check the real index too: an ignore rule cannot untrack previously added secrets.
    for (const name of paths(git(['ls-files', '--cached', '-z', '--', '.']))) {
      if (!candidates.has(name)) failures.push('tracked file outside release list or missing from working tree');
    }
    for (const name of paths(git(['diff', '--cached', '--relative', '--name-only', '--diff-filter=ACMRT', '-z', '--', '.']))) {
      if (candidates.has(name)) inspect(name, git(['show', ':./' + name]));
    }
  }
  for (const name of candidates) {
    const file = join(root, name);
    if (!(await lstat(file)).isFile()) { failures.push('non-regular release candidate'); continue; }
    const bytes = await readFile(file);
    inspect(name, bytes);
    files.push([name, bytes]);
  }
} finally { await rm(indexRepo, { recursive: true, force: true }); }
if (failures.length) {
  for (const message of failures) process.stderr.write(`${message}\n`);
  process.exitCode = 1;
} else if (process.argv.includes('--export')) {
  const target = await mkdtemp(join(tmpdir(), 'workflow-studio-export-'));
  for (const [name, bytes] of files) {
    const destination = join(target, name);
    await mkdir(dirname(destination), { recursive: true });
    await writeFile(destination, bytes);
  }
  process.stdout.write(target + '\n');
} else process.stdout.write('public content guard ok\n');
