export type WorkflowNode = { id: string; type: string; name?: string; description?: string;
  config?: Record<string, unknown>; configSchema?: Record<string, unknown>;
  outputSchema?: Record<string, unknown>; policy?: Record<string, unknown> };
export type Definition = {
  id: string; name?: string; description?: string;
  inputSchema: { properties?: Record<string, { type?: string }>; required?: string[] };
  outputSchema?: Record<string, unknown>; contractMode?: 'strict';
  runPolicy?: { maxConcurrency?: number; maxDurationMs?: number; maxTokens?: number };
  nodes: WorkflowNode[];
  edges: { from: string; to: string; when?: string }[];
};
export type Version = {
  workflowVersionId: string; workflowId: string; name?: string; contentHash: string; publishedAt: string;
  executionAvailable?: boolean; workflow?: Definition; plan?: { layers: string[][] };
};
export type Run = {
  runId: string; workflowVersionId: string; parentRunId?: string | null; status: string;
  liveNodes?: Record<string, string>;
  approval?: { approvalId: string; nodeId: string; reviewerId: string; target: string;
    candidate: unknown; candidateHash: string; baselineVersion: number; expiresAt: string; status: string };
  result?: { nodes: Record<string, { status: string; outputs: unknown; code?: string | null }>;
    usage?: { totalTokens: number } } | null;
};
export type RunSummary = Pick<Run, 'runId' | 'workflowVersionId' | 'status'> & { createdAt?: string };
export type TraceEvent = { sequence: number; attemptId: string; spanId: string; parentSpanId: string | null;
  kind: string; phase: 'start' | 'end'; status: string; at: number; durationMs?: number;
  nodeId?: string; nodeType?: string; model?: string; tool?: string; workflowVersionId?: string;
  inputTokens?: number; outputTokens?: number; totalTokens?: number; costMicroUsd?: number; errorCode?: string };
