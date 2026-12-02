const query = { type: 'object', properties: { value: { type: 'string' } }, required: ['value'], additionalProperties: false };
export function registerIncidentTools(registry) {
  for (const name of ['logs', 'documents', 'tickets']) {
    registry.register({ appId: 'incident-analysis-demo', name, version: 1, inputSchema: query, outputSchema: query,
      permission: 'incident-read', risk: 'read', idempotent: true,
      execute: async ({ value }) => ({ value: `${name}: synthetic result for ${value}` }) });
  }
}
