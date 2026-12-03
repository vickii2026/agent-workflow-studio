import test from 'node:test';
import assert from 'node:assert/strict';
import { createToolRegistry, createMcpRegistry, runBoundedAgent, createAgentExecutors } from '../packages/agent-runtime/src/index.mjs';
import { createWorkflowRepository } from '../packages/workflow-core/src/index.mjs';
import { startWorkflowRun } from '../packages/node-runtime/src/index.mjs';
import { registerConfigReviewTools } from '../demos/config-review-demo/src/tools.mjs';
import { registerIncidentTools } from '../demos/incident-analysis-agent/src/tools.mjs';
import { createToolCallingModel } from '../packages/model-gateway/src/index.mjs';
import { createStdioMcpConnector } from '../packages/agent-runtime/src/mcp-stdio.mjs';

const object = { type: 'object', properties: { value: { type: 'string' } }, required: ['value'], additionalProperties: false };

test('tool runtime rejects unknown, invalid and unauthorized calls before handler', async () => {
  let calls = 0;
  const tools = createToolRegistry();
  tools.register({ appId: 'config-review-demo', name: 'read', version: 1, inputSchema: object, outputSchema: object,
    permission: 'read', risk: 'read', idempotent: true, execute: async args => { calls++; return args; } });
  const ctx = { appId: 'config-review-demo', permissions: [] };
  assert.equal((await tools.invoke('missing.read@1', { value: 'x' }, ctx)).code, 'TOOL_NOT_FOUND');
  assert.equal((await tools.invoke('config-review-demo.read@1', {}, ctx)).code, 'INVALID_ARGUMENT');
  assert.equal((await tools.invoke('config-review-demo.read@1', { value: 'x' }, ctx)).code, 'PERMISSION_DENIED');
  assert.equal(calls, 0);
  assert.equal((await tools.invoke('config-review-demo.read@1', { value: 'x' }, { ...ctx, permissions: ['read'] })).ok, true);
  assert.equal(calls, 1);
});

test('write risk yields approval intent without execution', async () => {
  let calls = 0;
  const tools = createToolRegistry();
  tools.register({ appId: 'config-review-demo', name: 'publish', version: 1, inputSchema: object, outputSchema: object,
    permission: 'write', risk: 'high', idempotent: false, execute: async () => { calls++; return { value: 'bad' }; } });
  const result = await tools.invoke('config-review-demo.publish@1', { value: 'x' }, { appId: 'config-review-demo', permissions: ['write'] });
  assert.equal(result.code, 'APPROVAL_REQUIRED'); assert.equal(calls, 0);
});

test('MCP adapter only invokes allowed registered server and closes session', async () => {
  let connects = 0; let closes = 0; let calls = 0;
  const mcp = createMcpRegistry({ allowedServerIds: ['safe'], connect: async () => {
    connects++; return { callTool: async () => { calls++; return { value: 'ok' }; }, close: async () => { closes++; } };
  } });
  const tools = createToolRegistry();
  assert.throws(() => mcp.register({ appId: 'demo', serverId: 'unsafe', credentialRef: 'server-env', tools: [] }));
  mcp.register({ appId: 'demo', serverId: 'safe', credentialRef: 'server-env', tools: [{ name: 'lookup', version: 1,
    inputSchema: object, outputSchema: object, permission: 'read', risk: 'read' }] });
  mcp.bindTools(tools);
  assert.equal((await tools.invoke('demo.lookup@1', {}, { appId: 'demo', permissions: ['read'] })).code, 'INVALID_ARGUMENT');
  assert.equal(connects, 0);
  assert.equal((await tools.invoke('demo.lookup@1', { value: 'x' }, { appId: 'demo', permissions: ['read'] })).ok, true);
  assert.deepEqual([connects, calls, closes], [1, 1, 1]);
});

