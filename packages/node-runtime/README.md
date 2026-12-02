# Node Runtime

`src/index.mjs` implements an in-memory, single-Run DAG scheduler and an executor registry. It accepts a published workflow snapshot, validates run inputs, starts READY nodes with a per-Run concurrency cap, resolves declared variables, validates JSON outputs, and emits ordered status events. `streamSse` writes those events to a Node writable stream; no HTTP route or reconnect/replay contract exists yet.

The registry includes no-op `start`/`end` executors. All business, model, tool, approval, and condition executors must be registered by the host. The runtime does not import application code or the model gateway. `WAITING_APPROVAL` pauses this scheduler invocation; the Nest host persists pending approval and completed checkpoints and can resume in a new invocation.

See [runtime design](../../docs/scheduler.md) and `tools/runtime.test.mjs`.
