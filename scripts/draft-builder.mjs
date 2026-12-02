import { readFile, readdir, mkdir, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { compileWorkflow } from '@agent-workflow-studio/workflow-core';

const idPattern = /^[a-z][a-z0-9-]{0,63}$/;
const invalid = code => { throw Error(code); };
const readJson = async file => JSON.parse(await readFile(file, 'utf8'));

export async function loadWorkflowDraft(root) {
  const manifest = await readJson(join(root, 'manifest.json'));
  const order = await readJson(join(root, 'order.json'));
  if (!Array.isArray(order) || !order.length || order.length > 256
    || order.some(id => typeof id !== 'string' || !idPattern.test(id))
    || new Set(order).size !== order.length) invalid('DRAFT_INVALID_ORDER');
  const names = (await readdir(join(root, 'nodes'))).filter(name => name.endsWith('.json'));
  const expected = new Set(order.map(id => `${id}.json`));
  if (names.some(name => !expected.has(name))) invalid('DRAFT_ORPHAN_NODE');
  if (names.length !== order.length || order.some(id => !names.includes(`${id}.json`))) invalid('DRAFT_MISSING_NODE');
  const nodes = [];
  for (const id of order) {
    const node = await readJson(join(root, 'nodes', `${id}.json`));
    if (node?.id !== id) invalid('DRAFT_NODE_ID_MISMATCH');
    nodes.push(node);
  }
  const workflow = { ...manifest, nodes };
  const plan = compileWorkflow(workflow);
  return { workflow, plan };
}

export async function writeWorkflowSnapshot(root, outputDirectory) {
  const { workflow, plan } = await loadWorkflowDraft(root);
  await mkdir(outputDirectory, { recursive: true });
  const file = join(outputDirectory, `${workflow.id}.json`);
  await writeFile(file, `${JSON.stringify({ workflow, plan }, null, 2)}\n`);
  return file;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [root, outputDirectory] = process.argv.slice(2);
  if (!root || !outputDirectory) invalid('USAGE: draft-builder <draft-dir> <output-dir>');
  const file = await writeWorkflowSnapshot(root, outputDirectory);
  process.stdout.write(`Built ${basename(file)}\n`);
}