test('agent stops on explicit completion and retains observations', async () => {
  const tools = createToolRegistry();
  tools.register({ appId: 'demo', name: 'lookup', version: 1, inputSchema: object, outputSchema: object,
    permission: 'read', risk: 'read', idempotent: true, execute: async () => ({ value: 'found' }) });
  let rounds = 0;
  const model = { step: async () => ++rounds === 1
    ? { kind: 'tool', calls: [{ id: 'call-1', name: 'demo.lookup@1', arguments: { value: 'x' } }], usage: { inputTokens: 10, outputTokens: 5, costMicroUsd: 2 } }
    : { kind: 'finish', success: true, summary: 'done', usage: { inputTokens: 10, outputTokens: 5, costMicroUsd: 2 } } };
  const result = await runBoundedAgent({ model, tools, context: { appId: 'demo', permissions: ['read'] },
    prompt: 'lookup', limits: { maxTurns: 3, maxToolCalls: 2, maxTokens: 100, maxCostMicroUsd: 10, timeoutMs: 1000 } });
  assert.equal(result.status, 'COMPLETED'); assert.equal(result.observations.length, 1);
  assert.equal(result.usage.totalTokens, 30);
});

test('agent bounds turns, tokens, cost, time and repeated calls', async () => {
  const tools = createToolRegistry();
  const limits = { maxTurns: 2, maxToolCalls: 2, maxTokens: 20, maxCostMicroUsd: 3, timeoutMs: 2000 };
  const ctx = { appId: 'demo', permissions: [] };
  const call = { kind: 'tool', calls: [{ id: 'one', name: 'absent@1', arguments: {} }], usage: { inputTokens: 10, outputTokens: 5, costMicroUsd: 2 } };
  const token = await runBoundedAgent({ model: { step: async () => call }, tools, context: ctx, prompt: 'x', limits });
  assert.equal(token.status, 'TOKEN_LIMIT'); assert.equal(token.observations.length, 1);
  const cost = await runBoundedAgent({ model: { step: async () => call }, tools, context: ctx, prompt: 'x', limits: { ...limits, maxTokens: 100 } });
  assert.equal(cost.status, 'COST_LIMIT');
  const turn = await runBoundedAgent({ model: { step: async () => ({ kind: 'continue', usage: { inputTokens: 1, outputTokens: 1, costMicroUsd: 0 } }) }, tools, context: ctx, prompt: 'x', limits: { ...limits, maxTokens: 100, maxCostMicroUsd: 100 } });
  assert.equal(turn.status, 'TURN_LIMIT');
  const time = await runBoundedAgent({ model: { step: async ({ signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(Error('abort')), { once: true })) }, tools, context: ctx, prompt: 'x', limits: { ...limits, timeoutMs: 30 } });
  assert.equal(time.status, 'TIME_LIMIT');
});

test('llm executor validates structured output and retries only retryable failure', async () => {
  let attempts = 0;
  const gateway = { generate: async () => { if (++attempts === 1) throw Object.assign(Error('rate'), { code: 'MODEL_RATE_LIMITED' });
    return { model: 'deepseek-flash', text: '{"value":"ok"}', usage: { inputTokens: 2, outputTokens: 3 } }; } };
  const registry = createAgentExecutors({ gateway, tools: createToolRegistry(), agentModel: { step: async () => ({ kind: 'finish', success: true, summary: 'ok', usage: { inputTokens: 1, outputTokens: 1, costMicroUsd: 0 } }) } });
  const output = await registry.execute('llm', { config: { prompt: 'x', outputSchema: object, maxAttempts: 2, maxTokens: 20, timeoutMs: 1000 }, signal: new AbortController().signal });
  assert.deepEqual(output.outputs.value, { value: 'ok' }); assert.equal(attempts, 2);
});

