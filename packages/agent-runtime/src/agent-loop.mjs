import { isJsonValue } from '@agent-workflow-studio/workflow-core';
import { RuntimeError } from '@agent-workflow-studio/node-runtime';
import { bounded, within } from './common.mjs';

function checkLimits(limits) {
  return limits && bounded(limits.maxTurns, 20) && bounded(limits.maxToolCalls, 50)
    && bounded(limits.maxTokens, 1_000_000) && bounded(limits.maxCostMicroUsd, 1_000_000_000)
    && bounded(limits.timeoutMs, 300_000);
}

export async function runBoundedAgent({ model, tools, context, prompt, limits, signal, traceCall, modelName }) {
  if (typeof model?.step !== 'function' || !tools?.invoke || !context?.appId || !checkLimits(limits)
    || typeof prompt !== 'string' || !prompt.trim()) throw new RuntimeError('INVALID_AGENT_CONFIG');
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener('abort', abort, { once: true });
  const deadline = Date.now() + limits.timeoutMs;
  const observations = []; const seen = new Set(); const seenCallIds = new Set();
  const usage = { inputTokens: 0, outputTokens: 0, totalTokens: 0, costMicroUsd: 0 };
  let turns = 0; let toolCalls = 0;
  const finish = (status, extra = {}) => ({ status, turns, toolCalls, usage: { ...usage }, observations: structuredClone(observations), ...extra });
  try {
    while (turns < limits.maxTurns) {
      if (signal?.aborted) return finish('CANCELLED');
      const remaining = deadline - Date.now();
      if (remaining <= 0) return finish('TIME_LIMIT');
      const callModel = () => within(Promise.resolve().then(() => model.step({ prompt,
        observations: structuredClone(observations),
        tools: (tools.list?.(context.appId, context.permissions) ?? []).filter(tool =>
          !Array.isArray(context.allowedTools) || context.allowedTools.includes(tool.name)),
        signal: controller.signal })), remaining, signal, controller);
      let step;
      try { step = await (traceCall ? traceCall('model', { model: modelName }, callModel) : callModel()); }
      catch (error) {
        return finish(['TIME_LIMIT', 'CANCELLED', 'CONTEXT_WINDOW_EXCEEDED'].includes(error?.code) ? error.code : 'MODEL_FAILED');
      }
      turns++;
      const u = step?.usage;
      if (!u || !Number.isSafeInteger(u.inputTokens) || u.inputTokens < 0 || !Number.isSafeInteger(u.outputTokens)
        || u.outputTokens < 0 || !Number.isSafeInteger(u.costMicroUsd) || u.costMicroUsd < 0) return finish('USAGE_UNKNOWN');
      usage.inputTokens += u.inputTokens; usage.outputTokens += u.outputTokens;
      usage.totalTokens += u.inputTokens + u.outputTokens; usage.costMicroUsd += u.costMicroUsd;
      if (usage.totalTokens > limits.maxTokens) return finish('TOKEN_LIMIT');
      if (usage.costMicroUsd > limits.maxCostMicroUsd) return finish('COST_LIMIT');
      if (step.kind === 'finish' && typeof step.success === 'boolean' && typeof step.summary === 'string'
        && step.summary.length <= 2000) return finish(step.success ? 'COMPLETED' : 'TASK_FAILED', { summary: step.summary });
      if (step.kind === 'continue') continue;
      if (step.kind !== 'tool' || !Array.isArray(step.calls) || !step.calls.length || step.calls.length > 10) return finish('INVALID_MODEL_STEP');
      for (const call of step.calls) {
        if (toolCalls >= limits.maxToolCalls) return finish('TOOL_CALL_LIMIT');
        if (typeof call?.id !== 'string' || !call.id || seenCallIds.has(call.id)
          || typeof call.name !== 'string' || !isJsonValue(call.arguments)) return finish('INVALID_MODEL_STEP');
        const fingerprint = JSON.stringify([call.name, call.arguments]);
        if (seen.has(fingerprint)) return finish('REPEATED_TOOL_CALL');
        seen.add(fingerprint); seenCallIds.add(call.id); toolCalls++;
        const invoke = () => tools.invoke(call.name, call.arguments, context, { signal: controller.signal,
          timeoutMs: Math.max(1, Math.min(10_000, deadline - Date.now())) });
        const result = await (traceCall ? traceCall('tool', { tool: call.name }, invoke) : invoke());
        observations.push({ turn: turns, callId: call.id, name: call.name, arguments: structuredClone(call.arguments), result });
        if (result.code === 'APPROVAL_REQUIRED') return finish('WAITING_APPROVAL');
        if (signal?.aborted) return finish('CANCELLED');
      }
    }
    return finish('TURN_LIMIT');
  } finally { controller.abort(); signal?.removeEventListener('abort', abort); }
}
