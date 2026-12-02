import test from 'node:test';
import assert from 'node:assert/strict';
import { createAgentExecutors, createMcpRegistry, createToolRegistry } from '@agent-workflow-studio/agent-runtime';

const schema = { type: 'object' };
const model = { step: async () => ({ kind: 'finish', success: true, summary: 'fixture',
  usage: { inputTokens: 1, outputTokens: 1, costMicroUsd: 0 } }) };

test('model timeout aborts the local request and preserves TIME_LIMIT', async () => {
  let aborted = false;
  const gateway = { generate: async ({ signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => { aborted = true; reject(Error('aborted')); }, { once: true });
  }) };
  const registry = createAgentExecutors({ gateway, tools: createToolRegistry(), agentModel: model });
  await assert.rejects(registry.execute('llm', { config: { prompt: 'synthetic', outputSchema: schema,
    maxTokens: 100, timeoutMs: 10 } }), { code: 'TIME_LIMIT' });
  assert.equal(aborted, true);
});

test('MCP connection failure is sanitized and fails the node', async () => {
  const tools = createToolRegistry();
  const mcp = createMcpRegistry({ allowedServerIds: ['fixture'], connect: async () => { throw Error('private host details'); } });
  mcp.register({ appId: 'demo', serverId: 'fixture', credentialRef: 'fixture-ref', tools: [{ name: 'lookup',
    version: 1, inputSchema: schema, outputSchema: schema, permission: 'read', risk: 'read', idempotent: true }] });
  mcp.bindTools(tools);
  const registry = createAgentExecutors({ gateway: { generate: async () => { throw Error('unused'); } },
    tools, agentModel: model, context: { appId: 'demo', permissions: ['read'] } });
  await assert.rejects(registry.execute('mcp', { config: { tool: 'demo.lookup@1', arguments: {} } }),
    { code: 'TOOL_EXECUTION_FAILED' });
});
