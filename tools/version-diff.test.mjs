import test from 'node:test';
import assert from 'node:assert/strict';
import { compareVersions } from '../apps/workbench/src/version-diff.ts';

test('version comparison separates graph, config and output contract changes', () => {
  const before = { workflowId: 'sample', workflow: { inputSchema: { type: 'object' }, outputSchema: { type: 'object' },
    edges: [{ from: 'start', to: 'end' }], nodes: [{ id: 'start', type: 'start' }, { id: 'end', type: 'end' }] } };
  const after = structuredClone(before);
  after.workflow.nodes[0].name = 'Receive topic';
  after.workflow.nodes[0].outputSchema = { type: 'object', additionalProperties: false };
  after.workflow.contractMode = 'strict';
  after.workflow.runPolicy = { maxTokens: 5000 };
  after.workflow.edges = [{ from: 'start', to: 'end', when: 'ok' }];
  const labels = compareVersions(before, after).map(item => item.label);
  assert.ok(labels.includes('节点连线与路由'));
  assert.ok(labels.includes('Receive topic · 输出契约'));
  assert.ok(labels.includes('Receive topic · 名称'));
  assert.ok(labels.includes('节点契约模式'));
  assert.ok(labels.includes('运行时长、并发与 Token 策略'));
  assert.throws(() => compareVersions(before, { ...after, workflowId: 'other' }), /VERSION_COMPARE_INVALID/);
});
