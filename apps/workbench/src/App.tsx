import { useEffect, useState } from 'react';
import { Blocks, Images, LogOut, RefreshCw, Workflow as WorkflowIcon } from 'lucide-react';
import { request } from './api';
import { RunPanel } from './components/RunPanel';
import { VersionPanel } from './components/VersionPanel';
import { WorkflowCanvas } from './components/WorkflowCanvas';
import { AssetLibrary } from './components/AssetLibrary';
import { ApplicationLaunchers } from './components/ApplicationLaunchers';
import { useRun } from './hooks/useRun';
import type { Version } from './types';

type Session = { role: string; tenantId: string };
let establishing: Promise<Session> | undefined;
function establishSession() {
  return establishing ??= request<Session>('session/guest', {}).finally(() => { establishing = undefined; });
}

export default function App() {
  const [role, setRole] = useState<string | null>(null);
  const [tenantId, setTenantId] = useState<string | null>(null);
  const [checking, setChecking] = useState(true);
  const [sessionEpoch, renew] = useState(0);
  const [versions, setVersions] = useState<Version[]>([]);
  const [accepted, setAccepted] = useState<Version[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [version, setVersion] = useState<Version | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [inputText, setInputText] = useState('{}');
  const [message, setMessage] = useState('');
  const [view, setView] = useState<'workflow' | 'assets' | 'applications'>('workflow');
  const { run, recent, busy, reset, start, cancel, resume, decide, retry, selectRun } = useRun(version, tenantId, inputText, setMessage);

  useEffect(() => {
    let closed = false;
    setChecking(true);
    void establishSession().then(session => {
      if (closed) return;
      setRole(session.role); setTenantId(session.tenantId);
    }).catch(() => { if (!closed) { setRole(null); setTenantId(null); } })
      .finally(() => { if (!closed) setChecking(false); });
    const expired = () => {
      setRole(null); setTenantId(null); setAccepted([]); setVersions([]); setSelectedId(''); setVersion(null); reset(); renew(n => n + 1);
    };
    window.addEventListener('studio-auth-expired', expired);
    return () => { closed = true; window.removeEventListener('studio-auth-expired', expired); };
  }, [sessionEpoch]);

  const refresh = async () => {
    try {
      const [response, releases] = await Promise.all([
        request<{ versions: Version[] }>('workflows/versions'), request<{ versions: Version[] }>('workflows/accepted')]);
      setVersions(response.versions);
      const available = releases.versions.filter(item => item.executionAvailable);
      setAccepted(available);
      setSelectedId(current => available.some(item => item.workflowVersionId === current) ? current : available[0]?.workflowVersionId ?? '');
      setMessage('');
    } catch (error) { setMessage((error as Error).message); }
  };
  useEffect(() => { if (role) void refresh(); }, [role]);
  useEffect(() => {
    if (!selectedId) { setVersion(null); return; }
    let cancelled = false;
    void request<Version>(`workflows/versions/${encodeURIComponent(selectedId)}`).then(data => {
      if (cancelled) return;
      setVersion(data); setSelectedNodeId(null); reset();
      const fields = data.workflow?.inputSchema.properties ?? {};
      setInputText(JSON.stringify(Object.fromEntries(Object.entries(fields).filter(([name]) =>
        data.workflow?.inputSchema.required?.includes(name)).map(([name, schema]) => [name, schema.type === 'string' ? '' : null])), null, 2));
    }).catch(error => { if (!cancelled) setMessage((error as Error).message); });
    return () => { cancelled = true; };
  }, [selectedId]);

  const selectedNode = version?.workflow?.nodes.find(item => item.id === selectedNodeId);
  if (checking) return <div className="login-view" />;
  if (!role) return <main className="login-view"><div role="alert">无法建立会话。<button onClick={() => renew(n => n + 1)}>重试</button></div></main>;
  const logout = async () => {
    try { await request('session/logout', {}); } finally {
      setRole(null); setTenantId(null); setAccepted([]); setVersions([]); setSelectedId(''); setVersion(null); reset(); renew(n => n + 1);
    }
  };
  return <div className="studio">
    <header className="topbar">
      <div className="brand"><WorkflowIcon size={21} /><span>Agent Workflow Studio</span></div>
      <nav className="top-tabs" aria-label="工作台视图">
        <button className={view === 'workflow' ? 'active' : ''} onClick={() => setView('workflow')}><WorkflowIcon size={15} />流程</button>
        <button className={view === 'applications' ? 'active' : ''} onClick={() => setView('applications')}><Blocks size={15} />应用</button>
        <button className={view === 'assets' ? 'active' : ''} onClick={() => setView('assets')}><Images size={15} />素材</button>
      </nav>
      <span className="role-label">{role === 'guest' ? '访客' : `${tenantId} · ${role}`}</span>
      <button className="icon-button" title="刷新版本" aria-label="刷新版本" onClick={() => void refresh()}><RefreshCw size={17} /></button>
      {role !== 'guest' && <button className="icon-button" title="退出登录" aria-label="退出登录" onClick={() => void logout()}><LogOut size={17} /></button>}
    </header>
    {view === 'assets' ? <AssetLibrary refreshKey={run?.runId ?? ''} />
      : view === 'applications' ? <ApplicationLaunchers accepted={accepted} canRun={role !== 'viewer'} onOpenRun={(opened, published) => {
        sessionStorage.setItem(`studio-run:${tenantId ?? 'local'}:${published.workflowVersionId}`, opened.runId);
        if (selectedId === published.workflowVersionId) void selectRun(opened.runId);
        setSelectedId(published.workflowVersionId); setView('workflow');
      }} /> : <div className="workspace">
      <VersionPanel versions={accepted} selectedId={selectedId} onSelect={setSelectedId} />
      <WorkflowCanvas version={version} run={run} message={message} onSelectNode={setSelectedNodeId} />
      <RunPanel version={version} versions={versions} run={run} recent={recent} selectedNode={selectedNode} inputText={inputText} busy={busy}
        canRun={role !== 'viewer' && version?.workflowVersionId === selectedId && accepted.some(v => v.workflowVersionId === selectedId)} canDecide={role === run?.approval?.reviewerId}
        onInput={setInputText} onStart={() => void start()} onCancel={() => void cancel()}
        onResume={() => void resume()} onDecide={value => void decide(value)} onRetry={mode => {
          void retry(mode).then(started => { if (started && started.workflowVersionId !== selectedId) setSelectedId(started.workflowVersionId); });
        }}
        onSelectRun={id => void selectRun(id)}
        onClearSelection={() => setSelectedNodeId(null)} />
    </div>}
  </div>;
}