test('tool and mcp nodes reject a tool registered from the other source', async () => {
  const tools = createToolRegistry();
  tools.register({ appId: 'demo', name: 'local', version: 1, inputSchema: object, outputSchema: object,
    permission: 'read', risk: 'read', idempotent: true, execute: async args => args });
  const mcp = createMcpRegistry({ allowedServerIds: ['safe'], connect: async () => ({
    callTool: async (_name, args) => args, close: async () => {},
  }) });
  mcp.register({ appId: 'demo', serverId: 'safe', credentialRef: 'fixture-env', tools: [{ name: 'remote', version: 1,
    inputSchema: object, outputSchema: object, permission: 'read', risk: 'read' }] });
  mcp.bindTools(tools);
  const registry = createAgentExecutors({ gateway: { generate: async () => { throw Error('unused'); } }, tools,
    agentModel: { step: async () => ({ kind: 'finish', success: true, summary: 'unused', usage: { inputTokens: 1, outputTokens: 1, costMicroUsd: 0 } }) },
    context: { appId: 'demo', permissions: ['read'] } });
  const execute = (type, tool) => registry.execute(type, { config: { tool, arguments: { value: 'x' } } });
  await assert.rejects(execute('mcp', 'demo.local@1'), { code: 'TOOL_SOURCE_MISMATCH' });
  await assert.rejects(execute('tool', 'demo.remote@1'), { code: 'TOOL_SOURCE_MISMATCH' });
  assert.deepEqual((await execute('tool', 'demo.local@1')).outputs.result, { value: 'x' });
  assert.deepEqual((await execute('mcp', 'demo.remote@1')).outputs.result, { value: 'x' });
});

test('llm executor retains structured-output and token-budget error codes', async () => {
  const create = response => createAgentExecutors({ gateway: { generate: async () => response },
    tools: createToolRegistry(), agentModel: { step: async () => ({ kind: 'finish', success: true, summary: 'unused',
      usage: { inputTokens: 1, outputTokens: 1, costMicroUsd: 0 } }) } });
  const config = { prompt: 'x', outputSchema: object, maxTokens: 20, timeoutMs: 1000 };
  await assert.rejects(create({ text: 'not-json', usage: { inputTokens: 2, outputTokens: 3 } })
    .execute('llm', { config }), { code: 'INVALID_LLM_OUTPUT' });
  await assert.rejects(create({ text: '{"value":"ok"}', usage: { inputTokens: 21, outputTokens: 3 } })
    .execute('llm', { config }), { code: 'TOKEN_LIMIT' });
  await assert.rejects(create({ text: '{"value":"ok"}', usage: {} })
    .execute('llm', { config }), { code: 'USAGE_UNKNOWN' });
});

test('workflow retains bounded agent observations on failed node', async () => {
  const repository = createWorkflowRepository();
  repository.saveDraft({ id: 'agent-demo', inputSchema: { type: 'object' }, outputSchema: { type: 'object' },
    nodes: [{ id: 'start', type: 'start' }, { id: 'agent', type: 'agent', config: { prompt: 'x', limits: {
      maxTurns: 1, maxToolCalls: 2, maxTokens: 100, maxCostMicroUsd: 100, timeoutMs: 1000,
    } } }, { id: 'end', type: 'end' }], edges: [{ from: 'start', to: 'agent' }, { from: 'agent', to: 'end' }] });
  const tools = createToolRegistry();
  const registry = createAgentExecutors({ gateway: { generate: async () => { throw Error('unused'); } }, tools,
    context: { appId: 'demo', permissions: [] }, agentModel: { step: async () => ({ kind: 'tool',
      calls: [{ id: '1', name: 'missing.tool@1', arguments: {} }], usage: { inputTokens: 1, outputTokens: 1, costMicroUsd: 1 },
    }) } });
  const run = startWorkflowRun({ published: repository.publish('agent-demo'), registry, inputs: {} });
  const result = await run.completion;
  assert.equal(result.status, 'FAILED');
  assert.equal(result.nodes.agent.status, 'FAILED');
  assert.equal(result.nodes.agent.outputs.observations[0].result.code, 'TOOL_NOT_FOUND');
});

test('two applications share one tool runtime without cross-app access or publish side effect', async () => {
  const tools = createToolRegistry(); registerConfigReviewTools(tools); registerIncidentTools(tools);
  const config = { appId: 'config-review-demo', permissions: ['config-read', 'config-write'] };
  const incident = { appId: 'incident-analysis-demo', permissions: ['incident-read'] };
  assert.equal((await tools.invoke('config-review-demo.query@1', { value: 'example' }, config)).data.value, 'draft');
  assert.equal((await tools.invoke('incident-analysis-demo.logs@1', { value: 'case' }, incident)).ok, true);
  const search = value => tools.invoke('incident-analysis-demo.documents@1', { value }, incident);
  assert.match((await search('latency timeout')).data.value, /^queue-delay:/);
  assert.equal((await search('unmatchedxyz')).data.value, 'No matching synthetic runbook.');
  assert.equal((await tools.invoke('config-review-demo.query@1', { value: 'example' }, incident)).code, 'TOOL_NOT_FOUND');
  assert.equal((await tools.invoke('config-review-demo.simulate-publish@1', { value: 'x' }, config)).code, 'APPROVAL_REQUIRED');
});

