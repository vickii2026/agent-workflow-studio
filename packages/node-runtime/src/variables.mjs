import { RuntimeError } from './registry.mjs';

export function resolveConfig(value, context) {
  if (Array.isArray(value)) return value.map(item => resolveConfig(item, context));
  if (value === null || typeof value !== 'object') return value;
  if (Object.hasOwn(value, '$template')) {
    if (Object.keys(value).length !== 1 || !Array.isArray(value.$template)) throw new RuntimeError('TEMPLATE_INVALID');
    const text = value.$template.map(part => {
      const resolved = resolveConfig(part, context);
      return typeof resolved === 'string' ? resolved : JSON.stringify(resolved);
    }).join('');
    if (text.length > 32_000) throw new RuntimeError('TEMPLATE_TOO_LARGE');
    return text;
  }
  if (Object.hasOwn(value, '$ref')) {
    const parts = value.$ref.split('.');
    let result;
    if (parts[0] === 'inputs' && parts.length === 2 && Object.hasOwn(context.inputs, parts[1])) result = context.inputs[parts[1]];
    else if (parts[0] === 'nodes' && parts[2] === 'outputs' && parts.length >= 4
      && parts.length <= 9 && Object.hasOwn(context.nodes, parts[1])
      && context.nodes[parts[1]].status === 'COMPLETED') {
      result = context.nodes[parts[1]].outputs;
      for (const key of parts.slice(3)) {
        if (result === null || typeof result !== 'object' || !Object.hasOwn(result, key)) {
          result = undefined; break;
        }
        result = result[key];
      }
    }
    else if (parts[0] === 'run' && parts.length === 2 && ['id', 'versionId'].includes(parts[1])) result = context.run[parts[1]];
    else if (parts[0] === 'run' && parts[1] === 'metadata' && parts.length === 3
      && Object.hasOwn(context.run.metadata, parts[2])) result = context.run.metadata[parts[2]];
    if (result === undefined) throw new RuntimeError('VARIABLE_UNAVAILABLE');
    return structuredClone(result);
  }
  return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, resolveConfig(child, context)]));
}
