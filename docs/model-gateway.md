# Public Model Gateway

Text generation uses LangChain's `ChatOpenAICompletions` and typed messages. The gateway checks the final serialized request against the configured window, sets the output cap, disables both SDK and LangChain retries, and preserves missing upstream usage as unknown. The native Agent tool-call adapters remain protocol-specific so a replay preserves provider call IDs and reasoning items. Neither path requires a hosted tracing service; leave external tracing disabled for private inputs.

`packages/model-gateway/src/index.mjs` provides a server-side text adapter and native Function Calling adapters. The Nest HTTP runtime wires them into published `llm` and `agent` nodes. DeepSeek, GPT-6 Sol and GPT-6 Luna use Chat Completions for tool calls; GPT-6 Astra uses stateless Responses (`store:false`) and replays function outputs plus encrypted reasoning items. This protocol split follows the [official GPT-6 guidance](https://developers.openai.com/api/docs/guides/latest-model) and [reasoning-state guidance](https://developers.openai.com/api/docs/guides/reasoning). Model selection is per node/run and does not mutate another request; live calls still require server-side keys and account access.

| Provider | Allowed model IDs | Server environment key |
| --- | --- | --- |
| DeepSeek | `deepseek-flash` (default), `deepseek-v4-pro` | `DEEPSEEK_API_KEY` |
| OpenAI | `gpt-6-astra`, `gpt-6-sol`, `gpt-6-luna` | `OPENAI_API_KEY` |

The URL is fixed by the provider allowlist, not accepted from a request. Unknown models and missing provider keys fail closed. DeepSeek requests use non-thinking mode; Astra uses low reasoning effort, Sol/Luna use none. Output limits are bounded and Astra has a larger default to leave room for reasoning. The adapter accepts only a completed text answer (`finish_reason=stop`), returns reported usage when present, and classifies rate limiting, transport errors, timeout, cancellation, truncated/invalid responses without exposing upstream response bodies or credentials. It does not auto-upgrade to a more expensive model or claim a request is cheap without measured usage and current pricing.

```js
import { createModelGateway } from './packages/model-gateway/src/index.mjs';

const gateway = createModelGateway();
const result = await gateway.generate({
  model: 'gpt-6-luna', // omit to use deepseek-flash
  messages: [{ role: 'user', content: 'Reply with OK.' }],
});
console.log(result.text, result.usage);
```

Credentials must exist in the server process environment. `generate` remains text-only; `createToolCallingModel` separately turns host-approved Tool Registry entries into Chat Completions function definitions, maps provider-safe aliases back to qualified tool names, and returns usage for the bounded Agent Loop. The adapter is covered by fake transport tests, not a real provider compatibility matrix. Pricing is supplied by the host, and failed requests may have unknown usage. Provider availability, pricing, account quota and API support can change; the five IDs are API contract choices, not a guarantee that every account can invoke them. Only DeepSeek Flash text generation has been live-smoked in this public project.

API references: [DeepSeek Chat Completions](https://api-docs.deepseek.com/api/create-chat-completion/), [OpenAI GPT-6 guidance](https://developers.openai.com/api/docs/guides/latest-model).

## Text routing and context admission

Text callers can pass `policy: { maxAttempts: 3, fallbackModels: ['deepseek-v4-pro'] }` to `gateway.generate`. In a published LLM node these fields belong to the node config and must be allowed by its config schema. The node owns the same policy and calls a single-attempt adapter; no nested retry loop. Default: one attempt, no fallback. Explicit fallback can cost more and may change data destination. Only authorize providers suitable for the input.

- Retryable HTTP statuses: 429, 502, 503, 504. Bounded exponential delay with jitter, honoring Retry-After, one deadline including waits, at most five attempts. Cancellation interrupts waits. If a required delay would exceed the deadline, fail without another request. Do not blindly replay ambiguous transport failures, refusals or truncation. A configured structured-output correction consumes the same attempt budget.
- Window admission uses UTF-8 bytes of the serialized request as a conservative input-token estimate plus a framing margin and reserved output tokens. `LLM_CONTEXT_WINDOW` is a host cap (default 32768), not a provider specification. A smaller model-specific cap, e.g. `LLM_CONTEXT_WINDOW_DEEPSEEK_FLASH`, also applies when switching models. The check includes tool definitions and replayed observations on native tool paths. It is **not** tokenizer-exact or a cost estimate. Actual usage still comes from the provider.
- Native tool turns keep one provider/protocol; no transparent cross-provider replay of reasoning items or tool results. No streaming handover, external billing guarantee or production circuit breaker is claimed.
