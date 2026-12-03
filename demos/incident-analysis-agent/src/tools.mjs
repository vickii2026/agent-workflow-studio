import { BM25Retriever } from '@langchain/community/retrievers/bm25';
import { Document } from '@langchain/core/documents';

const query = { type: 'object', properties: { value: { type: 'string' } }, required: ['value'], additionalProperties: false };
export function registerIncidentTools(registry) {
  for (const name of ['logs', 'documents', 'tickets']) {
    registry.register({ appId: 'incident-analysis-demo', name, version: 1, inputSchema: query, outputSchema: query,
      permission: 'incident-read', risk: 'read', idempotent: true,
      execute: async ({ value }, context) => {
        if (name !== 'documents') return { value: `${name}: synthetic result for ${value}` };
        const [doc] = await runbooks.invoke(value, { signal: context.signal });
        return { value: doc?.metadata.bm25Score > 0 ? `${doc.metadata.id}: ${doc.pageContent}` : 'No matching synthetic runbook.' };
      } });
  }
}
const runbooks = BM25Retriever.fromDocuments([
  new Document({ pageContent: 'latency timeout queue: inspect queue depth before changing capacity.', metadata: { id: 'queue-delay' } }),
  new Document({ pageContent: 'release rollback deployment: compare versions and verify the error timeline.', metadata: { id: 'release-check' } }),
  new Document({ pageContent: 'auth permission role: check scope before requesting access.', metadata: { id: 'role-check' } }),
], { k: 1, includeScore: true });
