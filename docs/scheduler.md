# In-memory Scheduler and Node Runtime

## Scope

This is a single-process runtime for an already published, acyclic workflow. It is a separate API from the workflow repository's `createRun`: `startWorkflowRun({ published, registry, inputs })` actually schedules nodes, but does not persist state by itself or invoke the standalone model gateway by itself. The host supplies executors and may pass `beforeNodeComplete` plus completed `initialNodes` for checkpointing and recovery. The Nest host persists completed checkpoints in MySQL; built-in `start` and `end` executors are no-ops.

```text
Compiler -> immutable Published snapshot -> Scheduler -> Executor Registry
                                         |             |
                                         v             v
                                 in-memory NodeRun   host-defined behavior
                                         |
                                         v
                              ordered event bus -> SSE writable adapter
```

The runtime requires a published wrapper and checks its version ID and content-hash field against the attached compiled plan. The wrapper must come from a trusted repository; this check does not authenticate an arbitrary caller or rehash a forged plan. It validates workflow input, resolves only declared `$ref` paths, checks JSON-only node outputs and optional output Schema, and emits status events without raw outputs or thrown exception text.

## Scheduling contract

- A node moves `PENDING -> READY` only after all compiled prerequisites settle. Ready nodes start in compiled order up to `maxConcurrency` (1–32, default 3); the cap applies to one Run, not across processes or tenants. Opt-in `runPolicy.mode: "ordered"` instead starts one outer node in declared order and will not pass an approval pause.
- A conditional predecessor activates an edge only when its executor returns a matching `route`. Multiple incoming edges are an **OR activation join** after all structural predecessors settle. An explicit `dependsOn` is an **AND requirement** and must have `COMPLETED` predecessors. Unselected branches become `SKIPPED` and have no outputs.
- `failurePolicy: 'terminate'` aborts the Run after one node fails, prevents new dispatches and marks pending/ready nodes `CANCELLED`. Already-started executors receive an `AbortSignal` and are awaited; abort does not prove an external operation or its billing stopped.
- An executor that ignores `AbortSignal` can delay the Run terminal status indefinitely. A hard deadline, external reconciliation and durable cancellation record are not implemented.
- `failurePolicy: 'skip_dependents'` lets independent branches finish. A branch with no live incoming edge becomes `SKIPPED`; the final Run is `FAILED` if any node failed, even if another branch reached `end`.
- `WAITING_APPROVAL` is a scheduler pause; the Nest host now persists an approval request before this transition and exposes a bound decision/resume path for the separate `approval` node. The scheduler itself remains generic and does not authorize writes. A normal completion requires all nodes to reach terminal states and no failed node.

`transitionNode` enforces `PENDING/READY/RUNNING/WAITING_APPROVAL/COMPLETED/FAILED/SKIPPED/CANCELLED` transitions. The Scheduler owns transitions; executors return `{ outputs, route? }` or `{ waitForApproval: true }` and cannot directly mutate node state.

## Executor and variable contract

```js
import { createWorkflowRepository } from './packages/workflow-core/src/index.mjs';
import { createExecutorRegistry, startWorkflowRun } from './packages/node-runtime/src/index.mjs';

const workflow = {
  id: 'example-flow',
  inputSchema: { type: 'object', properties: { request: { type: 'string' } }, required: ['request'] },
  outputSchema: { type: 'object' },
  nodes: [
    { id: 'start', type: 'start' },
    { id: 'work', type: 'tool', config: { text: { $ref: 'inputs.request' } } },
    { id: 'end', type: 'end' },
  ],
  edges: [{ from: 'start', to: 'work' }, { from: 'work', to: 'end' }],
};
const repository = createWorkflowRepository();
repository.saveDraft(workflow);
const published = repository.publish(workflow.id);
const registry = createExecutorRegistry({
  tool: async ({ config, signal }) => {
    if (signal.aborted) throw Error('cancelled');
    return { outputs: { echo: config.text } };
  },
});
const handle = startWorkflowRun({ published, registry, inputs: { request: 'hello' }, maxConcurrency: 2 });
const events = (async () => { for await (const event of handle.events) console.log(event); })();
const result = await handle.completion;
await events;
console.log(result.status); // COMPLETED
```

The example's `tool` is an in-memory test executor, not a network tool or authorization boundary. References support `inputs.<field>`, `nodes.<id>.outputs.<field>`, `run.id`, `run.versionId`, and host-supplied `run.metadata.<field>`. Missing or skipped outputs fail the consumer node; expressions and JavaScript evaluation are unsupported.

## Events and limits

`handle.events` is one live async consumer per Run. The event bus increments `sequence` synchronously for every Run/NodeRun status transition. `encodeSse` creates `id/event/data` frames, and `streamSse(events, writable)` writes them with backpressure support. The Nest service exposes polling endpoints for Run status, but **no HTTP SSE endpoint, multi-subscriber broadcast, retained event log, Last-Event-ID replay or cross-restart continuity**. A disconnected consumer does not automatically cancel the Run; the host must call `handle.cancel()` when that is the desired policy.

The event queue is in memory and has no size cap. Large runs or a stalled consumer can increase memory usage; this adapter is not a production event-delivery service.

Tests in `tools/runtime.test.mjs` cover overlap and the cap, dependency waiting, condition skip/OR join, both failure policies, cooperative cancellation, variable resolution, approval pause, invalid output, and SSE order. They use fake executors and do not prove production-grade scheduling, external side-effect safety, distributed leases or model/tool integration.
