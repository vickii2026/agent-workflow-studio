import { randomUUID } from 'node:crypto';
import Ajv from 'ajv';
import { isJsonValue } from '@agent-workflow-studio/workflow-core';
import { createEventBus } from './events.mjs';
import { RuntimeError, terminal, transitionNode } from './registry.mjs';
import { resolveConfig } from './variables.mjs';
import { createTrace } from './trace.mjs';

const ajv = new Ajv({ strict: true, allErrors: true });

export function startWorkflowRun({ published, registry, inputs, metadata = {},
  maxConcurrency = published?.workflow?.runPolicy?.maxConcurrency ?? 3,
  maxDurationMs = published?.workflow?.runPolicy?.maxDurationMs ?? 600_000,
  maxRunTokens = published?.workflow?.runPolicy?.maxTokens ?? 100_000,
  failurePolicy = 'terminate', signal, runId = randomUUID(), initialNodes = {}, beforeNodeComplete,
  beforeNodePause } = {}) {
  const plan = published?.plan;
  if (!published?.workflowVersionId || published.contentHash !== plan?.contentHash
    || !plan?.workflow || !Array.isArray(plan.order) || !registry?.execute
    || !Number.isInteger(maxConcurrency) || maxConcurrency < 1 || maxConcurrency > 32
    || !Number.isSafeInteger(maxDurationMs) || maxDurationMs < 1 || maxDurationMs > 3_600_000
    || !Number.isSafeInteger(maxRunTokens) || maxRunTokens < 1 || maxRunTokens > 1_000_000
    || !['terminate', 'skip_dependents'].includes(failurePolicy)
    || !metadata || typeof metadata !== 'object' || Array.isArray(metadata) || !isJsonValue(metadata)
    || typeof runId !== 'string' || !runId || runId.length > 80
    || !initialNodes || typeof initialNodes !== 'object' || Array.isArray(initialNodes)
    || (beforeNodeComplete !== undefined && typeof beforeNodeComplete !== 'function')
    || (beforeNodePause !== undefined && typeof beforeNodePause !== 'function')) {
    throw new RuntimeError('INVALID_RUN_CONFIG');
  }
  if (!ajv.compile(plan.workflow.inputSchema)(inputs)) throw new RuntimeError('INVALID_RUN_INPUT');
  const run = { id: runId, versionId: published.workflowVersionId, metadata: structuredClone(metadata) };
  const nodes = Object.fromEntries(plan.order.map(id => [id, { status: 'PENDING', outputs: null, route: null, code: null }]));
  const definitions = new Map(plan.workflow.nodes.map(node => [node.id, node]));
  for (const [id, state] of Object.entries(initialNodes)) {
    const definition = definitions.get(id);
    if (!definition || state?.status !== 'COMPLETED' || !state.outputs
      || typeof state.outputs !== 'object' || Array.isArray(state.outputs) || !isJsonValue(state.outputs)
      || (state.route !== null && state.route !== undefined && typeof state.route !== 'string')
      || (definition.type === 'condition' && !plan.workflow.edges.some(edge => edge.from === id && edge.when === state.route))
      || (definition.type !== 'condition' && state.route != null)
      || (definition.outputSchema && !ajv.compile(definition.outputSchema)(state.outputs))) {
      throw new RuntimeError('INVALID_CHECKPOINT');
    }
    nodes[id] = { status: 'COMPLETED', outputs: structuredClone(state.outputs), route: state.route ?? null, code: null };
  }
  const incoming = new Map(plan.order.map(id => [id, plan.workflow.edges.filter(edge => edge.to === id)]));
  for (const [id] of Object.entries(initialNodes)) {
    const definition = definitions.get(id);
    if ((definition.dependsOn ?? []).some(dep => nodes[dep]?.status !== 'COMPLETED')) {
      throw new RuntimeError('INVALID_CHECKPOINT');
    }
    const edges = incoming.get(id);
    if (edges.length && !edges.some(edge => nodes[edge.from]?.status === 'COMPLETED'
      && (edge.when === undefined || nodes[edge.from].route === edge.when))) {
      throw new RuntimeError('INVALID_CHECKPOINT');
    }
  }
  const events = createEventBus(runId);
  const controller = new AbortController();
  let timedOut = false;
  const onExternalAbort = () => controller.abort();
  if (signal?.aborted) controller.abort();
  else signal?.addEventListener('abort', onExternalAbort, { once: true });
  let status = 'RUNNING';
  const ordered = plan.workflow.runPolicy?.mode === 'ordered';
  const tokenDelta = (definition, outputs) => ['llm', 'plan', 'image'].includes(definition.type) ? outputs?.tokens
    : definition.type === 'agent' ? outputs?.usage?.totalTokens : 0;
  let usedTokens = 0;
  for (const [id, state] of Object.entries(initialNodes)) {
    const delta = tokenDelta(definitions.get(id), state.outputs);
    if (delta === undefined) continue;
    if (!Number.isSafeInteger(delta) || delta < 0) throw new RuntimeError('INVALID_CHECKPOINT');
    usedTokens += delta;
  }
  if (usedTokens > maxRunTokens) throw new RuntimeError('RUN_TOKEN_LIMIT');
  const deadline = setTimeout(() => { timedOut = true; controller.abort(); }, maxDurationMs);
  events.emit('run.status', { status });
  const trace = createTrace(events, runId, published.workflowVersionId);
  const setNode = (id, next, code) => {
    nodes[id].status = transitionNode(nodes[id].status, next);
    nodes[id].code = code ?? null;
    events.emit('node.status', { nodeId: id, status: next, ...(code ? { code } : {}) });
  };

  const completion = (async () => {
    const active = new Set();
    const executeNode = async id => {
      setNode(id, 'RUNNING');
      const definition = definitions.get(id);
      const nodeSpan = trace.begin('node', trace.root.spanId, { nodeId: id, nodeType: definition.type });
      let checkpointFailed = false;
      try {
        const config = resolveConfig(definition.config ?? {}, { inputs, nodes, run });
        if (definition.configSchema && !ajv.compile(definition.configSchema)(config)) {
          throw new RuntimeError('INVALID_NODE_INPUT');
        }
        const result = await registry.execute(definition.type, { node: definition, config, inputs, run,
          signal: controller.signal,
          traceCall: (kind, attributes, action) => trace.call(kind, nodeSpan.spanId, attributes, action) });
        if (controller.signal.aborted) { setNode(id, 'CANCELLED'); nodeSpan.end('CANCELLED'); return; }
        if (result?.waitForApproval === true) {
          const approvalSpan = trace.begin('approval', nodeSpan.spanId, { nodeId: id });
          try { await beforeNodePause?.(id, result); }
          catch { approvalSpan.end('FAILED', { errorCode: 'CHECKPOINT_FAILED' });
            checkpointFailed = true; throw new RuntimeError('CHECKPOINT_FAILED'); }
          approvalSpan.end('WAITING_APPROVAL');
          if (isJsonValue(result.outputs)) nodes[id].outputs = structuredClone(result.outputs);
          setNode(id, 'WAITING_APPROVAL'); nodeSpan.end('WAITING_APPROVAL'); return;
        }
        if (!result || !result.outputs || typeof result.outputs !== 'object' || Array.isArray(result.outputs)
          || !isJsonValue(result.outputs) || JSON.stringify(result.outputs).length > 100_000
          || (definition.outputSchema && !ajv.compile(definition.outputSchema)(result.outputs))) throw new RuntimeError('INVALID_NODE_OUTPUT');
        if (definition.type === 'condition' && (typeof result.route !== 'string'
          || !plan.workflow.edges.some(edge => edge.from === id && edge.when === result.route))) {
          throw new RuntimeError('INVALID_CONDITION_ROUTE');
        }
        const delta = tokenDelta(definition, result.outputs);
        if (delta !== undefined) {
          if (!Number.isSafeInteger(delta) || delta < 0) throw new RuntimeError('USAGE_UNKNOWN');
          usedTokens += delta;
          if (usedTokens > maxRunTokens) throw new RuntimeError('RUN_TOKEN_LIMIT');
        }
        const next = { status: 'COMPLETED', outputs: structuredClone(result.outputs), route: result.route ?? null };
        try { await beforeNodeComplete?.(id, next); }
        catch { checkpointFailed = true; throw new RuntimeError('CHECKPOINT_FAILED'); }
        nodes[id].outputs = next.outputs;
        nodes[id].route = next.route;
        setNode(id, 'COMPLETED');
        nodeSpan.end('COMPLETED', result.outputs?.usage ?? { totalTokens: result.outputs?.tokens });
      } catch (error) {
        if (error instanceof RuntimeError && isJsonValue(error.partial)) nodes[id].outputs = structuredClone(error.partial);
        if (controller.signal.aborted && !checkpointFailed) { setNode(id, 'CANCELLED'); nodeSpan.end('CANCELLED'); }
        else {
          const code = error instanceof RuntimeError ? error.code : 'NODE_EXECUTION_FAILED';
          setNode(id, 'FAILED', code);
          nodeSpan.end('FAILED', { errorCode: code });
          if (checkpointFailed || failurePolicy === 'terminate') controller.abort();
        }
      }
    };
    try {
      while (true) {
        if (controller.signal.aborted) {
          for (const id of plan.order) if (['PENDING', 'READY'].includes(nodes[id].status)) setNode(id, 'CANCELLED');
        } else {
          for (const id of plan.order) {
            if (nodes[id].status !== 'PENDING') continue;
            const deps = plan.dependencies[id];
            if (!deps.every(dep => terminal.has(nodes[dep].status))) continue;
            const definition = definitions.get(id);
            if ((definition.dependsOn ?? []).some(dep => nodes[dep].status !== 'COMPLETED')) { setNode(id, 'SKIPPED'); continue; }
            const edges = incoming.get(id);
            if (edges.length && !edges.some(edge => nodes[edge.from].status === 'COMPLETED'
              && (edge.when === undefined || nodes[edge.from].route === edge.when))) { setNode(id, 'SKIPPED'); continue; }
            setNode(id, 'READY');
          }
          for (const id of plan.order) {
            if (active.size >= (ordered ? 1 : maxConcurrency)) break;
            if (ordered && !terminal.has(nodes[id].status) && nodes[id].status !== 'READY') break;
            if (nodes[id].status !== 'READY') continue;
            const task = executeNode(id);
            active.add(task);
            void task.finally(() => active.delete(task));
          }
        }
        if (active.size) { await Promise.race(active); continue; }
        if (controller.signal.aborted) break;
        if (plan.order.some(id => nodes[id].status === 'WAITING_APPROVAL')) break;
        if (plan.order.every(id => terminal.has(nodes[id].status))) break;
        throw new RuntimeError('SCHEDULER_STALLED');
      }
      status = plan.order.some(id => nodes[id].status === 'FAILED') ? 'FAILED'
        : timedOut ? 'TIMED_OUT'
        : controller.signal.aborted ? 'CANCELLED'
          : plan.order.some(id => nodes[id].status === 'WAITING_APPROVAL') ? 'WAITING_APPROVAL' : 'COMPLETED';
    } catch {
      status = 'FAILED';
    } finally {
      clearTimeout(deadline);
      signal?.removeEventListener('abort', onExternalAbort);
      trace.root.end(status);
      events.emit('run.status', { status });
      events.close();
    }
    return { runId, workflowVersionId: published.workflowVersionId, status, usage: { totalTokens: usedTokens },
      nodes: structuredClone(nodes) };
  })();
  return { runId, completion, events: events.events(), cancel: () => controller.abort() };
}
