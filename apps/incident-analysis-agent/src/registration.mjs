const schema = { type: 'object', properties: { symptom: { type: 'string' } }, required: ['symptom'], additionalProperties: false };

export const manifest = {
  appId: 'incident-analysis-demo', inputSchema: schema, outputSchema: { type: 'object' },
  workflow: { id: 'incident-analysis-flow', inputSchema: schema, outputSchema: { type: 'object' },
    nodes: [
      { id: 'start', type: 'start' },
      { id: 'search', type: 'agent', config: { prompt: { $ref: 'inputs.symptom' },
        allowedTools: ['incident-analysis-demo.logs@1', 'incident-analysis-demo.documents@1'],
        limits: { maxTurns: 3, maxToolCalls: 2, maxTokens: 4000, maxCostMicroUsd: 5000, timeoutMs: 30000 } } },
      { id: 'report', type: 'transform', config: { value: { $ref: 'nodes.search.outputs.summary' } } },
      { id: 'end', type: 'end' },
    ],
    edges: [{ from: 'start', to: 'search' }, { from: 'search', to: 'report' }, { from: 'report', to: 'end' }],
  },
};

export const toolProvider = { listTools: () => [], execute: async () => ({ ok: false, code: 'NOT_IMPLEMENTED' }) };
export const policyAdapter = {
  authorize: async () => ({ allowed: false, code: 'NOT_IMPLEMENTED' }),
  requiresApproval: () => false,
  reconcile: async () => ({ status: 'UNKNOWN' }),
};
