const text = { type: 'object', properties: { value: { type: 'string' } }, required: ['value'], additionalProperties: false };
const baseline = new Map([['example', 'draft']]);

export function registerConfigReviewTools(registry) {
  const common = { appId: 'config-review-demo', version: 1, inputSchema: text, outputSchema: text };
  registry.register({ ...common, name: 'query', permission: 'config-read', risk: 'read', idempotent: true,
    execute: async ({ value }) => ({ value: baseline.get(value) ?? 'not-found' }) });
  registry.register({ ...common, name: 'search', permission: 'config-read', risk: 'read', idempotent: true,
    execute: async ({ value }) => ({ value: [...baseline.keys()].filter(key => key.includes(value)).join(',') }) });
  registry.register({ ...common, name: 'diff', permission: 'config-read', risk: 'read', idempotent: true,
    execute: async ({ value }) => ({ value: value === baseline.get('example') ? 'unchanged' : 'changed' }) });
  registry.register({ ...common, name: 'simulate-publish', permission: 'config-write', risk: 'high', idempotent: false,
    execute: async () => { throw Error('no publish handler in public demo'); } });
}
