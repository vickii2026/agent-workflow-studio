import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorkflowRepository } from '../packages/workflow-core/src/index.mjs';
import { startWorkflowRun } from '../packages/node-runtime/src/index.mjs';
import { createServerRuntime } from '../apps/server/src/runtime-factory.mjs';

const text = { type: 'object', properties: { value: { type: 'string' } }, required: ['value'], additionalProperties: false };
const limits = { maxTurns: 3, maxToolCalls: 2, maxTokens: 100,
  maxCostMicroUsd: 100, timeoutMs: 1000 };
const workflow = { id: 'multi-runtime-demo',
  inputSchema: { type: 'object', properties: { request: { type: 'string' } }, required: ['request'] },
  outputSchema: { type: 'object' }, nodes: [
    { id: 'start', type: 'start' },
    { id: 'llm', type: 'llm', config: { prompt: { $ref: 'inputs.request' }, outputSchema: text,
      maxTokens: 100, timeoutMs: 1000 } },
    { id: 'tool', type: 'tool', config: { tool: 'demo-lab.echo@1', arguments: { value: 'tool' } } },
    { id: 'mcp', type: 'mcp', config: { tool: 'demo-lab.lookup@1', arguments: { value: 'mcp' } } },
    { id: 'agent-a', type: 'agent', config: { prompt: { $ref: 'inputs.request' }, limits,
      allowedTools: ['demo-lab.echo@1'] } },
    { id: 'agent-b', type: 'agent', config: { prompt: { $ref: 'inputs.request' }, limits,
      allowedTools: ['demo-lab.lookup@1'] } },
    { id: 'end', type: 'end' },
  ], edges: [
    ...['llm', 'tool', 'mcp', 'agent-a', 'agent-b'].map(to => ({ from: 'start', to })),
    ...['llm', 'tool', 'mcp', 'agent-a', 'agent-b'].map(from => ({ from, to: 'end' })),
  ] };

test('HTTP runtime registry executes LLM, Tool, MCP and two bounded agents without external calls', async () => {
  const repository = createWorkflowRepository(); repository.saveDraft(workflow);
  const published = repository.publish(workflow.id);
  let mcpCalls = 0; const agentCalls = new Map();
  const runtime = createServerRuntime({
    gateway: { generate: async () => ({ text: '{"value":"ok"}', model: 'fake', usage: { totalTokens: 2 } }) },
    agentModelFor: (_config, node) => ({ step: async ({ tools }) => {
      const number = agentCalls.get(node.id) ?? 0;
      agentCalls.set(node.id, number + 1);
      if (number) return { kind: 'finish', success: true, summary: node.id,
        usage: { inputTokens: 1, outputTokens: 1, costMicroUsd: 1 } };
      assert.equal(tools.length, 1);
      return { kind: 'tool', calls: [{ id: `${node.id}-call`, name: tools[0].name, arguments: { value: node.id } }],
        usage: { inputTokens: 1, outputTokens: 1, costMicroUsd: 1 } };
    } }),
    mcpConnector: async () => ({ callTool: async (_name, args) => { mcpCalls++; return { value: `mcp:${args.value}` }; },
      close: async () => {} }),
  });
  const run = startWorkflowRun({ published, registry: runtime.registryFor(published, async () => null),
    inputs: { request: 'review' }, maxConcurrency: 3 });
  const result = await run.completion;
  assert.equal(result.status, 'COMPLETED');
  assert.equal(result.nodes.llm.outputs.value.value, 'ok');
  assert.equal(result.nodes.tool.outputs.result.value, 'tool');
  assert.equal(result.nodes.mcp.outputs.result.value, 'mcp:mcp');
  assert.equal(result.nodes['agent-a'].outputs.summary, 'agent-a');
  assert.equal(result.nodes['agent-b'].outputs.summary, 'agent-b');
  assert.equal(agentCalls.get('agent-a'), 2);
  assert.equal(agentCalls.get('agent-b'), 2);
  assert.equal(mcpCalls, 2);
});

test('a published subflow runs its pinned child version through the same server registry', async () => {
  let repository;
  repository = createWorkflowRepository({ resolveSubflow: id => repository.getPublished(id) });
  const child = { id: 'child-demo', inputSchema: { type: 'object' }, outputSchema: { type: 'object' },
    nodes: [{ id: 'start', type: 'start' }, { id: 'tool', type: 'tool',
      config: { tool: 'demo-lab.echo@1', arguments: { value: 'child' } } }, { id: 'end', type: 'end' }],
    edges: [{ from: 'start', to: 'tool' }, { from: 'tool', to: 'end' }] };
  repository.saveDraft(child);
  const childVersion = repository.publish(child.id);
  const parent = { id: 'parent-demo', inputSchema: { type: 'object' }, outputSchema: { type: 'object' },
    nodes: [{ id: 'start', type: 'start' }, { id: 'nested', type: 'subflow',
      config: { workflowVersionId: childVersion.workflowVersionId } }, { id: 'end', type: 'end' }],
    edges: [{ from: 'start', to: 'nested' }, { from: 'nested', to: 'end' }] };
  repository.saveDraft(parent);
  const published = repository.publish(parent.id);
  const runtime = createServerRuntime({ gateway: { generate: async () => {} }, agentModelFor: () => ({ step: async () => {} }),
    mcpConnector: async () => ({ callTool: async () => ({}), close: async () => {} }) });
  const run = startWorkflowRun({ published, registry: runtime.registryFor(published,
    async id => repository.getPublished(id)), inputs: {} });
  const result = await run.completion;
  assert.equal(result.status, 'COMPLETED');
  assert.equal(result.nodes.nested.outputs.nodes.tool.outputs.result.value, 'child');
});
