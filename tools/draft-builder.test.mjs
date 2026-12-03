import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { loadWorkflowDraft } from '../scripts/draft-builder.mjs';
import { compileWorkflow } from '@agent-workflow-studio/workflow-core';
import { resolveConfig } from '../packages/node-runtime/src/variables.mjs';
import { fileURLToPath } from 'node:url';

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'workflow-draft-'));
  await mkdir(join(root, 'nodes'));
  const manifest = { id: 'draft-demo', inputSchema: { type: 'object', properties: { theme: { type: 'string' } },
    required: ['theme'] }, outputSchema: { type: 'object' }, edges: [{ from: 'start', to: 'write' },
      { from: 'write', to: 'end' }] };
  await writeFile(join(root, 'manifest.json'), JSON.stringify(manifest));
  await writeFile(join(root, 'order.json'), JSON.stringify(['start', 'write', 'end']));
  for (const node of [{ id: 'start', type: 'start' }, { id: 'write', type: 'transform',
    config: { value: { $template: ['Theme: ', { $ref: 'inputs.theme' }] } } }, { id: 'end', type: 'end' }]) {
    await writeFile(join(root, 'nodes', `${node.id}.json`), JSON.stringify(node));
  }
  return root;
}

test('draft builder merges explicit order and template resolves safe references', async () => {
  const root = await fixture();
  try {
    const { workflow, plan } = await loadWorkflowDraft(root);
    assert.deepEqual(workflow.nodes.map(node => node.id), ['start', 'write', 'end']);
    assert.equal(plan.contentHash, compileWorkflow(workflow).contentHash);
    assert.equal(resolveConfig(workflow.nodes[1].config, { inputs: { theme: 'night sky' }, nodes: {}, run: {} }).value,
      'Theme: night sky');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('draft builder rejects missing, orphan and id-mismatched node files', async () => {
  const root = await fixture();
  try {
    await writeFile(join(root, 'nodes', 'orphan.json'), JSON.stringify({ id: 'orphan', type: 'transform' }));
    await assert.rejects(loadWorkflowDraft(root), /DRAFT_ORPHAN_NODE/);
    await rm(join(root, 'nodes', 'orphan.json'));
    await writeFile(join(root, 'nodes', 'write.json'), JSON.stringify({ id: 'wrong', type: 'transform' }));
    await assert.rejects(loadWorkflowDraft(root), /DRAFT_NODE_ID_MISMATCH/);
    await rm(join(root, 'nodes', 'write.json'));
    await assert.rejects(loadWorkflowDraft(root), /DRAFT_MISSING_NODE/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('compiler rejects malformed template and unavailable dependency references', () => {
  const base = { id: 'template-demo', inputSchema: { type: 'object', properties: { theme: { type: 'string' } } },
    outputSchema: { type: 'object' }, nodes: [{ id: 'start', type: 'start' },
      { id: 'write', type: 'transform', config: { value: { $template: ['x', { $ref: 'inputs.missing' }] } } },
      { id: 'end', type: 'end' }], edges: [{ from: 'start', to: 'write' }, { from: 'write', to: 'end' }] };
  assert.throws(() => compileWorkflow(base), { code: 'VARIABLE_NOT_FOUND' });
  base.nodes[1].config.value = { $template: ['x', { $ref: 'nodes.end.outputs.value' }] };
  assert.throws(() => compileWorkflow(base), { code: 'VARIABLE_NOT_AVAILABLE' });
  base.nodes[1].config.value = { $template: 'unbounded string' };
  assert.throws(() => compileWorkflow(base), { code: 'INVALID_TEMPLATE' });
});

test('nested output reference is schema checked and resolves only completed ancestors', () => {
  const workflow = { id: 'nested-demo', inputSchema: { type: 'object' }, outputSchema: { type: 'object' },
    nodes: [{ id: 'start', type: 'start' }, { id: 'copy', type: 'transform',
      outputSchema: { type: 'object', properties: { value: { type: 'object', properties: {
        imagePrompt: { type: 'string' }, caption: { type: 'string' },
      } } } }, config: { value: 'x' } },
    { id: 'render', type: 'transform', config: { value: { $ref: 'nodes.copy.outputs.value.imagePrompt' } } },
    { id: 'end', type: 'end' }], edges: [{ from: 'start', to: 'copy' },
      { from: 'copy', to: 'render' }, { from: 'render', to: 'end' }] };
  assert.doesNotThrow(() => compileWorkflow(workflow));
  assert.equal(resolveConfig(workflow.nodes[2].config, { inputs: {}, nodes: { copy: {
    status: 'COMPLETED', outputs: { value: { imagePrompt: 'paper collage' } },
  } }, run: {} }).value, 'paper collage');
  workflow.nodes[2].config.value = { $ref: 'nodes.copy.outputs.value.notDeclared' };
  assert.throws(() => compileWorkflow(workflow), { code: 'VARIABLE_NOT_FOUND' });
});

test('both independent demo drafts compile into stable published plans', async () => {
  const root = fileURLToPath(new URL('../demos/', import.meta.url));
  for (const [folder, id] of [['quiz-demo', 'quiz-creation-demo'], ['creative-demo', 'creative-image-demo']]) {
    const { workflow, plan } = await loadWorkflowDraft(join(root, folder, 'draft'));
    assert.equal(workflow.id, id);
    assert.equal(plan.order.length, workflow.nodes.length);
    assert.equal(plan.contentHash, compileWorkflow(workflow).contentHash);
  }
});
