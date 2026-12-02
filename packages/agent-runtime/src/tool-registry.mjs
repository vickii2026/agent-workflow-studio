import { isJsonValue } from '@agent-workflow-studio/workflow-core';
import { ajv, bounded, errorResult, idPattern, toolName, validSchema, within } from './common.mjs';

export function createToolRegistry() {
  const entries = new Map();
  return {
    register(item) {
      if (!item || !idPattern.test(item.appId) || !idPattern.test(item.name) || !bounded(item.version, 999)
        || !validSchema(item.inputSchema) || !validSchema(item.outputSchema)
        || !idPattern.test(item.permission) || !['read', 'medium', 'high'].includes(item.risk)
        || (item.source !== undefined && !['local', 'mcp'].includes(item.source))
        || typeof item.idempotent !== 'boolean' || typeof item.execute !== 'function'
        || entries.has(toolName(item))) throw Error('INVALID_TOOL_DEFINITION');
      entries.set(toolName(item), Object.freeze({ source: 'local', ...item }));
    },
    list(appId, permissions = []) {
      return [...entries.values()].filter(item => item.appId === appId && permissions.includes(item.permission))
        .map(item => ({ name: toolName(item), inputSchema: item.inputSchema, risk: item.risk }));
    },
    async invoke(name, args, context = {}, { signal, timeoutMs = 10_000, expectedSource } = {}) {
      const item = entries.get(name);
      if (!item || item.appId !== context.appId) return errorResult('TOOL_NOT_FOUND');
      if (Array.isArray(context.allowedTools) && !context.allowedTools.includes(name)) return errorResult('TOOL_NOT_ALLOWED');
      if (expectedSource && item.source !== expectedSource) return errorResult('TOOL_SOURCE_MISMATCH');
      if (!isJsonValue(args) || JSON.stringify(args).length > 100_000
        || !ajv.compile(item.inputSchema)(args)) return errorResult('INVALID_ARGUMENT');
      if (!Array.isArray(context.permissions) || !context.permissions.includes(item.permission)) return errorResult('PERMISSION_DENIED');
      if (item.risk !== 'read') return { ...errorResult('APPROVAL_REQUIRED'), intent: { name, arguments: structuredClone(args) } };
      if (!bounded(timeoutMs, 60_000)) return errorResult('TOOL_TIMEOUT_INVALID');
      const controller = new AbortController();
      const abort = () => controller.abort();
      signal?.addEventListener('abort', abort, { once: true });
      try {
        const data = await within(Promise.resolve().then(() => item.execute(structuredClone(args), { ...context, signal: controller.signal })), timeoutMs, signal, controller);
        if (!isJsonValue(data) || JSON.stringify(data).length > 100_000
          || !ajv.compile(item.outputSchema)(data)) return errorResult('INVALID_TOOL_OUTPUT');
        return { ok: true, data: structuredClone(data) };
      } catch (error) {
        return errorResult(error?.code === 'TIME_LIMIT' ? 'TOOL_TIMEOUT' : error?.code === 'CANCELLED' ? 'TOOL_CANCELLED' : 'TOOL_EXECUTION_FAILED');
      } finally { signal?.removeEventListener('abort', abort); }
    },
  };
}
