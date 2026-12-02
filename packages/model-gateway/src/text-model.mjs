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
      const body = {
        model, messages,
        ...(jsonObject && profile.provider === 'deepseek' && { response_format: { type: 'json_object' } }),
        ...(profile.provider === 'deepseek'
          ? { thinking: { type: 'disabled' }, max_tokens: limit ?? 1024 }
          : { reasoning_effort: model === 'gpt-6-astra' ? 'low' : 'none', max_completion_tokens: limit ?? (model === 'gpt-6-astra' ? 4096 : 1024) }),
      };
      const timeoutSignal = AbortSignal.timeout(timeoutMs);
      checkWindow(body, body.max_tokens ?? body.max_completion_tokens, windowFor(model, env));
      const requestSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
      let response;
      try {
        response = await fetchImpl(profile.url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
          body: JSON.stringify(body),
          signal: requestSignal,
        });
      } catch {
        if (signal?.aborted) throw new ModelGatewayError('MODEL_CANCELLED', 499);
        if (timeoutSignal.aborted) throw new ModelGatewayError('MODEL_TIMEOUT', 504);
        throw new ModelGatewayError('MODEL_TRANSPORT_ERROR');
      }
      classifyTransient(response);
      if (!response.ok) throw new ModelGatewayError('MODEL_UPSTREAM_ERROR');
      let payload;
      try { payload = await response.json(); }
      catch { throw new ModelGatewayError('MODEL_RESPONSE_INVALID'); }
      const choice = payload?.choices?.[0];
      if (typeof choice?.message?.content !== 'string' || !choice.message.content.trim()) {
        throw new ModelGatewayError('MODEL_RESPONSE_INVALID');
      }
      if (choice.finish_reason === 'length') throw new ModelGatewayError('MODEL_OUTPUT_TRUNCATED');
      if (choice.finish_reason !== 'stop') throw new ModelGatewayError('MODEL_OUTPUT_INCOMPLETE');
      return {
        model,
        text: choice.message.content,
        finishReason: choice.finish_reason ?? null,
        usage: payload.usage ? {
          inputTokens: payload.usage.prompt_tokens ?? null,
          outputTokens: payload.usage.completion_tokens ?? null,
          totalTokens: payload.usage.total_tokens ?? null,
        } : null,
      };
    },
  };
}
