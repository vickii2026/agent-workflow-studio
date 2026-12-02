import { createHash } from 'node:crypto';
import Ajv from 'ajv';

export const types = new Set(['start', 'end', 'llm', 'agent', 'plan', 'tool', 'mcp', 'condition', 'transform', 'approval', 'effect', 'subflow', 'artifact', 'image']);
export const identifier = /^[a-z][a-z0-9-]{0,63}$/;
const ajv = new Ajv({ strict: true, allErrors: true });
export const validPolicy = ajv.compile({ type: 'object', additionalProperties: false, properties: {
  retry: { type: 'object', additionalProperties: false, required: ['maxAttempts'], properties: {
    maxAttempts: { type: 'integer', minimum: 1, maximum: 5 },
    backoffMs: { type: 'integer', minimum: 0, maximum: 60_000 },
  } },
  timeoutMs: { type: 'integer', minimum: 1, maximum: 300_000 },
  budget: { type: 'object', additionalProperties: false, properties: {
    maxTokens: { type: 'integer', minimum: 1, maximum: 1_000_000 },
    maxCostMicroUsd: { type: 'integer', minimum: 1, maximum: 1_000_000_000 },
  } },
} });
export const validRunPolicy = ajv.compile({ type: 'object', additionalProperties: false, properties: {
  mode: { enum: ['dag', 'ordered'] },
  maxConcurrency: { type: 'integer', minimum: 1, maximum: 32 },
  maxDurationMs: { type: 'integer', minimum: 1, maximum: 3_600_000 },
  maxTokens: { type: 'integer', minimum: 1, maximum: 1_000_000 },
} });

export class WorkflowError extends Error {
  constructor(code, location = null) { super(code); this.code = code; this.location = location; }
}
export const fail = (code, location) => { throw new WorkflowError(code, location); };
export const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
export const clone = value => structuredClone(value);
export function isJsonValue(value, stack = new Set(), depth = 0) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value !== 'object' || depth > 64 || stack.has(value)) return false;
  if (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype
    && Object.getPrototypeOf(value) !== null) return false;
  const keys = Reflect.ownKeys(value);
  if (keys.some(key => {
    if (Array.isArray(value) && key === 'length') return false;
    if (Array.isArray(value) && (typeof key !== 'string' || !/^(0|[1-9][0-9]*)$/.test(key)
      || Number(key) >= value.length)) return true;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return typeof key !== 'string' || !descriptor?.enumerable || !Object.hasOwn(descriptor, 'value');
  })) return false;
  if (Array.isArray(value) && Array.from({ length: value.length }, (_, i) => i)
    .some(i => !Object.hasOwn(value, i))) return false;
  stack.add(value);
  const valid = Object.values(value).every(child => isJsonValue(child, stack, depth + 1));
  stack.delete(value);
  return valid;
}
export function freeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}
export const canonical = value => Array.isArray(value) ? value.map(canonical)
  : record(value) ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
export const hash = value => createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
export function checkJsonSchema(schema) {
  if (!record(schema)) fail('INVALID_SCHEMA');
  try { ajv.compile(schema); } catch { fail('INVALID_SCHEMA'); }
}
