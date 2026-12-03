const runnable = {
  id: 'read-only-review-demo',
  inputSchema: { type: 'object', properties: { request: { type: 'string' } }, required: ['request'], additionalProperties: false },
  outputSchema: { type: 'object' },
  nodes: [
    { id: 'start', type: 'start' },
    { id: 'normalize', type: 'transform', config: { value: { $ref: 'inputs.request' } } },
    { id: 'inspect', type: 'transform', config: { value: 'synthetic-review' } },
    { id: 'summarize', type: 'transform', config: { value: 'ready' } },
    { id: 'end', type: 'end' },
  ],
  edges: [
    { from: 'start', to: 'normalize' }, { from: 'normalize', to: 'inspect' },
    { from: 'inspect', to: 'summarize' }, { from: 'summarize', to: 'end' },
  ],
};

const inputSchema = runnable.inputSchema;
const editorial = { id: 'editorial-plan', name: '内容提纲分解与汇总', inputSchema, outputSchema: { type: 'object' },
  runPolicy: { mode: 'ordered', maxDurationMs: 120_000, maxTokens: 8000 },
  nodes: [{ id: 'start', type: 'start' }, { id: 'sections', type: 'plan', name: '规划并撰写独立段落',
    config: { prompt: { $ref: 'inputs.request' }, maxItems: 4, concurrency: 2, maxTokens: 8000 } },
  { id: 'end', type: 'end' }], edges: [{ from: 'start', to: 'sections' }, { from: 'sections', to: 'end' }] };
const agentLimits = { maxTurns: 3, maxToolCalls: 2, maxTokens: 4000,
  maxCostMicroUsd: 5000, timeoutMs: 30000 };
const toolMcp = {
  id: 'tool-mcp-demo', inputSchema, outputSchema: { type: 'object' },
  nodes: [
    { id: 'start', type: 'start' },
    { id: 'echo', type: 'tool', config: { tool: 'demo-lab.echo@1', arguments: { value: { $ref: 'inputs.request' } } } },
    { id: 'lookup', type: 'mcp', config: { tool: 'demo-lab.lookup@1', arguments: { value: { $ref: 'inputs.request' } } } },
    { id: 'join', type: 'transform', config: { value: {
      echo: { $ref: 'nodes.echo.outputs.result' }, lookup: { $ref: 'nodes.lookup.outputs.result' },
    } } }, { id: 'end', type: 'end' },
  ],
  edges: [{ from: 'start', to: 'echo' }, { from: 'start', to: 'lookup' },
    { from: 'echo', to: 'join' }, { from: 'lookup', to: 'join' }, { from: 'join', to: 'end' }],
};
const multiAgent = {
  id: 'multi-agent-demo', inputSchema, outputSchema: { type: 'object' },
  nodes: [
    { id: 'start', type: 'start' },
    { id: 'researcher', type: 'agent', config: { prompt: { $ref: 'inputs.request' },
      allowedTools: ['demo-lab.echo@1'], limits: agentLimits } },
    { id: 'reviewer', type: 'agent', config: { prompt: { $ref: 'inputs.request' },
      allowedTools: ['demo-lab.lookup@1'], limits: agentLimits } },
    { id: 'merge', type: 'transform', config: { value: {
      researcher: { $ref: 'nodes.researcher.outputs.summary' },
      reviewer: { $ref: 'nodes.reviewer.outputs.summary' },
    } } }, { id: 'end', type: 'end' },
  ],
  edges: [{ from: 'start', to: 'researcher' }, { from: 'start', to: 'reviewer' },
    { from: 'researcher', to: 'merge' }, { from: 'reviewer', to: 'merge' }, { from: 'merge', to: 'end' }],
};
const approvalEffect = {
  id: 'approval-effect-demo',
  inputSchema: { type: 'object', properties: { target: { type: 'string' }, operationId: { type: 'string' } },
    required: ['target', 'operationId'], additionalProperties: false },
  outputSchema: { type: 'object' },
  nodes: [
    { id: 'start', type: 'start' },
    { id: 'review', type: 'approval', config: { reviewerId: 'operator', target: { $ref: 'inputs.target' },
      candidate: { value: 'approved-demo' }, baselineVersion: 0, ttlMs: 60_000 } },
    { id: 'apply', type: 'effect', config: { approvalNodeId: 'review', operationId: { $ref: 'inputs.operationId' },
      target: { $ref: 'inputs.target' }, candidate: { value: 'approved-demo' }, baselineVersion: 0 } },
    { id: 'end', type: 'end' },
  ],
  edges: [{ from: 'start', to: 'review' }, { from: 'review', to: 'apply' }, { from: 'apply', to: 'end' }],
};

const subflowFor = toolVersion => ( { id: 'subflow-demo', inputSchema, outputSchema: { type: 'object' },
    nodes: [{ id: 'start', type: 'start' }, { id: 'child', type: 'subflow',
      config: { workflowVersionId: toolVersion } }, { id: 'end', type: 'end' }],
    edges: [{ from: 'start', to: 'child' }, { from: 'child', to: 'end' }] });

export { runnable, editorial, toolMcp, multiAgent, approvalEffect, subflowFor };
