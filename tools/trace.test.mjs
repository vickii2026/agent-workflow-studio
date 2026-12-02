import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorkflowRepository } from '@agent-workflow-studio/workflow-core';
import { createExecutorRegistry, startWorkflowRun } from '@agent-workflow-studio/node-runtime';
import { createEventBus } from '../packages/node-runtime/src/events.mjs';
import { createTrace } from '../packages/node-runtime/src/trace.mjs';

test('trace spans correlate run, node and model without raw prompt or model output', async () => {
  const workflow = { id: 'trace-demo', inputSchema: { type: 'object' }, outputSchema: { type: 'object' },
    nodes: [{ id: 'start', type: 'start' }, { id: 'draft', type: 'llm' }, { id: 'end', type: 'end' }],
    edges: [{ from: 'start', to: 'draft' }, { from: 'draft', to: 'end' }] };
  const repo = createWorkflowRepository(); repo.saveDraft(workflow); const published = repo.publish(workflow.id);
  const registry = createExecutorRegistry({ llm: async ({ traceCall }) => {
    const response = await traceCall('model', { model: 'fixture-model', prompt: 'SECRET_PROMPT' },
      async () => ({ text: 'SECRET_OUTPUT', usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5 } }));
    return { outputs: { tokens: response.usage.totalTokens } };
  } });
  const handle = startWorkflowRun({ published, registry, inputs: {} });
  const events = (async () => { const all = []; for await (const event of handle.events) all.push(event); return all; })();
  assert.equal((await handle.completion).status, 'COMPLETED');
  const trace = (await events).filter(event => event.type === 'trace.span');
  const run = trace.find(event => event.kind === 'run' && event.phase === 'start');
  const node = trace.find(event => event.kind === 'node' && event.nodeId === 'draft' && event.phase === 'start');
  const model = trace.find(event => event.kind === 'model' && event.phase === 'end');
  assert.equal(node.parentSpanId, run.spanId);
  assert.equal(model.parentSpanId, node.spanId);
  assert.equal(model.totalTokens, 5);
  assert.ok(trace.some(event => event.kind === 'run' && event.phase === 'end' && event.status === 'COMPLETED'));
  assert.equal(JSON.stringify(trace).includes('SECRET_'), false);
});

test('failed child result is not recorded as a completed subflow span', async () => {
  const bus = createEventBus('run-1'); const trace = createTrace(bus, 'run-1', 'child:v1');
  const result = await trace.call('subflow', trace.root.spanId, { workflowVersionId: 'child:v1' },
    async () => ({ status: 'FAILED' }));
  trace.root.end('FAILED'); bus.close();
  const events = []; for await (const event of bus.events()) events.push(event);
  assert.equal(result.status, 'FAILED');
  assert.equal(events.find(event => event.kind === 'subflow' && event.phase === 'end').status, 'FAILED');
});

test('approval pause emits a redacted child span', async () => {
  const workflow = { id: 'approval-trace', inputSchema: { type: 'object' }, outputSchema: { type: 'object' },
    nodes: [{ id: 'start', type: 'start' }, { id: 'review', type: 'approval' }, { id: 'end', type: 'end' }],
    edges: [{ from: 'start', to: 'review' }, { from: 'review', to: 'end' }] };
  const repo = createWorkflowRepository(); repo.saveDraft(workflow);
  const registry = createExecutorRegistry({ approval: async () => ({ waitForApproval: true,
    approval: { candidate: 'SECRET_CANDIDATE' } }) });
  const handle = startWorkflowRun({ published: repo.publish(workflow.id), registry, inputs: {},
    beforeNodePause: async () => {} });
  const eventsPromise = (async () => { const all = []; for await (const item of handle.events) all.push(item); return all; })();
  assert.equal((await handle.completion).status, 'WAITING_APPROVAL');
  const spans = (await eventsPromise).filter(event => event.type === 'trace.span');
  const node = spans.find(event => event.kind === 'node' && event.nodeId === 'review' && event.phase === 'start');
  const approval = spans.find(event => event.kind === 'approval' && event.phase === 'end');
  assert.equal(approval.parentSpanId, node.spanId);
  assert.equal(approval.status, 'WAITING_APPROVAL');
  assert.equal(JSON.stringify(spans).includes('SECRET_CANDIDATE'), false);
});
