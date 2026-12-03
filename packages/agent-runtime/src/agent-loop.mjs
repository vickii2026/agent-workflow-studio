import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import { z } from 'zod';
import { isJsonValue } from '@agent-workflow-studio/workflow-core';
import { RuntimeError } from '@agent-workflow-studio/node-runtime';
import { within } from './common.mjs';

const positive = max => z.number().int().min(1).max(max);
const budgets = z.object({ maxTurns: positive(20), maxToolCalls: positive(50), maxTokens: positive(1_000_000),
  maxCostMicroUsd: positive(1_000_000_000), timeoutMs: positive(300_000) });
const state = Annotation.Root({ turns: Annotation(), toolCalls: Annotation(), usage: Annotation(), observations: Annotation(),
  pending: Annotation(), status: Annotation(), summary: Annotation() });
const count = value => Number.isSafeInteger(value) && value >= 0;

// Only the node-local conversation is orchestrated here. The host owns durable workflow state.
export async function runBoundedAgent({ model, tools, context, prompt, limits, signal, traceCall, modelName }) {
  if (typeof model?.step !== 'function' || !tools?.invoke || !context?.appId || !budgets.safeParse(limits).success
    || typeof prompt !== 'string' || !prompt.trim()) throw new RuntimeError('INVALID_AGENT_CONFIG');
  const deadline = Date.now() + limits.timeoutMs;
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener('abort', abort, { once: true });
  const stopped = () => signal?.aborted ? 'CANCELLED' : Date.now() >= deadline ? 'TIME_LIMIT' : null;
  const seen = new Set(); const ids = new Set();
  const route = s => s.status ? END : s.pending.length ? 'tools' : 'model';

  async function modelNode(s) {
    const status = stopped();
    if (status || s.turns >= limits.maxTurns) return { status: status ?? 'TURN_LIMIT' };
    const invoke = () => within(Promise.resolve().then(() => model.step({ prompt,
      observations: structuredClone(s.observations), signal: controller.signal,
      tools: (tools.list?.(context.appId, context.permissions) ?? []).filter(tool =>
        !Array.isArray(context.allowedTools) || context.allowedTools.includes(tool.name)),
    })), Math.max(1, deadline - Date.now()), signal, controller);
    let step;
    try { step = await (traceCall ? traceCall('model', { model: modelName }, invoke) : invoke()); }
    catch (error) { return { status: stopped() ?? (['TIME_LIMIT', 'CANCELLED', 'CONTEXT_WINDOW_EXCEEDED'].includes(error?.code)
      ? error.code : 'MODEL_FAILED') }; }
    const turns = s.turns + 1, u = step?.usage;
    if (!u || ![u.inputTokens, u.outputTokens, u.costMicroUsd].every(count)) return { turns, status: 'USAGE_UNKNOWN' };
    const usage = { inputTokens: s.usage.inputTokens + u.inputTokens, outputTokens: s.usage.outputTokens + u.outputTokens,
      totalTokens: s.usage.totalTokens + u.inputTokens + u.outputTokens, costMicroUsd: s.usage.costMicroUsd + u.costMicroUsd };
    const update = { turns, usage };
    if (usage.totalTokens > limits.maxTokens) return { ...update, status: 'TOKEN_LIMIT' };
    if (usage.costMicroUsd > limits.maxCostMicroUsd) return { ...update, status: 'COST_LIMIT' };
    if (step.kind === 'finish' && typeof step.success === 'boolean' && typeof step.summary === 'string' && step.summary.length <= 2000)
      return { ...update, status: step.success ? 'COMPLETED' : 'TASK_FAILED', summary: step.summary };
    if (step.kind === 'continue') return update;
    if (step.kind === 'tool' && Array.isArray(step.calls) && step.calls.length > 0 && step.calls.length <= 10)
      return { ...update, pending: step.calls };
    return { ...update, status: 'INVALID_MODEL_STEP' };
  }

  async function toolNode(s) {
    const observations = [...s.observations]; let toolCalls = s.toolCalls;
    const update = status => ({ pending: [], toolCalls, observations, status });
    for (const call of s.pending) {
      const status = stopped();
      if (status) return update(status);
      if (toolCalls >= limits.maxToolCalls) return update('TOOL_CALL_LIMIT');
      if (typeof call?.id !== 'string' || !call.id || ids.has(call.id) || typeof call.name !== 'string'
        || !isJsonValue(call.arguments)) return update('INVALID_MODEL_STEP');
      const fingerprint = JSON.stringify([call.name, call.arguments]);
      if (seen.has(fingerprint)) return update('REPEATED_TOOL_CALL');
      seen.add(fingerprint); ids.add(call.id); toolCalls++;
      const invoke = () => tools.invoke(call.name, call.arguments, context, { signal: controller.signal,
        timeoutMs: Math.max(1, Math.min(10_000, deadline - Date.now())) });
      const result = await (traceCall ? traceCall('tool', { tool: call.name }, invoke) : invoke());
      observations.push({ turn: s.turns, callId: call.id, name: call.name, arguments: structuredClone(call.arguments), result });
      if (result.code === 'APPROVAL_REQUIRED') return update('WAITING_APPROVAL');
    }
    return update(stopped());
  }
  try {
    const graph = new StateGraph(state).addNode('model', modelNode).addNode('tools', toolNode)
      .addEdge(START, 'model').addConditionalEdges('model', route, [END, 'tools', 'model'])
      .addConditionalEdges('tools', route, [END, 'model']).compile();
    const { pending, ...result } = await graph.invoke({ turns: 0, toolCalls: 0, observations: [], pending: [],
      usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0, costMicroUsd: 0 }, status: null },
    { recursionLimit: 2 * limits.maxTurns + 4 });
    return result;
  } finally { controller.abort(); signal?.removeEventListener('abort', abort); }
}
