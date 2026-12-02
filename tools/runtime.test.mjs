import test from 'node:test';
import assert from 'node:assert/strict';
import { Writable } from 'node:stream';
import { createWorkflowRepository } from '../packages/workflow-core/src/index.mjs';
import { createExecutorRegistry, startWorkflowRun, transitionNode, encodeSse, streamSse } from '../packages/node-runtime/src/index.mjs';

const schema = { type: 'object', properties: { request: { type: 'string' } }, required: ['request'], additionalProperties: false };
const graph = (nodes, edges) => {
  const repository = createWorkflowRepository();
  repository.saveDraft({ id: 'demo-flow', inputSchema: schema, outputSchema: { type: 'object' }, nodes, edges });
  return repository.publish('demo-flow');
};
const node = (id, type = 'tool', config = undefined) => ({ id, type, ...(config ? { config } : {}) });
const edge = (from, to, when = undefined) => ({ from, to, ...(when ? { when } : {}) });

test('state machine rejects illegal transitions and permits waiting approval', () => {
  assert.equal(transitionNode('PENDING', 'READY'), 'READY');
  assert.equal(transitionNode('READY', 'RUNNING'), 'RUNNING');
  assert.equal(transitionNode('RUNNING', 'WAITING_APPROVAL'), 'WAITING_APPROVAL');
  assert.throws(() => transitionNode('COMPLETED', 'RUNNING'), { code: 'INVALID_NODE_TRANSITION' });
});

test('independent nodes overlap within the limit while dependents wait', async () => {
  const published = graph([node('start', 'start'), node('a'), node('b'), node('join'), node('end', 'end')],
    [edge('start', 'a'), edge('start', 'b'), edge('a', 'join'), edge('b', 'join'), edge('join', 'end')]);
  let active = 0; let peak = 0; const finished = [];
  const registry = createExecutorRegistry({ tool: async ({ node }) => {
    active++; peak = Math.max(peak, active);
    if (node.id === 'join') assert.deepEqual(finished.sort(), ['a', 'b']);
    await new Promise(resolve => setTimeout(resolve, 15));
    active--; finished.push(node.id);
    return { outputs: { value: node.id } };
  } });
  const handle = startWorkflowRun({ published, registry, inputs: { request: 'test' }, maxConcurrency: 2 });
  const eventsPromise = (async () => { const collected = []; for await (const event of handle.events) collected.push(event); return collected; })();
  const result = await handle.completion;
  const events = await eventsPromise;
  assert.equal(result.status, 'COMPLETED');
  assert.equal(result.workflowVersionId, published.workflowVersionId);
  assert.equal(peak, 2);
  assert.equal(result.nodes.join.status, 'COMPLETED');
  assert.deepEqual(events.map(event => event.sequence), events.map((_, index) => index + 1));
  assert.match(encodeSse(events[0]), /^id: 1\nevent: run\.status\ndata: /);
});

test('condition skips unselected branch and join accepts selected predecessor', async () => {
  const published = graph([node('start', 'start'), node('choice', 'condition'), node('yes'), node('no'), node('join'), node('end', 'end')],
    [edge('start', 'choice'), edge('choice', 'yes', 'yes'), edge('choice', 'no', 'no'), edge('yes', 'join'), edge('no', 'join'), edge('join', 'end')]);
  const called = [];
  const registry = createExecutorRegistry({
    condition: async () => ({ route: 'yes', outputs: {} }),
    tool: async ({ node }) => { called.push(node.id); return { outputs: {} }; },
  });
  const result = await startWorkflowRun({ published, registry, inputs: { request: 'test' } }).completion;
  assert.equal(result.status, 'COMPLETED');
  assert.equal(result.nodes.no.status, 'SKIPPED');
  assert.deepEqual(called, ['yes', 'join']);
});

test('skip_dependents isolates failed branch; terminate stops new starts', async () => {
  const published = graph([node('start', 'start'), node('bad'), node('other'), node('after'), node('end', 'end')],
    [edge('start', 'bad'), edge('start', 'other'), edge('bad', 'after'), edge('other', 'end'), edge('after', 'end')]);
  const registry = createExecutorRegistry({ tool: async ({ node }) => {
    if (node.id === 'bad') throw Error('private upstream detail');
    return { outputs: {} };
  } });
  const branch = await startWorkflowRun({ published, registry, inputs: { request: 'x' }, failurePolicy: 'skip_dependents' }).completion;
  assert.equal(branch.status, 'FAILED');
  assert.equal(branch.nodes.after.status, 'SKIPPED');
  assert.equal(branch.nodes.other.status, 'COMPLETED');
  const stopped = await startWorkflowRun({ published, registry, inputs: { request: 'x' }, failurePolicy: 'terminate', maxConcurrency: 1 }).completion;
  assert.equal(stopped.status, 'FAILED');
  assert.equal(stopped.nodes.other.status, 'CANCELLED');
  assert.equal(stopped.nodes.end.status, 'CANCELLED');
});

test('cancel propagates and prevents new nodes from starting', async () => {
  const published = graph([node('start', 'start'), node('slow'), node('after'), node('end', 'end')],
    [edge('start', 'slow'), edge('slow', 'after'), edge('after', 'end')]);
  let started = 0;
  const registry = createExecutorRegistry({ tool: async ({ node, signal }) => {
    started++;
    if (node.id === 'slow') await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
    return { outputs: {} };
  } });
  const handle = startWorkflowRun({ published, registry, inputs: { request: 'x' } });
  for await (const event of handle.events) {
    if (event.type === 'node.status' && event.nodeId === 'slow' && event.status === 'RUNNING') { handle.cancel(); break; }
  }
  const result = await handle.completion;
  assert.equal(result.status, 'CANCELLED');
  assert.equal(result.nodes.after.status, 'CANCELLED');
  assert.equal(started, 1);
});

