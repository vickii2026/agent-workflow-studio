# bounded Agent, Tool Runtime and MCP adapter

## What actually runs

Inside one Agent node, a LangGraph `StateGraph` starts at `model`, routes pending calls to `tools`, and returns observations to `model`. A terminal reason routes to `END`. Each invocation has fresh state, a Zod 3 budget contract, and a recursion backstop. The graph has no checkpointer: the outer scheduler alone owns DAG readiness, MySQL checkpoints and workflow recovery. An interrupted Agent node is not a resumable conversation.

`createAgentExecutors` registers `llm`, `agent`, `tool` and `mcp` with the node executor registry. The text `llm` node uses the existing model gateway, parses JSON and validates the declared output schema. The `agent` node can use `createToolCallingModel`, which uses Chat Completions for most configured models and stateless Responses for Astra, then delegates every tool call to `createToolRegistry`. The model never receives credentials or calls handlers directly.

```text
Published plan -> Scheduler -> agent executor -> model.step
                                             -> Tool Registry -> local handler / MCP connector
                                             <- validated observation
                                             -> model.step ... -> structured finish
```

The loop accepts only `finish { success, summary }`, `tool { calls }` or `continue` responses. A prompt requests the finish shape, but the runtime validates it. `maxTurns`, `maxToolCalls`, token/cost usage, deadline, duplicate tool calls and call IDs are enforced by code. Missing usage stops with `USAGE_UNKNOWN`; budget overruns return named terminal reasons and keep completed observations. The workflow node stores observations and usage on failure, but failed outputs cannot satisfy downstream variable references.

`createToolCallingModel` uses a fixed five-model whitelist and server-side API keys. Function names sent to providers are short aliases (`t_0`, etc.) mapped back to application-qualified tool names. Astra uses the Responses tool-call path; other configured models use Chat Completions. Pricing is **host-supplied**, not a claim about live supplier prices; the formula turns USD per million input/output tokens into micro-USD for this Run. The adapters have fake-transport tests only; they have not been paid-tested with all five models. Upstream timeouts/cancellation do not prove remote stop or refund. Failed requests may have unknown usage and end the loop rather than silently continue.

## Tool and MCP gates

The stdio adapter connects an MCP SDK v1 client, then uses `loadMcpTools` from `@langchain/mcp-adapters` to wrap discovered tools. Only host-registered names can subsequently be invoked. The synthetic MCP server declares input schemas with Zod 3; published workflow and Tool Registry contracts remain JSON Schema validated with Ajv.

Tool identity is `appId.name@version`. Registration requires input/output JSON Schema, permission, risk and idempotency metadata. Before a handler runs, runtime checks tool existence in the caller's application, JSON input/schema, permission and risk; workflow `tool` and `mcp` nodes additionally require matching local/MCP registration source. Agent tool calls may use either source, subject to the same gates and any node-level allowlist. Only `read` tools execute automatically; `medium` and `high` produce an approval intent and invoke the handler **zero times**. This Tool Registry intent is **not** wired to the later standalone `approval` + `effect` path; there is no authorized Tool Registry write handler. Outputs are schema checked, and raw thrown errors are mapped to safe codes. Timeouts are cooperative; a non-cooperating handler can still perform a late side effect, so no write handler is registered.

`createMcpRegistry` accepts only host-allowed server IDs and application registrations. Its connector receives `serverId`, `credentialRef` and expected tools; the registry never accepts a model-generated command, URL or credential. Registered MCP tool metadata enters the same Tool Runtime gate, and each invocation closes its client in `finally`. `createStdioMcpConnector` uses the official TypeScript SDK Client and `StdioClientTransport`, checks the host catalog and discovered tool names, then maps one JSON text result back through the registered output Schema. The test launches a local synthetic MCP Server and verifies handshake, discovery, call and timeout; an abort signal triggers local Client closure. The connector uses a host-supplied process environment rather than inheriting all server secrets. It does **not** yet support remote Streamable HTTP, credential resolution, pooled sessions or full discovered-schema equivalence checks. Local closure does not prove a remote tool side effect was undone. See the [MCP SDK client guide](https://github.com/modelcontextprotocol/typescript-sdk/blob/main/docs/get-started/first-client.md) and [OpenAI Agents SDK MCP guide](https://openai.github.io/openai-agents-js/guides/mcp/).

Two synthetic applications register through the same runtime: configuration review has query/search/diff and a never-executed simulated publish intent; incident analysis has read-only logs/documents/tickets. Its documents tool uses the LangChain Community BM25 retriever over three bundled English runbooks, returning one positive-scoring match or an explicit miss. This is lexical search, not vector or production knowledge-base integration.

## Current limitations

- Run-level Token accounting sums completed LLM, Agent and Plan node outputs, including reused checkpoints; it is not a reservation and cannot bound in-flight provider charges. There is no shared tenant quota or durable cost ledger. Text retries cover explicit 429/502/503/504 responses; ambiguous network failures are not automatically replayed.
- No provider compatibility proof for native tool calls across the five models, no remote/production MCP integration, and no Tool Registry write integration. The separate approval/effect path only mutates a local synthetic table. The Nest HTTP service mounts these executors; offline fake-model tests and a local HTTP/MCP integration test cover the wiring, not paid provider compatibility.
- `node-runtime` stores partial observations in memory. They may contain request/response data, so a production Store/Trace needs classification, redaction, retention and access control.
- `pnpm demo` still only compiles, publishes and creates a Run reference. It does not exercise these executors; `node --test tools/agent.test.mjs` runs the offline fixture path.
