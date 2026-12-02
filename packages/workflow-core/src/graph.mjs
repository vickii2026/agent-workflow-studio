import { checkJsonSchema, fail, identifier, record, types, validPolicy } from './common.mjs';

export function compileGraph(workflow) {
  const nodes = new Map();
  for (const item of workflow.nodes) {
    if (!record(item) || !identifier.test(item.id ?? '')) fail('INVALID_NODE', { nodeId: item?.id });
    if (nodes.has(item.id)) fail('DUPLICATE_NODE', { nodeId: item.id });
    if (!types.has(item.type)) fail('UNKNOWN_NODE_TYPE', { nodeId: item.id });
    if (item.name !== undefined && (typeof item.name !== 'string' || !item.name.trim() || item.name.length > 80)) fail('INVALID_NODE', { nodeId: item.id });
    if (item.description !== undefined && (typeof item.description !== 'string' || item.description.length > 240)) fail('INVALID_NODE', { nodeId: item.id });
    if (item.config !== undefined && !record(item.config)) fail('INVALID_NODE', { nodeId: item.id });
    if (item.policy !== undefined && !validPolicy(item.policy)) fail('INVALID_NODE_POLICY', { nodeId: item.id });
    if (item.dependsOn !== undefined && !Array.isArray(item.dependsOn)) fail('INVALID_NODE', { nodeId: item.id });
    if (item.configSchema !== undefined) checkJsonSchema(item.configSchema);
    if (item.outputSchema !== undefined) checkJsonSchema(item.outputSchema);
    nodes.set(item.id, item);
  }
  const starts = workflow.nodes.filter(item => item.type === 'start');
  if (starts.length !== 1) fail('START_NODE_REQUIRED');
  if (!workflow.nodes.some(item => item.type === 'end')) fail('END_NODE_REQUIRED');
  const incoming = new Map([...nodes.keys()].map(id => [id, new Set()]));
  const outgoing = new Map([...nodes.keys()].map(id => [id, new Set()]));
  const dependencies = new Map([...nodes.keys()].map(id => [id, new Set()]));
  const edgeKeys = new Set();
  for (const [edgeIndex, edge] of workflow.edges.entries()) {
    if (!record(edge) || !nodes.has(edge.from) || !nodes.has(edge.to)) fail('EDGE_ENDPOINT_NOT_FOUND', { edgeIndex });
    const key = JSON.stringify([edge.from, edge.to, edge.when ?? null]);
    if (edgeKeys.has(key)) fail('DUPLICATE_EDGE', { edgeIndex });
    edgeKeys.add(key);
    const conditional = nodes.get(edge.from).type === 'condition';
    if (conditional !== (typeof edge.when === 'string' && edge.when.length > 0)) fail('CONDITION_EDGE_REQUIRED', { edgeIndex });
    outgoing.get(edge.from).add(edge.to);
    incoming.get(edge.to).add(edge.from);
    dependencies.get(edge.to).add(edge.from);
  }
  for (const item of workflow.nodes) {
    if (item.type === 'condition' && outgoing.get(item.id).size === 0) fail('CONDITION_EDGE_REQUIRED', { nodeId: item.id });
    if (item.type === 'end' && outgoing.get(item.id).size) fail('INVALID_END_NODE', { nodeId: item.id });
    for (const dep of item.dependsOn ?? []) {
      if (!nodes.has(dep)) fail('DEPENDENCY_NOT_FOUND', { nodeId: item.id });
      dependencies.get(item.id).add(dep);
    }
  }
  const remaining = new Map([...dependencies].map(([id, deps]) => [id, deps.size]));
  const layers = [];
  let ready = [...nodes.keys()].filter(id => remaining.get(id) === 0).sort();
  while (ready.length) {
    layers.push(ready);
    const next = new Set();
    for (const id of ready) {
      for (const [child, deps] of dependencies) {
        if (deps.has(id) && remaining.set(child, remaining.get(child) - 1).get(child) === 0) next.add(child);
      }
    }
    ready = [...next].sort();
  }
  const order = layers.flat();
  if (order.length !== nodes.size) fail('CYCLE_DETECTED', { nodeId: [...nodes.keys()].find(id => !order.includes(id)) });
  const reachable = new Set([starts[0].id]);
  for (const id of order) if (reachable.has(id)) for (const child of outgoing.get(id)) reachable.add(child);
  if (reachable.size !== nodes.size) fail('UNREACHABLE_NODE', { nodeId: [...nodes.keys()].find(id => !reachable.has(id)) });
  const reachesEnd = new Set(workflow.nodes.filter(item => item.type === 'end').map(item => item.id));
  for (const id of [...order].reverse()) {
    if (reachesEnd.has(id)) for (const parent of incoming.get(id)) reachesEnd.add(parent);
  }
  if (reachesEnd.size !== nodes.size) fail('NO_END_PATH', { nodeId: [...nodes.keys()].find(id => !reachesEnd.has(id)) });
  return { nodes, dependencies, order, layers };
}
