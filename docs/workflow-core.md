# Workflow Core: Compiler and Versioning

## Scope

This directory is a standalone, synthetic public project. This document describes the `workflow-core` package: its compiler accepts JSON-only workflow definitions and emits a frozen execution plan. The compiler itself does not run nodes, connect to external systems, or publish a service; the current repository also contains a separate Scheduler and Nest host.

The two registrations in `demos/` are independent examples. Their `toolProvider` and `policyAdapter` exports remain placeholder interfaces and deny execution; the Nest host separately registers synthetic read-only tools and runs their workflows. This proves the compiler has no business-specific branches, but does **not** prove that the placeholder Provider/Policy interfaces are wired into the running service.

## Compile Contract

`compileWorkflow(workflow, { resolveSubflow })` validates the input/output JSON Schemas, node IDs/types, endpoints, explicit dependencies, conditional edges, variable references, subflow references, acyclicity, reachability from the unique start, and a path from each node to an end. A subflow must name an immutable `workflowVersionId`; the resolver must return that exact published version, and logical workflow ancestry is checked for recursion. It produces deterministic topological layers and a SHA-256 content hash over canonical JSON. Node retry/timeout/budget policies have compile-time bounds; runtime enforcement belongs to a later layer.

Variables use explicit objects such as `{ "$ref": "inputs.request" }` or `{ "$ref": "nodes.previous.outputs.result" }`. The compiler checks declaration and dependency ancestry without running JavaScript or evaluating expressions. A structural dependency does not prove a value will exist after a conditional branch; runtime resolution must handle skipped nodes.

`createWorkflowRepository()` stores mutable drafts separately from deeply frozen published snapshots. Each publish creates a new `workflowVersionId`; `createRun(versionId)` rejects a draft reference, and `getRunPlan(runId)` resolves the original published version after a new draft is saved. This repository is in-memory only: it does not survive restart, serialize concurrent publishers, provide checkpoints, or execute runs.

## Review Boundaries

- A valid DAG is not a parallel scheduler. `workflow-core` does not schedule; the separate `node-runtime` package now handles readiness, concurrency, condition skipping, failure propagation, cancellation, and optional checkpoint callbacks. The Nest host persists completed-node checkpoints in MySQL.
- A Provider/Policy registration shape is not a functioning integration. Those example exports return `NOT_IMPLEMENTED` or deny authorization; the Nest host currently wires synthetic tools through `runtime-factory.mjs` instead.
- The public root has no dependencies on the private study workspace. Its privacy script blocks known internal markers, local absolute paths, obvious secrets, binaries, and imports escaping this directory. Manual review remains mandatory before publishing.
- This repository is separate from the private study workspace. Publish only this repository root; review the files and Git history before making it public.

## Interview Practice

**Question:** How would you keep a workflow engine reusable across different applications?

**Key points:** Compile only nodes/edges/versions; opaque schema-checked business input; provider and policy injection; dependency direction; second application as a falsification test.

**Oral answer:** I separate the graph's control flow from application semantics. The compiler checks graph validity without interpreting an application's resource IDs, and the Nest host stores published versions and runs them through a separate scheduler. Two unrelated synthetic applications compile against the same core, and import-boundary tests prevent the core from importing application code. Their current read-only tools are registered server-side; the exported Provider/Policy interfaces are still placeholders, so I would not claim a general plug-in integration mechanism is finished.

**Question:** Why is publishing a valid DAG not enough to claim reliable execution?

**Key points:** Compilation versus scheduling; immutable version binding; ready-state and concurrency; side-effect uncertainty; checkpoints and trace.

**Oral answer:** Compilation prevents invalid references and cycles, but it cannot guarantee that a runner schedules ready nodes safely or recovers from partial failure. A Run must pin a published version; the current scheduler adds bounded concurrency, explicit skip/failure propagation, and completed-node checkpoints supplied by the Nest host. Unfinished nodes may run again after recovery, so read-only tools and model calls can repeat; an uncertain write would require idempotency and reconciliation rather than blind replay. Trace, multi-instance leases, and write recovery are not delivered here.

References: [LangGraph Workflows and agents](https://docs.langchain.com/oss/javascript/langgraph/workflows-agents), [Thinking in LangGraph](https://docs.langchain.com/oss/javascript/langgraph/thinking-in-langgraph). The examples here are independently written, not copied from those guides.
