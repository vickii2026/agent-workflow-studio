import { ModelGatewayError } from './common.mjs';
import { checkWindow, windowFor } from './policy.mjs';

export function createResponsesToolCallingModel({ env = process.env, fetchImpl = fetch, price,
  timeoutMs = 60_000 } = {}) {
  const key = env.OPENAI_API_KEY;
  if (typeof key !== 'string' || !key.trim()) throw new ModelGatewayError('MODEL_NOT_CONFIGURED', 503);
  if (!price || !Number.isFinite(price.inputUsdPerMillion) || price.inputUsdPerMillion < 0
    || !Number.isFinite(price.outputUsdPerMillion) || price.outputUsdPerMillion < 0
    || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120_000) {
    throw new ModelGatewayError('MODEL_CONFIG_INVALID', 503);
  }
  const history = [];
  let processed = 0;
  return {
    async step({ prompt, observations = [], tools = [], signal }) {
      if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 50_000
        || !Array.isArray(observations) || observations.length < processed
        || !Array.isArray(tools) || tools.length > 50) throw new ModelGatewayError('MODEL_INPUT_INVALID', 400);
      const aliases = new Map(tools.map((tool, index) => [`t_${index}`, tool.name]));
      const reverse = new Map([...aliases].map(([alias, name]) => [name, alias]));
      for (const item of observations.slice(processed)) {
        if (!reverse.has(item.name) || typeof item.callId !== 'string' || !item.callId) {
          throw new ModelGatewayError('MODEL_INPUT_INVALID', 400);
        }
        history.push({ type: 'function_call_output', call_id: item.callId, output: JSON.stringify(item.result) });
      }
      processed = observations.length;
      const body = { model: 'gpt-6-astra', store: false,
        input: [{ role: 'user', content: prompt }, ...history],
        tools: tools.map((tool, index) => ({ type: 'function', name: `t_${index}`,
          description: `Registered tool ${index}`, parameters: tool.inputSchema, strict: false })),
        tool_choice: 'auto', reasoning: { effort: 'low' }, max_output_tokens: 1024 };
      if (JSON.stringify(body).length > 150_000) throw new ModelGatewayError('MODEL_INPUT_INVALID', 400);
      checkWindow(body, body.max_output_tokens, windowFor(body.model, env));
      if (signal?.aborted) throw new ModelGatewayError('MODEL_CANCELLED', 499);
      const timeout = AbortSignal.timeout(timeoutMs);
      let response;
      try {
        response = await fetchImpl('https://api.openai.com/v1/responses', { method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
          body: JSON.stringify(body), signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
      } catch {
        throw new ModelGatewayError(signal?.aborted ? 'MODEL_CANCELLED'
          : timeout.aborted ? 'MODEL_TIMEOUT' : 'MODEL_TRANSPORT_ERROR');
      }
      if (response.status === 429) throw new ModelGatewayError('MODEL_RATE_LIMITED', 429);
      if (!response.ok) throw new ModelGatewayError('MODEL_UPSTREAM_ERROR');
      let payload;
      try { payload = await response.json(); } catch { throw new ModelGatewayError('MODEL_RESPONSE_INVALID'); }
      const inputTokens = payload?.usage?.input_tokens;
      const outputTokens = payload?.usage?.output_tokens;
      if (payload?.status !== 'completed' || !Array.isArray(payload.output)) throw new ModelGatewayError('MODEL_OUTPUT_INCOMPLETE');
      if (!Number.isSafeInteger(inputTokens) || inputTokens < 0 || !Number.isSafeInteger(outputTokens)
        || outputTokens < 0 || JSON.stringify(payload.output).length > 100_000) {
        throw new ModelGatewayError('MODEL_USAGE_UNKNOWN');
      }
      const usage = { inputTokens, outputTokens, costMicroUsd: Math.ceil(inputTokens * price.inputUsdPerMillion
        + outputTokens * price.outputUsdPerMillion) };
      const calls = payload.output.filter(item => item.type === 'function_call').map(item => {
        let args;
        try { args = JSON.parse(item.arguments); } catch { throw new ModelGatewayError('MODEL_RESPONSE_INVALID'); }
        const name = aliases.get(item.name);
        if (!name || typeof item.call_id !== 'string' || !item.call_id) throw new ModelGatewayError('MODEL_RESPONSE_INVALID');
        return { id: item.call_id, name, arguments: args };
      });
      history.push(...payload.output);
      if (calls.length) return { kind: 'tool', calls, usage };
      const outputText = payload.output.filter(item => item.type === 'message')
        .flatMap(item => item.content ?? []).filter(item => item.type === 'output_text')
        .map(item => item.text).join('');
      let final;
      try { final = JSON.parse(outputText); } catch { throw new ModelGatewayError('MODEL_RESPONSE_INVALID'); }
      if (typeof final?.success !== 'boolean' || typeof final.summary !== 'string') {
        throw new ModelGatewayError('MODEL_RESPONSE_INVALID');
      }
      return { kind: 'finish', success: final.success, summary: final.summary, usage };
    },
  };
}
