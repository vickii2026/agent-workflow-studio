import { canonical, checkJsonSchema, fail, identifier, record } from './common.mjs';
import { compileWorkflow } from './compiler.mjs';

export function validateIntegration({ manifest, toolProvider, policyAdapter }, { resolveSubflow } = {}) {
  if (!record(manifest) || !identifier.test(manifest.appId ?? '') || !record(manifest.workflow)
    || !record(manifest.inputSchema) || !record(manifest.outputSchema)) fail('INVALID_MANIFEST');
  checkJsonSchema(manifest.inputSchema);
  checkJsonSchema(manifest.outputSchema);
  if (JSON.stringify(canonical(manifest.inputSchema)) !== JSON.stringify(canonical(manifest.workflow.inputSchema))
    || JSON.stringify(canonical(manifest.outputSchema)) !== JSON.stringify(canonical(manifest.workflow.outputSchema))) {
    fail('MANIFEST_SCHEMA_MISMATCH');
  }
  if (!record(toolProvider) || typeof toolProvider.listTools !== 'function'
    || typeof toolProvider.execute !== 'function') fail('INVALID_TOOL_PROVIDER');
  if (!record(policyAdapter) || typeof policyAdapter.authorize !== 'function'
    || typeof policyAdapter.requiresApproval !== 'function'
    || typeof policyAdapter.reconcile !== 'function') fail('INVALID_POLICY_ADAPTER');
  compileWorkflow(manifest.workflow, { resolveSubflow });
  return true;
}
