const schema = { type: 'object', properties: { request: { type: 'string' } }, required: ['request'], additionalProperties: false };

export const manifest = {
  appId: 'config-review-demo', inputSchema: schema, outputSchema: { type: 'object' },
  workflow: { id: 'config-review-flow', inputSchema: schema, outputSchema: { type: 'object' },
    nodes: [
      { id: 'start', type: 'start' },
      { id: 'candidate', type: 'llm', config: { prompt: { $ref: 'inputs.request' },
        systemPrompt: 'Return only JSON: {"value":"short configuration key"}.',
        outputSchema: { type: 'object', properties: { value: { type: 'string' } }, required: ['value'], additionalProperties: false },
        maxTokens: 4000, timeoutMs: 30000 } },
      { id: 'check', type: 'tool', config: { tool: 'config-review-demo.query@1',
        arguments: { value: { $ref: 'nodes.candidate.outputs.value' } } } },
      { id: 'end', type: 'end' },
    ],
    edges: [{ from: 'start', to: 'candidate' }, { from: 'candidate', to: 'check' }, { from: 'check', to: 'end' }],
  },
};

export const toolProvider = { listTools: () => [], execute: async () => ({ ok: false, code: 'NOT_IMPLEMENTED' }) };
export const policyAdapter = {
  authorize: async () => ({ allowed: false, code: 'NOT_IMPLEMENTED' }),
  requiresApproval: () => true,
  reconcile: async () => ({ status: 'UNKNOWN' }),
};
