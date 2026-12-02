import { useEffect, useRef, useState, type FormEvent } from 'react';
import { createWorkflowClient, type WorkflowRun, type WorkflowVersion } from './client.js';

type Client = ReturnType<typeof createWorkflowClient>;
type Handle = Awaited<ReturnType<Client['openWorkflow']>>;
type Field = { type?: string; enum?: (string | number)[]; minLength?: number; maxLength?: number };
const clientDefault = createWorkflowClient();

export function WorkflowLauncher({ appId, workflowKey, version, title, fieldLabels = {}, client = clientDefault,
  canRun = true, onOpenRun, onTerminal }: {
  appId: string; workflowKey: string; version?: string; title: string; fieldLabels?: Record<string, string>;
  client?: Client; canRun?: boolean;
  onOpenRun?: (run: WorkflowRun, version: WorkflowVersion) => void;
  onTerminal?: (run: WorkflowRun) => void;
}) {
  const [definition, setDefinition] = useState<WorkflowVersion | null>(null);
  const [values, setValues] = useState<Record<string, string | boolean>>({});
  const [run, setRun] = useState<WorkflowRun | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const handle = useRef<Handle | null>(null);
  const watcher = useRef<AbortController | null>(null);
  useEffect(() => {
    let closed = false;
    void client.resolveVersion({ appId, workflowKey, version }).then(value => {
      if (closed) return;
      setDefinition(value);
      setValues(Object.fromEntries(Object.entries(value.workflow.inputSchema.properties ?? {})
        .map(([key, schema]) => [key, (schema as Field).type === 'boolean' ? false : ''])));
    }).catch(reason => { if (!closed) setError((reason as Error).message); });
    return () => { closed = true; watcher.current?.abort(); };
  }, [appId, workflowKey, version, client]);
  const fields = definition?.workflow.inputSchema.properties ?? {};
  const unsupported = definition?.workflow.inputSchema.type !== 'object'
    || Object.values(fields).some(value => !['string', 'integer', 'number', 'boolean'].includes((value as Field).type ?? ''));
  const watch = (active: Handle) => {
    watcher.current?.abort(); watcher.current = new AbortController();
    void active.watch({ signal: watcher.current.signal, onUpdate: setRun, onTerminal }).catch(reason => {
      if ((reason as Error).message !== 'WATCH_ABORTED') setError((reason as Error).message);
    });
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!definition || unsupported || busy) return;
    const inputs = Object.fromEntries(Object.entries(fields).flatMap(([key, schema]) => {
      const field = schema as Field; const value = values[key];
      if (value === '' && !definition.workflow.inputSchema.required?.includes(key)) return [];
      return [[key, ['integer', 'number'].includes(field.type ?? '') ? Number(value) : value]];
    }));
    setBusy(true); setError('');
    try {
      const active = await client.openWorkflow({ appId, workflowKey, version: definition.workflowVersionId, inputs });
      handle.current = active; setRun(active.started); watch(active);
    } catch (reason) { setError((reason as Error).message); }
    finally { setBusy(false); }
  };
  const decide = async (decision: 'approve' | 'reject') => {
    if (!handle.current) return;
    setBusy(true); setError('');
    try { const next = await handle.current.decide(decision, run?.approval); setRun(next); watch(handle.current); }
    catch (reason) { setError((reason as Error).message); }
    finally { setBusy(false); }
  };
  return <section className="sdk-launcher">
    <h2>{title}</h2>
    <div className="sdk-version">{definition?.workflowVersionId ?? '加载中'}</div>
    <form onSubmit={event => void submit(event)}>
      {Object.entries(fields).map(([key, schema]) => {
        const field = schema as Field; const required = definition?.workflow.inputSchema.required?.includes(key);
        return <label className="input-label" key={key}>{fieldLabels[key] ?? key}
          {field.type === 'boolean' ? <input type="checkbox" checked={Boolean(values[key])}
            onChange={event => setValues(current => ({ ...current, [key]: event.target.checked }))} />
            : field.enum ? <select value={String(values[key] ?? '')} required={required}
              onChange={event => setValues(current => ({ ...current, [key]: event.target.value }))}>
              <option value="">选择</option>{field.enum.map(item => <option key={String(item)} value={String(item)}>{String(item)}</option>)}
            </select>
              : <input type={field.type === 'number' || field.type === 'integer' ? 'number' : 'text'}
                step={field.type === 'integer' ? 1 : 'any'} minLength={field.minLength} maxLength={field.maxLength}
                required={required} value={String(values[key] ?? '')}
                onChange={event => setValues(current => ({ ...current, [key]: event.target.value }))} />}
        </label>;
      })}
      {unsupported && <p className="notice">此输入契约需要由业务方提供专用表单。</p>}
      {error && <p className="sdk-error" role="alert">{error}</p>}
      <button className="run-button" type="submit" disabled={!canRun || !definition || unsupported || busy}>执行流程</button>
    </form>
    {run && <div className="sdk-run">
      <span>{run.status} · {run.runId.slice(0, 8)}</span>
      {onOpenRun && definition && <button type="button" className="subtle-button" onClick={() => onOpenRun(run, definition)}>查看运行台</button>}
      {run.status === 'RUNNING' && <button type="button" className="subtle-button" disabled={!canRun || busy}
        onClick={() => void handle.current?.cancel().then(ack => setRun(current =>
          current?.runId === ack.runId && current.status === 'RUNNING' ? { ...current, status: ack.status } : current
        )).catch(reason => setError((reason as Error).message))}>取消</button>}
      {run.status === 'WAITING_APPROVAL' && run.approval?.status === 'PENDING' && <div className="sdk-decisions">
        <div>目标：{run.approval.target} · 基线版本 {run.approval.baselineVersion}
          <pre>{JSON.stringify(run.approval.candidate, null, 2)}</pre></div>
        <button type="button" className="subtle-button" disabled={!canRun || busy} onClick={() => void decide('approve')}>批准</button>
        <button type="button" className="subtle-button" disabled={!canRun || busy} onClick={() => void decide('reject')}>拒绝</button>
      </div>}
    </div>}
  </section>;
}
