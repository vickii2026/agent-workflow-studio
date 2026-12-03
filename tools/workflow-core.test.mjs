import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compileWorkflow, createWorkflowRepository, validateIntegration } from '../packages/workflow-core/src/index.mjs';
import { manifest as configManifest, toolProvider as configTools, policyAdapter as configPolicy } from '../demos/config-review-demo/src/registration.mjs';
import { manifest as incidentManifest, toolProvider as incidentTools, policyAdapter as incidentPolicy } from '../demos/incident-analysis-agent/src/registration.mjs';

const node = (id, type, config = {}) => ({ id, type, config });
const base = () => ({ id: 'sample-flow', inputSchema: { type: 'object', properties: { prompt: { type: 'string' } } },
  outputSchema: { type: 'object' }, nodes: [node('start', 'start'), node('work', 'transform'), node('end', 'end')],
  edges: [{ from: 'start', to: 'work' }, { from: 'work', to: 'end' }] });
const rejects = (draft, code, options) => assert.throws(() => compileWorkflow(draft, options), error => error.code === code);

test('two independent synthetic applications compile via the same core', () => {
  for (const [manifest, toolProvider, policyAdapter] of [
    [configManifest, configTools, configPolicy], [incidentManifest, incidentTools, incidentPolicy],
  ]) {
    validateIntegration({ manifest, toolProvider, policyAdapter });
    const plan = compileWorkflow(manifest.workflow);
    assert.equal(plan.order[0], 'start');
    assert.equal(plan.order.at(-1), 'end');
    assert.deepEqual(plan.dependencies.start, []);
  }
  assert.notEqual(configManifest.appId, incidentManifest.appId);
});

test('compiler rejects duplicate ID, missing endpoint, unknown type and missing dependency', () => {
  const duplicate = base(); duplicate.nodes.push(node('work', 'llm')); rejects(duplicate, 'DUPLICATE_NODE');
  const missingEndpoint = base(); missingEndpoint.edges[0].to = 'absent'; rejects(missingEndpoint, 'EDGE_ENDPOINT_NOT_FOUND');
  const unknown = base(); unknown.nodes[1].type = 'custom'; rejects(unknown, 'UNKNOWN_NODE_TYPE');
  const missingDependency = base(); missingDependency.nodes[1].dependsOn = ['absent']; rejects(missingDependency, 'DEPENDENCY_NOT_FOUND');
});

test('compiler rejects cycle, unreachable node, absent end and recursive subflow', () => {
  const cycle = base(); cycle.edges.push({ from: 'work', to: 'start' }); rejects(cycle, 'CYCLE_DETECTED');
  const unreachable = base(); unreachable.nodes.push(node('orphan', 'tool', { tool: 'local.read' })); rejects(unreachable, 'UNREACHABLE_NODE');
  const noEnd = base(); noEnd.nodes.pop(); noEnd.edges.pop(); rejects(noEnd, 'END_NODE_REQUIRED');
  const recursive = base(); recursive.nodes[1] = node('work', 'subflow', { workflowVersionId: 'sample-flow:v1' });
  rejects(recursive, 'RECURSIVE_SUBFLOW', { resolveSubflow: () => recursive });
});

test('compiler validates variable references and conditional edges without executing code', () => {
  const draft = base(); draft.nodes[1].config = { value: { $ref: 'inputs.prompt' } };
  assert.deepEqual(compileWorkflow(draft).layers, [['start'], ['work'], ['end']]);
  draft.nodes[1].config.value.$ref = 'nodes.end.outputs.message'; rejects(draft, 'VARIABLE_NOT_AVAILABLE');
  draft.nodes[1].config.value.$ref = 'inputs.missing'; rejects(draft, 'VARIABLE_NOT_FOUND');
  draft.nodes[1] = node('work', 'condition', { expression: { $ref: 'inputs.prompt' } });
  rejects(draft, 'CONDITION_EDGE_REQUIRED');
  draft.edges[1].when = 'yes';
  assert.equal(compileWorkflow(draft).order.length, 3);
});

test('published version is immutable and run remains bound after draft changes', () => {
  const repository = createWorkflowRepository();
  const draft = base();
  repository.saveDraft(draft);
  const first = repository.publish('sample-flow');
  assert.match(first.workflowVersionId, /^sample-flow:v1$/);
  assert.match(first.contentHash, /^[a-f0-9]{64}$/);
  draft.nodes[1].config.value = 'changed outside';
  const run = repository.createRun(first.workflowVersionId);
  const changed = base(); changed.nodes[1].config.value = 'new draft';
  repository.saveDraft(changed);
  const second = repository.publish('sample-flow');
  assert.notEqual(first.contentHash, second.contentHash);
  assert.equal(repository.getRunPlan(run.runId).workflowVersionId, first.workflowVersionId);
  assert.equal(repository.getRunPlan(run.runId).workflow.nodes[1].config.value, undefined);
  assert.throws(() => { repository.getPublished(first.workflowVersionId).workflow.nodes[1].config.value = 'tamper'; }, TypeError);
  assert.throws(() => repository.createRun('sample-flow:draft'), error => error.code === 'VERSION_NOT_FOUND');
});