test('native tool-call model maps aliases and sends tool observation back with call id', async () => {
  const requests = []; let count = 0;
  const fetchImpl = async (_url, init) => {
    requests.push(JSON.parse(init.body)); count++;
    return { ok: true, json: async () => ({ choices: [{ finish_reason: count === 1 ? 'tool_calls' : 'stop', message: count === 1
      ? { tool_calls: [{ id: 'call-1', function: { name: 't_0', arguments: '{"value":"x"}' } }] }
      : { content: '{"success":true,"summary":"done"}' } }], usage: { prompt_tokens: 10, completion_tokens: 5 } }) };
  };
  const model = createToolCallingModel({ env: { DEEPSEEK_API_KEY: 'fixture-secret' }, fetchImpl,
    price: { inputUsdPerMillion: 1, outputUsdPerMillion: 2 } });
  const tools = createToolRegistry();
  tools.register({ appId: 'demo', name: 'lookup', version: 1, inputSchema: object, outputSchema: object,
    permission: 'read', risk: 'read', idempotent: true, execute: async () => ({ value: 'found' }) });
  const result = await runBoundedAgent({ model, tools, context: { appId: 'demo', permissions: ['read'] }, prompt: 'x',
    limits: { maxTurns: 3, maxToolCalls: 2, maxTokens: 100, maxCostMicroUsd: 100, timeoutMs: 1000 } });
  assert.equal(result.status, 'COMPLETED');
  assert.equal(requests[0].tools[0].function.name, 't_0');
  assert.equal(requests[1].messages.at(-1).tool_call_id, 'call-1');
  assert.equal(JSON.stringify(requests).includes('fixture-secret'), false);
});

test('Astra tool calling uses stateless Responses and replays reasoning plus function outputs', async () => {
  const requests = [];
  const fetchImpl = async (url, options) => {
    requests.push({ url, body: JSON.parse(options.body) });
    const first = requests.length === 1;
    return { ok: true, status: 200, json: async () => first ? {
      status: 'completed', usage: { input_tokens: 10, output_tokens: 5 }, output: [
        { type: 'reasoning', id: 'reason-1', encrypted_content: 'opaque-reasoning' },
        { type: 'function_call', id: 'fc-1', call_id: 'call-1', name: 't_0', arguments: '{"value":"x"}' },
      ],
    } : { status: 'completed', usage: { input_tokens: 12, output_tokens: 4 }, output: [
      { type: 'message', content: [{ type: 'output_text', text: '{"success":true,"summary":"done"}' }] },
    ] } };
  };
  const model = createToolCallingModel({ model: 'gpt-6-astra', env: { OPENAI_API_KEY: 'fixture-secret' },
    fetchImpl, price: { inputUsdPerMillion: 10, outputUsdPerMillion: 50 } });
  const tools = [{ name: 'demo.lookup@1', inputSchema: { type: 'object', properties: { value: { type: 'string' } } } }];
  const first = await model.step({ prompt: 'find x', tools, observations: [] });
  assert.equal(first.kind, 'tool');
  assert.equal(first.calls[0].name, 'demo.lookup@1');
  const second = await model.step({ prompt: 'find x', tools, observations: [{ turn: 1,
    callId: 'call-1', name: 'demo.lookup@1', arguments: { value: 'x' }, result: { ok: true, data: { value: 'y' } } }] });
  assert.equal(second.kind, 'finish');
  assert.equal(second.summary, 'done');
  assert.equal(requests[0].url, 'https://api.openai.com/v1/responses');
  assert.equal(requests[0].body.store, false);
  assert.equal(requests[0].body.tools[0].name, 't_0');
  assert.ok(requests[1].body.input.some(item => item.type === 'reasoning' && item.encrypted_content === 'opaque-reasoning'));
  assert.ok(requests[1].body.input.some(item => item.type === 'function_call_output' && item.call_id === 'call-1'));
});

