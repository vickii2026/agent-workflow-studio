import { ModelGatewayError, profiles } from './common.mjs';
import { createResponsesToolCallingModel } from './responses-tool.mjs';
import { checkWindow, windowFor } from './policy.mjs';

// Run-scoped adapter: native function calls enter the host Tool Runtime, never a provider-hosted tool.
export function createToolCallingModel({ model = 'deepseek-flash', env = process.env, fetchImpl = fetch,
  price, timeoutMs = 60_000 } = {}) {
  if (model === 'gpt-6-astra') return createResponsesToolCallingModel({ env, fetchImpl, price, timeoutMs });
  if (!Object.hasOwn(profiles, model) || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120_000
    || !price || !Number.isFinite(price.inputUsdPerMillion) || price.inputUsdPerMillion < 0
    || !Number.isFinite(price.outputUsdPerMillion) || price.outputUsdPerMillion < 0) {
    throw new ModelGatewayError('MODEL_CONFIG_INVALID', 503);
  }
  const profile = profiles[model];
  const key = profile.provider === 'deepseek' ? env.DEEPSEEK_API_KEY : env.OPENAI_API_KEY;
  if (typeof key !== 'string' || !key.trim()) throw new ModelGatewayError('MODEL_NOT_CONFIGURED', 503);
  return {
    async step({ prompt, observations = [], tools = [], signal }) {
      if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 50_000
        || !Array.isArray(observations) || !Array.isArray(tools) || tools.length > 50) {
        throw new ModelGatewayError('MODEL_INPUT_INVALID', 400);
      }
      const aliases = new Map(tools.map((tool, index) => [`t_${index}`, tool.name]));
      const reverse = new Map([...aliases].map(([alias, name]) => [name, alias]));
      const messages = [
        { role: 'system', content: 'Use tools when needed. When finished, reply with only JSON: {"success":boolean,"summary":string}. No other final format is accepted.' },
        { role: 'user', content: prompt },
      ];
      let group = [];
      const flush = () => {
        if (!group.length) return;
        messages.push({ role: 'assistant', content: null, tool_calls: group.map(item => ({ id: item.callId, type: 'function',
          function: { name: reverse.get(item.name), arguments: JSON.stringify(item.arguments) } })) });
        for (const item of group) messages.push({ role: 'tool', tool_call_id: item.callId, content: JSON.stringify(item.result) });
        group = [];
      };
      for (const item of observations) {
        if (!reverse.has(item.name) || !Number.isInteger(item.turn) || typeof item.callId !== 'string') {
          throw new ModelGatewayError('MODEL_INPUT_INVALID', 400);
        }
        if (group.length && group[0].turn !== item.turn) flush();
        group.push(item);
      }
      flush();
      const body = { model, messages,
        tools: tools.map((tool, index) => ({ type: 'function', function: { name: `t_${index}`,
          description: `Registered tool ${index}`, parameters: tool.inputSchema } })),
        tool_choice: 'auto',
        ...(profile.provider === 'deepseek' ? { thinking: { type: 'disabled' }, max_tokens: 1024 }
          : { reasoning_effort: model === 'gpt-6-astra' ? 'low' : 'none', max_completion_tokens: 1024 }),
      };
      if (JSON.stringify(body).length > 150_000) throw new ModelGatewayError('MODEL_INPUT_INVALID', 400);
      checkWindow(body, 1024, windowFor(model, env));
      if (signal?.aborted) throw new ModelGatewayError('MODEL_CANCELLED', 499);
      const timeout = AbortSignal.timeout(timeoutMs);
      let response;
      try {
        response = await fetchImpl(profile.url, { method: 'POST', headers: {
          'Content-Type': 'application/json', Authorization: `Bearer ${key}`,
        }, body: JSON.stringify(body), signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
      } catch {
        throw new ModelGatewayError(signal?.aborted ? 'MODEL_CANCELLED' : timeout.aborted ? 'MODEL_TIMEOUT' : 'MODEL_TRANSPORT_ERROR');
      }
      if (response.status === 429) throw new ModelGatewayError('MODEL_RATE_LIMITED', 429);
      if (!response.ok) throw new ModelGatewayError('MODEL_UPSTREAM_ERROR');
      let payload;
      try { payload = await response.json(); } catch { throw new ModelGatewayError('MODEL_RESPONSE_INVALID'); }
      const choice = payload?.choices?.[0];
      const inputTokens = payload?.usage?.prompt_tokens;
      const outputTokens = payload?.usage?.completion_tokens;
      if (!Number.isSafeInteger(inputTokens) || inputTokens < 0 || !Number.isSafeInteger(outputTokens) || outputTokens < 0) {
        throw new ModelGatewayError('MODEL_USAGE_UNKNOWN');
      }
      const usage = { inputTokens, outputTokens, costMicroUsd: Math.ceil(inputTokens * price.inputUsdPerMillion
        + outputTokens * price.outputUsdPerMillion) };
      if (choice?.finish_reason === 'tool_calls' && Array.isArray(choice.message?.tool_calls)) {
        const calls = choice.message.tool_calls.map(call => {
          let args;
          try { args = JSON.parse(call.function.arguments); } catch { throw new ModelGatewayError('MODEL_RESPONSE_INVALID'); }
          const name = aliases.get(call.function.name);
          if (!name || typeof call.id !== 'string') throw new ModelGatewayError('MODEL_RESPONSE_INVALID');
          return { id: call.id, name, arguments: args };
        });
        return { kind: 'tool', calls, usage };
      }
      if (choice?.finish_reason !== 'stop' || typeof choice.message?.content !== 'string') {
        throw new ModelGatewayError('MODEL_OUTPUT_INCOMPLETE');
      }
      let final;
      try { final = JSON.parse(choice.message.content); } catch { throw new ModelGatewayError('MODEL_RESPONSE_INVALID'); }
      return { kind: 'finish', success: final?.success, summary: final?.summary, usage };
    },
  };
}