test('integration rejects missing provider or policy methods', () => {
  assert.throws(() => validateIntegration({ manifest: configManifest, toolProvider: {}, policyAdapter: configPolicy }),
    error => error.code === 'INVALID_TOOL_PROVIDER');
  assert.throws(() => validateIntegration({ manifest: configManifest, toolProvider: configTools, policyAdapter: {} }),
    error => error.code === 'INVALID_POLICY_ADAPTER');
});

test('all declared node types compile and nested subflow cycles are rejected', () => {
  const leaf = { id: 'leaf-flow', inputSchema: { type: 'object' }, outputSchema: { type: 'object' },
    nodes: [node('start', 'start'), node('end', 'end')], edges: [{ from: 'start', to: 'end' }] };
  const draft = base();
  draft.nodes = [node('start', 'start'), node('llm', 'llm'), node('agent', 'agent'),
    node('tool', 'tool', { tool: 'demo.read' }), node('condition', 'condition'),
    node('transform', 'transform'), node('approval', 'approval'),
    node('subflow', 'subflow', { workflowVersionId: 'leaf-flow:v1' }), node('end', 'end')];
  draft.edges = draft.nodes.slice(1).map((item, i) => ({ from: draft.nodes[i].id, to: item.id,
    ...(draft.nodes[i].type === 'condition' ? { when: 'approved' } : {}) }));
  assert.equal(compileWorkflow(draft, { resolveSubflow: id => id === 'leaf-flow:v1'
    ? { workflowVersionId: id, workflow: leaf } : null }).order.length, 9);
  leaf.nodes.splice(1, 0, node('nested', 'subflow', { workflowVersionId: 'sample-flow:v1' }));
  leaf.edges = [{ from: 'start', to: 'nested' }, { from: 'nested', to: 'end' }];
  rejects(draft, 'RECURSIVE_SUBFLOW', { resolveSubflow: id => id === 'leaf-flow:v1'
    ? { workflowVersionId: id, workflow: leaf } : { workflowVersionId: id, workflow: draft } });
});

test('subflow must reference an immutable published version', () => {
  const draft = base();
  draft.nodes[1] = node('work', 'subflow', { workflowId: 'leaf-flow' });
  rejects(draft, 'SUBFLOW_VERSION_REQUIRED', { resolveSubflow: () => ({ id: 'leaf-flow' }) });
});

test('registration can validate a pinned subflow through the published-version resolver', () => {
  const manifest = structuredClone(configManifest);
  manifest.workflow.nodes[1] = node('candidate', 'subflow', { workflowVersionId: 'leaf-flow:v2' });
  const leaf = { id: 'leaf-flow', inputSchema: { type: 'object' }, outputSchema: { type: 'object' },
    nodes: [node('start', 'start'), node('end', 'end')], edges: [{ from: 'start', to: 'end' }] };
  assert.equal(validateIntegration({ manifest, toolProvider: configTools, policyAdapter: configPolicy },
    { resolveSubflow: id => id === 'leaf-flow:v2' ? { workflowVersionId: id, workflow: leaf } : null }), true);
});

test('manifest input schema must match executable workflow input schema', () => {
  const manifest = structuredClone(configManifest);
  manifest.inputSchema = structuredClone(manifest.inputSchema);
  manifest.inputSchema.properties.request.maxLength = 20;
  assert.throws(() => validateIntegration({ manifest, toolProvider: configTools, policyAdapter: configPolicy }),
    error => error.code === 'MANIFEST_SCHEMA_MISMATCH');
});

test('every reachable branch must have a path to an end node', () => {
  const draft = base();
  draft.nodes.push(node('dead-end', 'tool', { tool: 'demo.read' }));
  draft.edges.push({ from: 'start', to: 'dead-end' });
  rejects(draft, 'NO_END_PATH');
});

test('node retry, timeout and budget policies are bounded at compile time', () => {
  const draft = base();
  draft.nodes[1].policy = { retry: { maxAttempts: 2, backoffMs: 100 }, timeoutMs: 10_000,
    budget: { maxTokens: 2000, maxCostMicroUsd: 5000 } };
  assert.equal(compileWorkflow(draft).workflow.nodes[1].policy.retry.maxAttempts, 2);
  draft.nodes[1].policy.retry.maxAttempts = 0;
  rejects(draft, 'INVALID_NODE_POLICY');
  draft.nodes[1].policy.retry.maxAttempts = 2;
  draft.nodes[1].policy.extra = true;
  rejects(draft, 'INVALID_NODE_POLICY');
});

test('published workflow rejects mutable non-JSON values before snapshotting', () => {
  const draft = base();
  draft.nodes[1].config = { tags: new Set(['one']) };
  rejects(draft, 'INVALID_WORKFLOW');
  draft.nodes[1].config = { amount: Number.NaN };
  rejects(draft, 'INVALID_WORKFLOW');
  draft.nodes[1].config = { optional: undefined };
  rejects(draft, 'INVALID_WORKFLOW');
  draft.nodes[1].config = { tags: ['one'] };
  draft.nodes[1].config.tags.extra = 'not in JSON serialization';
  rejects(draft, 'INVALID_WORKFLOW');
});

test('application registration rejects an invalid graph, not only invalid interface shape', () => {
  const manifest = structuredClone(configManifest);
  manifest.workflow.edges[0].to = 'missing';
  assert.throws(() => validateIntegration({ manifest, toolProvider: configTools, policyAdapter: configPolicy }),
    error => error.code === 'EDGE_ENDPOINT_NOT_FOUND');
});
