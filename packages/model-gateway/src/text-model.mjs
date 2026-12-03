import { ChatOpenAICompletions } from '@langchain/openai';
import { AIMessage, HumanMessage, SystemMessage } from '@langchain/core/messages';
import { boundedInteger, ModelGatewayError, profiles, validMessages } from './common.mjs';
import { checkWindow, classifyTransient, runTextPolicy, windowFor } from './policy.mjs';

export function createModelGateway({ env = process.env, fetchImpl = fetch } = {}) {
  const defaultModel = env.LLM_MODEL || 'deepseek-flash';
  if (!Object.hasOwn(profiles, defaultModel)) throw new ModelGatewayError('MODEL_NOT_ALLOWED', 400);
  const timeoutMs = boundedInteger(env.LLM_TIMEOUT_MS, 60_000, 120_000);
  const maxOutputTokens = env.LLM_MAX_OUTPUT_TOKENS === undefined
    ? null : boundedInteger(env.LLM_MAX_OUTPUT_TOKENS, 1024, 8192);

  return {
    defaultModel,
    listModels() {
      return Object.entries(profiles).map(([id, profile]) => ({
        id, provider: profile.provider,
        configured: Boolean((profile.provider === 'deepseek' ? env.DEEPSEEK_API_KEY : env.OPENAI_API_KEY)?.trim()),
      }));
    },
    generate: async function generate({ model = defaultModel, messages, signal, jsonObject = false, outputTokens, policy } = {}) {
      if (policy) return runTextPolicy({ maxAttempts: policy.maxAttempts, fallbackModels: policy.fallbackModels,
        timeoutMs, signal, model }, (selected, attemptSignal) => generate({
          model: selected, messages, signal: attemptSignal, jsonObject, outputTokens }));
      if (typeof model !== 'string' || !Object.hasOwn(profiles, model)) {
        throw new ModelGatewayError('MODEL_NOT_ALLOWED', 400);
      }
      if (!validMessages(messages)) throw new ModelGatewayError('MODEL_INPUT_INVALID', 400);
      if (signal?.aborted) throw new ModelGatewayError('MODEL_CANCELLED', 499);
      const profile = profiles[model];
      if (outputTokens !== undefined && (!Number.isInteger(outputTokens) || outputTokens < 1 || outputTokens > 8192)) {
        throw new ModelGatewayError('MODEL_CONFIG_INVALID', 400);
      }
      const limit = outputTokens === undefined ? maxOutputTokens : Math.min(outputTokens, maxOutputTokens ?? 8192);
      const key = profile.provider === 'deepseek' ? env.DEEPSEEK_API_KEY : env.OPENAI_API_KEY;
      if (typeof key !== 'string' || !key.trim()) throw new ModelGatewayError('MODEL_NOT_CONFIGURED', 503);
      const reserve = limit ?? (model === 'gpt-6-astra' ? 4096 : 1024);
      const timeoutSignal = AbortSignal.timeout(timeoutMs);
      const requestSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
      let boundaryError;
      const client = new ChatOpenAICompletions({
        model, apiKey: key, maxTokens: reserve, maxRetries: 0, timeout: timeoutMs, __includeRawResponse: true,
        modelKwargs: { ...(jsonObject && profile.provider === 'deepseek' && { response_format: { type: 'json_object' } }),
          ...(profile.provider === 'deepseek' ? { thinking: { type: 'disabled' } }
            : { reasoning_effort: model === 'gpt-6-astra' ? 'low' : 'none' }) },
        configuration: { baseURL: profile.url.replace(/\/chat\/completions$/, ''), maxRetries: 0, fetch: async (url, options) => {
          try {
            if (String(url) !== profile.url) throw new ModelGatewayError('MODEL_NOT_ALLOWED', 400);
            checkWindow(JSON.parse(options.body), reserve, windowFor(model, env));
            const response = await fetchImpl(url, options);
            classifyTransient(response);
            if (!response.ok) throw new ModelGatewayError('MODEL_UPSTREAM_ERROR');
            return response;
          } catch (error) { boundaryError = error instanceof ModelGatewayError ? error : new ModelGatewayError('MODEL_TRANSPORT_ERROR'); throw boundaryError; }
        } },
      });
      const roles = { system: SystemMessage, user: HumanMessage, assistant: AIMessage };
      let answer;
      try {
        answer = await client.invoke(messages.map(m => new roles[m.role](m.content)), { signal: requestSignal });
      } catch {
        if (signal?.aborted) throw new ModelGatewayError('MODEL_CANCELLED', 499);
        if (timeoutSignal.aborted) throw new ModelGatewayError('MODEL_TIMEOUT', 504);
        throw boundaryError ?? new ModelGatewayError('MODEL_RESPONSE_INVALID');
      }
      const reason = answer.response_metadata.finish_reason;
      if (reason === 'length') throw new ModelGatewayError('MODEL_OUTPUT_TRUNCATED');
      if (!reason || typeof answer.content !== 'string' || !answer.content.trim()) throw new ModelGatewayError('MODEL_RESPONSE_INVALID');
      if (reason !== 'stop') throw new ModelGatewayError('MODEL_OUTPUT_INCOMPLETE');
      const usage = answer.additional_kwargs.__raw_response?.usage;
      return { model, text: answer.content, finishReason: reason, usage: usage ? {
        inputTokens: usage.prompt_tokens ?? null, outputTokens: usage.completion_tokens ?? null,
        totalTokens: usage.total_tokens ?? null } : null };
    },
  };
}
