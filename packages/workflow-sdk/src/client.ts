type WorkflowNode = { id: string; type: string };
export type WorkflowVersion = { workflowId: string; workflowVersionId: string; executionAvailable?: boolean;
  workflow: { inputSchema: { type?: string; properties?: Record<string, unknown>; required?: string[] }; nodes?: WorkflowNode[] } };
export type WorkflowRun = { runId: string; workflowVersionId: string; status: string;
  approval?: { approvalId: string; candidateHash: string; baselineVersion: number; status: string;
    target: string; candidate: unknown } };
export type WorkflowSpec = { appId: string; workflowKey: string; version?: string; inputs: Record<string, unknown> };
type WatchOptions = { signal?: AbortSignal; intervalMs?: number;
  onUpdate?: (run: WorkflowRun) => void; onTerminal?: (run: WorkflowRun) => void };
const terminal = new Set(['COMPLETED', 'FAILED', 'TIMED_OUT', 'CANCELLED']);
const suspended = new Set(['WAITING_APPROVAL', 'INTERRUPTED', 'PERSISTENCE_ERROR']);

export function createWorkflowClient({ baseUrl = '/api', fetchImpl = fetch }: {
  baseUrl?: string; fetchImpl?: typeof fetch } = {}) {
  const request = async <T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> => {
    const response = await fetchImpl(`${baseUrl.replace(/\/$/, '')}/${path}`, {
      method: body === undefined ? 'GET' : 'POST', credentials: 'same-origin',
      headers: { Accept: 'application/json', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal,
    });
    let value: Record<string, unknown>;
    try { value = await response.json() as Record<string, unknown>; }
    catch { throw Error('WORKFLOW_RESPONSE_INVALID'); }
    if (!response.ok) throw Error(typeof value.code === 'string' ? value.code : 'WORKFLOW_REQUEST_FAILED');
    return value as T;
  };
  const getRun = (runId: string, signal?: AbortSignal) => request<WorkflowRun>(`runs/${encodeURIComponent(runId)}`, undefined, signal);
  const watchRun = async (runId: string, options: WatchOptions = {}) => {
    const interval = Math.max(100, Math.min(options.intervalMs ?? 500, 10_000));
    while (!options.signal?.aborted) {
      let run: WorkflowRun;
      try { run = await getRun(runId, options.signal); }
      catch (error) { if (options.signal?.aborted) throw Error('WATCH_ABORTED'); throw error; }
      if (options.signal?.aborted) throw Error('WATCH_ABORTED');
      options.onUpdate?.(run);
      if (options.signal?.aborted) throw Error('WATCH_ABORTED');
      if (terminal.has(run.status)) { options.onTerminal?.(run); return run; }
      if (suspended.has(run.status)) return run;
      await new Promise<void>(resolve => {
        const timer = setTimeout(done, interval);
        function done() { clearTimeout(timer); options.signal?.removeEventListener('abort', done); resolve(); }
        options.signal?.addEventListener('abort', done, { once: true });
      });
    }
    throw Error('WATCH_ABORTED');
  };
  const resolveVersion = async ({ appId, workflowKey, version }: Omit<WorkflowSpec, 'inputs'>) => {
    if (!appId || !workflowKey) throw Error('WORKFLOW_SELECTION_REQUIRED');
    const [{ applications }, { versions }] = await Promise.all([
      request<{ applications: { appId: string; workflowId: string }[] }>('catalog'),
      request<{ versions: { workflowId: string; workflowVersionId: string; executionAvailable?: boolean }[] }>('workflows/accepted'),
    ]);
    if (!applications.some(item => item.appId === appId && item.workflowId === workflowKey)) {
      throw Error('WORKFLOW_NOT_IN_APPLICATION');
    }
    const choices = versions.filter(item => item.workflowId === workflowKey && item.executionAvailable)
      .sort((a, b) => Number(b.workflowVersionId.split(':v').at(-1)) - Number(a.workflowVersionId.split(':v').at(-1)));
    const chosen = version ? choices.find(item => item.workflowVersionId === version
      || item.workflowVersionId === `${workflowKey}:${version}`) : choices[0];
    if (!chosen) throw Error('WORKFLOW_VERSION_NOT_FOUND');
    return request<WorkflowVersion>(`workflows/versions/${encodeURIComponent(chosen.workflowVersionId)}`);
  };
  const openWorkflow = async (spec: WorkflowSpec, callbacks: WatchOptions = {}) => {
    const version = await resolveVersion(spec);
    const started = await request<WorkflowRun>('runs', { workflowVersionId: version.workflowVersionId, inputs: spec.inputs, requireAccepted: true });
    callbacks.onUpdate?.(started);
    return {
      version, runId: started.runId, started,
      getRun: () => getRun(started.runId),
      watch: (options: WatchOptions = callbacks) => watchRun(started.runId, options),
      cancel: () => request<{ runId: string; status: 'CANCELLING' }>(`runs/${encodeURIComponent(started.runId)}/cancel`, {}),
      resume: () => request<WorkflowRun>(`runs/${encodeURIComponent(started.runId)}/resume`, {}),
      retry: (mode: 'snapshot' | 'latest' = 'snapshot') => request<WorkflowRun>(`runs/${encodeURIComponent(started.runId)}/retry`, { mode: mode === 'latest' ? 'accepted' : mode }),
      decide: async (decision: 'approve' | 'reject', reviewed: WorkflowRun['approval'], requestId = crypto.randomUUID()) => {
        if (reviewed?.status !== 'PENDING') throw Error('APPROVAL_NOT_PENDING');
        return request<WorkflowRun>(`runs/${encodeURIComponent(started.runId)}/decision`, {
          approvalId: reviewed.approvalId, candidateHash: reviewed.candidateHash,
          baselineVersion: reviewed.baselineVersion, decision, requestId,
        });
      },
    };
  };
  return { resolveVersion, openWorkflow, getRun, watchRun };
}

export const openWorkflow = (spec: WorkflowSpec, callbacks?: WatchOptions) =>
  createWorkflowClient().openWorkflow(spec, callbacks);
