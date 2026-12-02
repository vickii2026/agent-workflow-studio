import { checkJsonSchema, clone, fail, freeze, hash, identifier, isJsonValue, record, validRunPolicy, WorkflowError } from './common.mjs';
import { compileGraph } from './graph.mjs';
import { checkSubflows } from './subflows.mjs';
import { checkVariables } from './variables.mjs';

export function compileWorkflow(source, { resolveSubflow } = {}) {
  if (!record(source) || !identifier.test(source.id ?? '') || !Array.isArray(source.nodes)
    || !Array.isArray(source.edges) || source.nodes.length > 256 || source.edges.length > 1024) fail('INVALID_WORKFLOW');
  if (!isJsonValue(source)) fail('INVALID_WORKFLOW');
  let workflow;
  try { workflow = clone(source); if (JSON.stringify(workflow).length > 512_000) fail('INVALID_WORKFLOW'); }
  catch (error) { if (error instanceof WorkflowError) throw error; fail('INVALID_WORKFLOW'); }
  checkJsonSchema(workflow.inputSchema);
  checkJsonSchema(workflow.outputSchema);
  if (workflow.runPolicy !== undefined && !validRunPolicy(workflow.runPolicy)) fail('INVALID_RUN_POLICY');
  if (workflow.contractMode !== undefined && workflow.contractMode !== 'strict') fail('INVALID_CONTRACT_MODE');
  if (workflow.contractMode === 'strict') {
    for (const node of workflow.nodes) {
      if (!node.outputSchema || node.outputSchema.type !== 'object'
        || (!['start', 'end'].includes(node.type) && (!node.configSchema || node.configSchema.type !== 'object'))) {
        fail('NODE_CONTRACT_REQUIRED', { nodeId: node.id });
      }
    }
  }
  const { nodes, dependencies, order: topology, layers } = compileGraph(workflow);
  const ordered = workflow.runPolicy?.mode === 'ordered';
  const order = ordered ? [...nodes.keys()] : topology;
  if (ordered) {
    const seen = new Set();
    for (const id of order) {
      if ([...dependencies.get(id)].some(dep => !seen.has(dep))) fail('INVALID_DECLARATION_ORDER', { nodeId: id });
      seen.add(id);
    }
  }
  checkSubflows(workflow, resolveSubflow);
  checkVariables(workflow, nodes, dependencies, order);
  return freeze({ workflowId: workflow.id, workflow, order, layers,
    dependencies: Object.fromEntries([...dependencies].map(([id, deps]) => [id, [...deps].sort()])),
    contentHash: hash(workflow) });
}
