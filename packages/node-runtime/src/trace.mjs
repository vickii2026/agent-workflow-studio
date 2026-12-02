import { randomUUID } from 'node:crypto';
import { RuntimeError } from './registry.mjs';

const kinds = new Set(['run', 'node', 'model', 'tool', 'mcp', 'image', 'subflow', 'approval']);
const textFields = new Set(['nodeId', 'nodeType', 'model', 'tool', 'workflowVersionId']);
const countFields = new Set(['inputTokens', 'outputTokens', 'totalTokens', 'costMicroUsd']);
const safeCode = value => typeof value === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(value)
  ? value : 'EXECUTION_FAILED';

function safeAttributes(attributes) {
  const result = {};
  for (const [key, value] of Object.entries(attributes ?? {})) {
    if (textFields.has(key) && typeof value === 'string' && /^[\w@.:-]{1,80}$/.test(value)) result[key] = value;
    if (countFields.has(key) && Number.isSafeInteger(value) && value >= 0) result[key] = value;
  }
  return result;
}

export function createTrace(events, runId, workflowVersionId) {
  const attemptId = randomUUID();
  const begin = (kind, parentSpanId, attributes = {}) => {
    if (!kinds.has(kind)) throw new RuntimeError('INVALID_TRACE_KIND');
    const spanId = randomUUID();
    const startedAt = Date.now();
    const common = { attemptId, spanId, parentSpanId, kind, ...safeAttributes(attributes) };
    events.emit('trace.span', { ...common, phase: 'start', status: 'RUNNING', at: startedAt });
    return { spanId, end(status, extra = {}) {
      events.emit('trace.span', { ...common, ...safeAttributes(extra), phase: 'end', status,
        at: Date.now(), durationMs: Math.max(0, Date.now() - startedAt),
        ...(extra.errorCode ? { errorCode: safeCode(extra.errorCode) } : {}) });
    } };
  };
  const root = begin('run', null, { workflowVersionId });
  const call = async (kind, parentSpanId, attributes, action) => {
    const span = begin(kind, parentSpanId, attributes);
    try {
      const result = await action();
      const failed = result?.ok === false || ['FAILED', 'TIMED_OUT', 'CANCELLED'].includes(result?.status);
      span.end(failed ? result?.status ?? 'FAILED' : 'COMPLETED', {
        ...result?.usage, ...(failed ? { errorCode: result?.code } : {}),
      });
      return result;
    } catch (error) {
      span.end('FAILED', { errorCode: error?.code });
      throw error;
    }
  };
  return { root, begin, call, runId };
}
