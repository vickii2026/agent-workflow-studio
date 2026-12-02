import { useEffect, useRef, useState } from 'react';
import { request } from '../api';
import { readRunSnapshot } from '../run-snapshot';
import type { Run, RunSummary, Version } from '../types';

export function useRun(version: Version | null, tenantId: string | null, inputText: string, onError: (message: string) => void) {
  const [runId, setRunId] = useState('');
  const [run, setRun] = useState<Run | null>(null);
  const [busy, setBusy] = useState(false);
  const [recent, setRecent] = useState<RunSummary[]>([]);
  const selection = useRef(0);
  const decisionId = useRef<{ key: string; value: string } | null>(null);
  const versionRef = useRef(version?.workflowVersionId);
  versionRef.current = version?.workflowVersionId;
  const keyFor = (versionId: string) => `studio-run:${tenantId ?? 'local'}:${versionId}`;
  const remember = (id: string, versionId = versionRef.current) => {
    if (versionId) sessionStorage.setItem(keyFor(versionId), id);
  };
  const refreshRecent = async () => {
    const data = await request<{ runs: RunSummary[] }>('runs');
    setRecent(data.runs.filter(item => item.workflowVersionId === versionRef.current));
  };
  useEffect(() => { if (version?.workflowVersionId) void refreshRecent().catch(() => {}); }, [version?.workflowVersionId]);
  useEffect(() => {
    if (!version?.workflowVersionId) return;
    const remembered = sessionStorage.getItem(keyFor(version.workflowVersionId));
    if (remembered) void selectRun(remembered);
  }, [version?.workflowVersionId, tenantId]);
  useEffect(() => {
    if (!runId || !run || !['RUNNING', 'CANCELLING'].includes(run.status)) return;
    const controller = new AbortController();
    let timer: number;
    const poll = async () => {
      try {
        const value = await readRunSnapshot(runId, controller.signal);
        if (!controller.signal.aborted && value.workflowVersionId === versionRef.current) {
          setRun(current => current?.runId === runId ? value : current);
          setRecent(items => items.map(item => item.runId === value.runId ? { ...item, status: value.status } : item));
        }
      } catch (error) { if (!controller.signal.aborted) onError((error as Error).message); }
      if (!controller.signal.aborted) timer = window.setTimeout(poll, 500);
    };
    void poll();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [runId, run?.status, onError]);

  const reset = () => { selection.current++; setRun(null); setRunId(''); setRecent([]); };
  const start = async () => {
    if (!version) return;
    let inputs: unknown;
    try { inputs = JSON.parse(inputText); }
    catch { onError('输入必须是有效 JSON'); return; }
    setBusy(true); onError('');
    try {
      const started = await request<Run>('runs', { workflowVersionId: version.workflowVersionId, inputs, requireAccepted: true });
      if (started.workflowVersionId === versionRef.current) { setRun(started); setRunId(started.runId); remember(started.runId); }
      void refreshRecent().catch(() => {});
    } catch (error) { onError((error as Error).message); }
    finally { setBusy(false); }
  };
  const cancel = async () => {
    if (!runId) return;
    try {
      const result = await request<{ status: string }>(`runs/${encodeURIComponent(runId)}/cancel`, {});
      setRun(current => current?.runId === runId ? { ...current, status: result.status } : current);
    } catch (error) { onError((error as Error).message); }
  };
  const resume = async () => {
    if (!runId) return;
    setBusy(true);
    try { setRun(await request<Run>(`runs/${encodeURIComponent(runId)}/resume`, {})); }
    catch (error) { onError((error as Error).message); }
    finally { setBusy(false); }
  };
  const decide = async (decision: 'approve' | 'reject') => {
    if (!runId || !run?.approval) return;
    const key = `${run.approval.approvalId}:${decision}`;
    if (decisionId.current?.key !== key) decisionId.current = { key, value: crypto.randomUUID() };
    setBusy(true); onError('');
    try {
      const value = await request<Run>(`runs/${encodeURIComponent(runId)}/decision`, {
        approvalId: run.approval.approvalId, requestId: decisionId.current.value, decision,
        candidateHash: run.approval.candidateHash, baselineVersion: run.approval.baselineVersion,
      });
      setRun(value); decisionId.current = null;
      void refreshRecent().catch(() => {});
    } catch (error) { onError((error as Error).message); }
    finally { setBusy(false); }
  };
  const retry = async (mode: 'snapshot' | 'latest' = 'snapshot') => {
    if (!runId) return;
    setBusy(true); onError('');
    try {
      const started = await request<Run>(`runs/${encodeURIComponent(runId)}/retry`, { mode: mode === 'latest' ? 'accepted' : mode });
      remember(started.runId, started.workflowVersionId);
      if (started.workflowVersionId === versionRef.current) { setRun(started); setRunId(started.runId); }
      void refreshRecent().catch(() => {});
      return started;
    } catch (error) { onError((error as Error).message); }
    finally { setBusy(false); }
  };
  const selectRun = async (id: string) => {
    if (!id) { reset(); return; }
    const token = ++selection.current;
    try {
      const value = await readRunSnapshot(id);
      if (token !== selection.current) return;
      if (value.workflowVersionId === versionRef.current) { setRun(value); setRunId(id); remember(id); }
    } catch (error) {
      if (token !== selection.current) return;
      if (versionRef.current) sessionStorage.removeItem(keyFor(versionRef.current));
      onError((error as Error).message);
    }
  };
  return { run, recent, busy, reset, start, cancel, resume, decide, retry, selectRun };
}
