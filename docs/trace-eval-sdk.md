# Run Console, Trace, Eval and SDK

## What is implemented

- The NestJS Run API remains authoritative for version binding, input validation, roles and tenant scope. The React workbench only presents the published graph, Run actions and Trace. `GET /api/runs/:id/trace` returns only the caller tenant's durable `trace.span` events; a foreign Run returns 404.
- Each execution attempt starts a root Span, each executed node has a child Span, and model/tool/MCP/image/subflow calls have nested Spans. A resumed attempt has a new `attemptId` under the same `runId`. Approval suspension emits a child Span; the later decision is a separate durable approval event, not a fabricated continuous Span. Subflow internals are not merged into the parent Trace.
- Trace attributes are allowlisted: IDs, node type, model/tool identifier, status, duration, error code and reported Token/cost. Raw prompts, tool results, image bytes and approval candidates are excluded. This is a minimization layer, not a general PII detector; Run inputs/results have separate access controls and retention concerns.
- `@agent-workflow-studio/workflow-sdk` resolves `appId + workflowKey + version` against the published catalog, then opens, polls, cancels, resumes, retries and decides Runs. `WorkflowLauncher` renders primitive JSON Schema fields. Complex schemas fail closed and require a business-owned form. The two application launchers are synthetic public examples; they are **not** connected to a private business platform.

```ts
import { openWorkflow } from '@agent-workflow-studio/workflow-sdk';

const run = await openWorkflow({
  appId: 'incident-analysis-demo', workflowKey: 'incident-analysis-flow',
  version: 'v1', inputs: { symptom: 'synthetic service latency' },
});
await run.watch({
  onUpdate: value => console.log(value.status),
  onTerminal: value => console.log('terminal', value.status),
});
```

`openWorkflow()` does not start polling automatically. The browser sends same-origin session cookies; the server checks access again for every operation. `WAITING_APPROVAL` and `INTERRUPTED` stop polling but are not terminal outcomes. The React launcher can resume watching after an approval decision. For a process restart, the Run Console reloads the saved Run ID from session storage and reads server state; session storage is only a navigation hint, not persistence authority.

## Reproducible synthetic Eval

Run `pnpm eval:fixture`. `eval/cases.json` has 20 unique synthetic incident cases; the harness pairs each case with a deliberately simple deterministic classifier and a **scripted fixture** through the bounded Agent Loop. Both variants use the same expected tool mapping and grader. Reports under `.eval-runs/` contain dataset hash, pinned workflow version/hash, individual trials, outcomes, latency, observed tool calls, minimized ended Spans and their evidence IDs. This directory is ignored by Git.

The program grader reports `pass`, `fail` or `unknown` separately from Run execution status. `COMPLETED` with a wrong category/tool is `fail`; incomplete execution or missing Trace evidence is `unknown`. `toolErrorRate` counts wrong *invoked* tools; `toolOmissionRate` counts missing required calls. P95 is local harness wall time, not production latency. Synthetic Token counts are not provider usage, and absent cost is `null`, never zero.

Current single-repeat fixture report: baseline **12/20**, fixture-agent **20/20**, with zero unknown outcomes. This measures how two scripted strategies fit this synthetic set. It is **not** evidence that an LLM Agent outperforms a production baseline. A release gate would require held-out samples, repeated trials, calibrated graders/human review, real model/provider versions, measured cost and risk-specific thresholds.

## Failure and evidence boundaries

| Fault | Verified behavior | Test evidence |
| --- | --- | --- |
| Model timeout | Local AbortSignal fires; executor retains `TIME_LIMIT`. Remote stop/billing is not guaranteed. | `tools/faults.test.mjs` |
| MCP unavailable | Connection error becomes `TOOL_EXECUTION_FAILED`; private connector message is not exposed. | `tools/faults.test.mjs` |
| Invalid input/output Schema | Publish or node execution rejects; successors do not run. | `tools/runtime-hardening.test.mjs`, `tools/agent.test.mjs` |
| Expired approval | Decision rejected; no write follows. | `tools/mysql-durability.test.mjs` (MySQL) |
| UNKNOWN write | Same operation ID is read back and reconciled, not blindly repeated. | `tools/mysql-durability.test.mjs` (MySQL) |
| Recovery/replay | Completed checkpoints are reused; unfinished nodes can rerun. | `tools/recovery-runtime.test.mjs`, `tools/workflow-api.test.mjs` (MySQL) |
| Failed subflow | Parent gets `SUBFLOW_FAILED` and downstream is cancelled. | `tools/server-workflow.test.mjs` |

The Trace API is for diagnosis, not proof of business correctness. Approval decisions and state transitions are durable events; their full audit semantics are not replaced by Span visualization. Event ordering across attempts relies on timestamps and `attemptId`, not a global monotonically increasing sequence. There is no OpenTelemetry exporter, online Eval service, experiment assignment, per-provider cost ledger or multi-instance trace propagation yet.