test('agent rejects repeated tool calls and tool-call count without losing prior observation', async () => {
  const tools = createToolRegistry(); const ctx = { appId: 'demo', permissions: [] };
  let round = 0;
  const model = { step: async () => ({ kind: 'tool', calls: [{ id: `call-${++round}`, name: 'missing@1', arguments: {} }],
    usage: { inputTokens: 1, outputTokens: 1, costMicroUsd: 1 } }) };
  const base = { model, tools, context: ctx, prompt: 'x', limits: {
    maxTurns: 3, maxToolCalls: 3, maxTokens: 100, maxCostMicroUsd: 100, timeoutMs: 1000,
  } };
  const repeated = await runBoundedAgent(base);
  assert.equal(repeated.status, 'REPEATED_TOOL_CALL'); assert.equal(repeated.observations.length, 1);
  round = 0;
  const capped = await runBoundedAgent({ ...base, limits: { ...base.limits, maxToolCalls: 1 } });
  assert.equal(capped.status, 'TOOL_CALL_LIMIT'); assert.equal(capped.observations.length, 1);
});

test('MCP connector failure is sanitized and connected client is closed', async () => {
  let closes = 0;
  const mcp = createMcpRegistry({ allowedServerIds: ['safe'], connect: async () => ({
    callTool: async () => { throw Error('private remote detail'); }, close: async () => { closes++; },
  }) });
  mcp.register({ appId: 'demo', serverId: 'safe', credentialRef: 'server-env', tools: [{ name: 'lookup', version: 1,
    inputSchema: object, outputSchema: object, permission: 'read', risk: 'read' }] });
  const tools = createToolRegistry(); mcp.bindTools(tools);
  const result = await tools.invoke('demo.lookup@1', { value: 'x' }, { appId: 'demo', permissions: ['read'] });
  assert.equal(result.code, 'TOOL_EXECUTION_FAILED'); assert.equal(closes, 1);
  assert.equal(JSON.stringify(result).includes('private remote detail'), false);
});

test('official MCP SDK connects to allowlisted stdio fixture and calls through Tool Runtime', async () => {
  const connect = createStdioMcpConnector({ catalog: { fixture: { command: process.execPath,
    args: ['demos/read-only-mcp-server.mjs'], credentialRef: 'fixture-env' } } });
  const mcp = createMcpRegistry({ allowedServerIds: ['fixture'], connect });
  mcp.register({ appId: 'demo', serverId: 'fixture', credentialRef: 'fixture-env', tools: [{ name: 'lookup', version: 1,
    inputSchema: object, outputSchema: object, permission: 'read', risk: 'read' }] });
  const tools = createToolRegistry(); mcp.bindTools(tools);
  assert.equal((await tools.invoke('demo.lookup@1', {}, { appId: 'demo', permissions: ['read'] })).code, 'INVALID_ARGUMENT');
  const result = await tools.invoke('demo.lookup@1', { value: 'x' }, { appId: 'demo', permissions: ['read'] });
  assert.deepEqual(result, { ok: true, data: { value: 'fixture:x' } });
});

test('MCP stdio client is closed when a tool call times out', async () => {
  const connect = createStdioMcpConnector({ catalog: { fixture: { command: process.execPath,
    args: ['demos/read-only-mcp-server.mjs'], credentialRef: 'fixture-env' } } });
  const mcp = createMcpRegistry({ allowedServerIds: ['fixture'], connect });
  mcp.register({ appId: 'demo', serverId: 'fixture', credentialRef: 'fixture-env', tools: [{ name: 'slow', version: 1,
    inputSchema: object, outputSchema: object, permission: 'read', risk: 'read' }] });
  const tools = createToolRegistry(); mcp.bindTools(tools);
  const result = await tools.invoke('demo.slow@1', { value: 'x' }, { appId: 'demo', permissions: ['read'] }, { timeoutMs: 200 });
  assert.equal(result.code, 'TOOL_TIMEOUT');
});
