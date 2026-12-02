import { fail, identifier, record } from './common.mjs';

function eachRef(value, visit) {
  if (Array.isArray(value)) { for (const item of value) eachRef(item, visit); return; }
  if (!record(value)) return;
  if (Object.hasOwn(value, '$template')) {
    const parts = value.$template;
    if (Object.keys(value).length !== 1 || !Array.isArray(parts) || !parts.length || parts.length > 64
      || parts.some(part => typeof part !== 'string' && (!record(part) || Object.keys(part).length !== 1
        || typeof part.$ref !== 'string'))
      || parts.filter(part => typeof part === 'string').join('').length > 32_000) fail('INVALID_TEMPLATE');
    for (const part of parts) eachRef(part, visit);
    return;
  }
  if (Object.hasOwn(value, '$ref')) {
    if (Object.keys(value).length !== 1 || typeof value.$ref !== 'string') fail('INVALID_VARIABLE');
    visit(value.$ref);
    return;
  }
  for (const child of Object.values(value)) eachRef(child, visit);
}

export function checkVariables(workflow, nodes, dependencies, order) {
  const ancestors = new Map();
  for (const id of order) {
    const set = new Set();
    for (const dep of dependencies.get(id)) {
      set.add(dep);
      for (const ancestor of ancestors.get(dep) ?? []) set.add(ancestor);
    }
    ancestors.set(id, set);
    eachRef(nodes.get(id).config, ref => {
      const parts = ref.split('.');
      if (parts[0] === 'inputs' && parts.length === 2) {
        if (!Object.hasOwn(workflow.inputSchema.properties ?? {}, parts[1])) fail('VARIABLE_NOT_FOUND', { nodeId: id });
      } else if (parts[0] === 'nodes' && parts[2] === 'outputs' && parts.length >= 4
        && parts.length <= 9 && parts.slice(3).every(part => /^[A-Za-z_][A-Za-z0-9_]*$/.test(part))) {
        if (!ancestors.get(id).has(parts[1])) fail('VARIABLE_NOT_AVAILABLE', { nodeId: id });
        let schema = nodes.get(parts[1]).outputSchema;
        for (const part of parts.slice(3)) {
          if (schema?.properties && !Object.hasOwn(schema.properties, part)) fail('VARIABLE_NOT_FOUND', { nodeId: id });
          schema = schema?.properties?.[part];
        }
      } else if (parts[0] === 'run' && ((parts.length === 2 && ['id', 'versionId'].includes(parts[1]))
        || (parts.length === 3 && parts[1] === 'metadata' && identifier.test(parts[2])))) {
        // Run metadata is supplied by the host, not by the workflow definition.
      } else fail('INVALID_VARIABLE', { nodeId: id });
    });
  }
}
