import { createExecutorRegistry, RuntimeError } from '@agent-workflow-studio/node-runtime';
import { ajv, bounded, validSchema, within } from './common.mjs';
import { runBoundedAgent } from './agent-loop.mjs';
import { createPlanExecutor } from './plan-executor.mjs';
import { runTextPolicy } from '@agent-workflow-studio/model-gateway';

const traced = (traceCall, kind, attributes, action) => traceCall
  ? traceCall(kind, attributes, action) : action();

export function createAgentExecutors({ gateway, tools, agentModel, agentModelFor,
  context = { appId: 'demo', permissions: [] }, contextForNode } = {}) {
  if (!gateway?.generate || !tools?.invoke || (!agentModel?.step && typeof agentModelFor !== 'function')) {
    throw Error('INVALID_EXECUTOR_CONFIG');
  }
  const registry = createExecutorRegistry();
  const nodeContext = (node, run) => contextForNode?.(node, run) ?? context;
  const invoke = expectedSource => async ({ config, signal, node, run, traceCall }) => {
    const result = await traced(traceCall, expectedSource === 'mcp' ? 'mcp' : 'tool', { tool: config.tool },
      () => tools.invoke(config.tool, config.arguments ?? {}, nodeContext(node, run),
        { signal, timeoutMs: config.timeoutMs ?? 10_000, expectedSource }));
    if (result.code === 'APPROVAL_REQUIRED') return { waitForApproval: true };
    if (!result.ok) throw new RuntimeError(result.code);
    return { outputs: { result: result.data } };
  };
  registry.register('tool', invoke('local'));
  registry.register('mcp', invoke('mcp'));
  registry.register('llm', async ({ config, signal, traceCall }) => {
    if (typeof config.prompt !== 'string' || !validSchema(config.outputSchema)
      || !bounded(config.maxTokens, 1_000_000) || !bounded(config.timeoutMs, 300_000)
      || !bounded(config.maxAttempts ?? 1, 5)) throw new RuntimeError('INVALID_LLM_CONFIG');
    const validate = ajv.compile(config.outputSchema);
    const contract = 'Return only JSON matching this schema, without Markdown or commentary:\n' + JSON.stringify(config.outputSchema);
    let consumed = 0; let correction;
    try { return await runTextPolicy({ ...config, model: config.model ?? gateway.defaultModel, signal, deadlineCode: 'TIME_LIMIT', repair(error) {
      if (correction || error?.code !== 'INVALID_LLM_OUTPUT' || config.repairInvalidOutput !== true || consumed >= config.maxTokens) return false;
      correction = 'Regenerate the answer. Previous validation: ' + JSON.stringify(error.partial.validation);
      return true;
    } }, async (model, signal) => {
      const controller = new AbortController();
      const abort = () => controller.abort(); signal?.addEventListener('abort', abort, { once: true });
      try {
        const messages = [
          { role: 'system', content: [config.systemPrompt, contract, correction].filter(Boolean).join('\n\n') },
          { role: 'user', content: config.prompt },
        ];
        const response = await traced(traceCall, 'model', { model }, () => within(
          gateway.generate({ model, messages, jsonObject: config.outputSchema.type === 'object',
            outputTokens: config.maxOutputTokens, signal: controller.signal }), config.timeoutMs, signal, controller));
        const total = response.usage?.totalTokens ?? (response.usage?.inputTokens != null && response.usage?.outputTokens != null
          ? response.usage.inputTokens + response.usage.outputTokens : null);
        if (!Number.isSafeInteger(total) || total < 0) throw new RuntimeError('USAGE_UNKNOWN');
        consumed += total; if (consumed > config.maxTokens) throw new RuntimeError('TOKEN_LIMIT');
        let value; let validation;
        try { value = JSON.parse(response.text); } catch { validation = { kind: 'invalid_json' }; }
        if (!validation && !validate(value)) validation = { kind: 'schema_mismatch',
          rules: validate.errors.slice(0, 4).map(issue => issue.schemaPath.slice(0, 200)) };
        if (validation) {
          const error = new RuntimeError('INVALID_LLM_OUTPUT');
          error.partial = { validation, tokens: consumed };
          throw error;
        }
        return { outputs: { value, model: response.model, tokens: consumed } };
      } finally { controller.abort(); signal.removeEventListener('abort', abort); }
    }); } catch (error) {
      throw error instanceof RuntimeError ? error : new RuntimeError(signal?.aborted ? 'CANCELLED' : error?.code ?? 'LLM_FAILED');
    }
  });
  registry.register('plan', createPlanExecutor(registry));
  registry.register('agent', async ({ config, signal, node, run, traceCall }) => {
    let model;
    try { model = agentModelFor?.(config, node) ?? agentModel; }
    catch (error) { throw new RuntimeError(error?.code ?? 'MODEL_NOT_CONFIGURED'); }
    const result = await runBoundedAgent({ model, tools,
      context: nodeContext(node, run), prompt: config.prompt, limits: config.limits, signal,
      traceCall, modelName: config.model });
    if (result.status === 'WAITING_APPROVAL') return { waitForApproval: true, outputs: { observations: result.observations, usage: result.usage } };
    if (result.status !== 'COMPLETED') {
      const error = new RuntimeError(result.status);
      error.partial = { observations: result.observations, usage: result.usage };
      throw error;
    }
    return { outputs: { summary: result.summary, observations: result.observations, usage: result.usage } };
  });
  return registry;
}
