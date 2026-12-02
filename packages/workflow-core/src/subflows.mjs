import { fail, record } from './common.mjs';

export function checkSubflows(workflow, resolveSubflow, stack = new Set()) {
  if (stack.has(workflow.id)) fail('RECURSIVE_SUBFLOW');
  if (stack.size >= 16) fail('SUBFLOW_DEPTH_EXCEEDED');
  const next = new Set(stack).add(workflow.id);
  for (const item of workflow.nodes ?? []) {
    if (item.type !== 'subflow') continue;
    const versionId = item.config?.workflowVersionId;
    const match = typeof versionId === 'string' ? /^([a-z][a-z0-9-]{0,63}):v[1-9][0-9]*$/.exec(versionId) : null;
    if (!match) fail('SUBFLOW_VERSION_REQUIRED', { nodeId: item.id });
    if (next.has(match[1])) fail('RECURSIVE_SUBFLOW', { nodeId: item.id });
    const nested = typeof resolveSubflow === 'function' ? resolveSubflow(versionId) : null;
    if (!record(nested) || nested.workflowVersionId !== versionId || nested.workflow?.id !== match[1]) {
      fail('SUBFLOW_NOT_FOUND', { nodeId: item.id });
    }
    checkSubflows(nested.workflow, resolveSubflow, next);
  }
}
