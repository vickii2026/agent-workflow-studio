# Workflow API

NestJS application on `127.0.0.1:4346`. `main.ts` exposes authenticated catalog, compile, publish, version lookup, run, status, cancel and resume endpoints. `workflow-service.mjs` handles definitions, `run-service.mjs` handles execution, and `runtime-factory.mjs` binds the reusable platform packages to synthetic Tool/MCP/Model adapters. The Sequelize store composes run durability and asset storage in MySQL. No platform package imports an application.

Local setup: `pnpm db:setup-local` (optional), `pnpm auth:init-local`, `pnpm db:init`, `pnpm db:seed`, then `pnpm dev:api`. Credentials stay in ignored `.env.local`. `db:init` uses Sequelize `sync()` for local development only; the server never creates tables at startup. A failed MySQL connection prevents startup, with no memory fallback.

API routes:

| Method | Path | Meaning |
| --- | --- | --- |
| GET | `/api/health` | Process liveness, not database readiness. |
| POST | `/api/session/guest` | Same-origin visitor bootstrap; preserve a valid session or issue a new isolated guest cookie. |
| GET | `/api/workflows/accepted` | One accepted release per workflow, filtered by guest policy. |
| POST | `/api/session` | Exchange a role token for a signed HttpOnly cookie. |
| GET/POST | `/api/session`, `/api/session/logout` | Inspect session / clear browser cookie. |
| GET | `/api/catalog` | Registered synthetic application metadata. |
| GET | `/api/workflows/versions` | Recent published versions and execution availability. |
| GET | `/api/workflows/versions/:id` | Immutable workflow and compiled plan. |
| POST | `/api/workflows/validate` | Compile `{ "workflow": ... }` without publishing. |
| POST | `/api/workflows/publish` | Admin-only compile and atomic publish. |
| POST | `/api/runs` | Start `{ "workflowVersionId": ..., "inputs": ... }`. |
| GET | `/api/runs` | List recent runs. |
| GET | `/api/runs/:id` | Poll persisted run status/result. |
| POST | `/api/runs/:id/cancel` | Cancel an active run in this process. |
| GET | `/api/runs/:id/events` | Persisted state events for inspection; not a complete audit log. |
| GET | `/api/runs/:id/nodes` | Persisted node execution records. |
| POST | `/api/runs/:id/resume` | Operator-only explicit resume from completed-node checkpoints. |
| POST | `/api/runs/:id/decision` | Approve/reject a pending synthetic approval with request ID and pinned evidence. |
| POST | `/api/runs/:id/retry` | Create a linked new Run using `snapshot` or strictly compatible `latest`. |

GET endpoints need viewer; start/cancel/resume/decision/retry need operator; validate/publish need admin. CLI clients may use `Authorization: Bearer <role token>`. Browser sessions use short-lived signed cookies, and writes reject untrusted `Origin`. The API executes `llm/agent/plan/tool/mcp` through the shared runtime; only read-risk tools run automatically. The separate `approval` and `effect` nodes protect only a local synthetic target. Completed nodes are persisted before successors start. Approval decisions and their completed checkpoints commit together. Resume is explicit, single-process and at-least-once for unfinished nodes; no cross-instance lease, remote write exactly-once or full event replay is claimed. See `docs/run-durability.md`. Do not expose this API to a public network.