test('variables resolve from inputs, completed nodes and trusted run metadata without eval', async () => {
  const published = graph([node('start', 'start'), node('first', 'tool', { value: { $ref: 'inputs.request' } }),
    node('second', 'tool', { value: { $ref: 'nodes.first.outputs.value' }, owner: { $ref: 'run.metadata.owner' } }), node('end', 'end')],
  [edge('start', 'first'), edge('first', 'second'), edge('second', 'end')]);
  const registry = createExecutorRegistry({ tool: async ({ node, config }) => {
    if (node.id === 'first') return { outputs: { value: config.value } };
    assert.deepEqual(config, { value: 'hello', owner: 'tester' });
    return { outputs: {} };
  } });
  const result = await startWorkflowRun({ published, registry, inputs: { request: 'hello' }, metadata: { owner: 'tester' } }).completion;
  assert.equal(result.status, 'COMPLETED');
});

test('approval node pauses without claiming a resumable checkpoint', async () => {
  const published = graph([node('start', 'start'), node('approve', 'approval'), node('after'), node('end', 'end')],
    [edge('start', 'approve'), edge('approve', 'after'), edge('after', 'end')]);
  const registry = createExecutorRegistry({ approval: async () => ({ waitForApproval: true }), tool: async () => { throw Error('must not run'); } });
  const result = await startWorkflowRun({ published, registry, inputs: { request: 'x' } }).completion;
  assert.equal(result.status, 'WAITING_APPROVAL');
  assert.equal(result.nodes.approve.status, 'WAITING_APPROVAL');
  assert.equal(result.nodes.after.status, 'PENDING');
});

test('missing executor and invalid output fail without exposing thrown error text', async () => {
  const published = graph([node('start', 'start'), node('work'), node('end', 'end')], [edge('start', 'work'), edge('work', 'end')]);
  const handle = startWorkflowRun({ published, registry: createExecutorRegistry(), inputs: { request: 'x' } });
  const collected = [];
  for await (const event of handle.events) collected.push(event);
  const result = await handle.completion;
  assert.equal(result.status, 'FAILED');
  assert.equal(collected.some(event => event.code === 'EXECUTOR_NOT_FOUND'), true);
  assert.equal(JSON.stringify(collected).includes('must not run'), false);
  assert.throws(() => startWorkflowRun({ published, registry: createExecutorRegistry(), inputs: {} }), { code: 'INVALID_RUN_INPUT' });
  const strict = graph([node('start', 'start'), { ...node('work'), outputSchema: {
    type: 'object', properties: { value: { type: 'string' } }, required: ['value'], additionalProperties: false,
  } }, node('end', 'end')], [edge('start', 'work'), edge('work', 'end')]);
  const invalid = await startWorkflowRun({ published: strict, registry: createExecutorRegistry({ tool: async () => ({ outputs: { value: 1 } }) }), inputs: { request: 'x' } }).completion;
  assert.equal(invalid.status, 'FAILED');
  assert.equal(invalid.nodes.work.status, 'FAILED');
  const nonJson = await startWorkflowRun({ published, registry: createExecutorRegistry({ tool: async () => ({ outputs: { value: new Set(['x']) } }) }), inputs: { request: 'x' } }).completion;
  assert.equal(nonJson.status, 'FAILED');
  assert.equal(nonJson.nodes.work.status, 'FAILED');
});

test('invalid condition route terminates before either branch', async () => {
  const published = graph([node('start', 'start'), node('choice', 'condition'), node('yes'), node('end', 'end')],
    [edge('start', 'choice'), edge('choice', 'yes', 'yes'), edge('yes', 'end')]);
  const result = await startWorkflowRun({ published, registry: createExecutorRegistry({ condition: async () => ({ route: 'other', outputs: {} }) }), inputs: { request: 'x' } }).completion;
  assert.equal(result.status, 'FAILED');
  assert.equal(result.nodes.choice.status, 'FAILED');
  assert.equal(result.nodes.yes.status, 'CANCELLED');
});

test('structured SSE frames are written in single-run sequence order', async () => {
  const published = graph([node('start', 'start'), node('end', 'end')], [edge('start', 'end')]);
  const handle = startWorkflowRun({ published, registry: createExecutorRegistry(), inputs: { request: 'x' } });
  let body = '';
  const writable = new Writable({ write(chunk, _encoding, callback) { body += chunk.toString(); callback(); } });
  await streamSse(handle.events, writable);
  assert.equal((await handle.completion).status, 'COMPLETED');
  const frames = body.trim().split('\n\n').map(frame => Object.fromEntries(frame.split('\n').map(line => {
    const index = line.indexOf(': '); return [line.slice(0, index), line.slice(index + 2)];
  })));
  assert.deepEqual(frames.map(frame => Number(frame.id)), frames.map((_, index) => index + 1));
  assert.equal(frames[0].event, 'run.status');
  assert.equal(JSON.parse(frames.at(-1).data).status, 'COMPLETED');
});

test('SSE backpressure rejects when the writable disconnects', async () => {
  const published = graph([node('start', 'start'), node('end', 'end')], [edge('start', 'end')]);
  const handle = startWorkflowRun({ published, registry: createExecutorRegistry(), inputs: { request: 'x' } });
  const writable = new Writable({ highWaterMark: 1, write() {} });
  const streaming = streamSse(handle.events, writable);
  setImmediate(() => writable.destroy());
  await assert.rejects(streaming, { code: 'SSE_DISCONNECTED' });
  assert.equal((await handle.completion).status, 'COMPLETED');
});
