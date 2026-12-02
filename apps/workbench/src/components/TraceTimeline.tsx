import { useEffect, useState } from 'react';
import { Activity } from 'lucide-react';
import { request } from '../api';
import type { Run, TraceEvent, Version } from '../types';

const names: Record<string, string> = { run: '流程', node: '节点', model: '模型', tool: '工具',
  mcp: 'MCP', image: '生图', subflow: '子流程', approval: '审批挂起' };

function rows(events: TraceEvent[]) {
  const spans = new Map<string, TraceEvent & { startedAt?: number }>();
  for (const event of events) {
    const previous = spans.get(event.spanId);
    spans.set(event.spanId, event.phase === 'end'
      ? { ...previous, ...event, startedAt: previous?.startedAt ?? previous?.at ?? event.at }
      : previous?.phase === 'end' ? { ...previous, startedAt: event.at }
        : { ...event, startedAt: event.at });
  }
  const depth = (span: TraceEvent) => {
    let current = span; let count = 0;
    while (current.parentSpanId && count < 4) {
      const parent = spans.get(current.parentSpanId);
      if (!parent) break;
      count++; current = parent;
    }
    return count;
  };
  return [...spans.values()].sort((a, b) => (a.startedAt ?? a.at) - (b.startedAt ?? b.at) || a.sequence - b.sequence)
    .map(span => ({ ...span, depth: depth(span) }));
}

export function TraceTimeline({ run, version }: { run: Run | null; version: Version | null }) {
  const [events, setEvents] = useState<TraceEvent[]>([]);
  const [error, setError] = useState(false);
  useEffect(() => {
    setEvents([]); setError(false);
    if (!run?.runId) return;
    let closed = false;
    const load = () => void request<{ spans: TraceEvent[] }>(`runs/${encodeURIComponent(run.runId)}/trace`)
      .then(result => { if (!closed) { setEvents(result.spans); setError(false); } })
      .catch(() => { if (!closed) setError(true); });
    load();
    const timer = ['RUNNING', 'CANCELLING'].includes(run.status) ? window.setInterval(load, 1000) : null;
    return () => { closed = true; if (timer) window.clearInterval(timer); };
  }, [run?.runId, run?.status]);
  if (!run) return null;
  const nodeNames = new Map(version?.workflow?.nodes.map(node => [node.id, node.name ?? node.id]));
  const attempts = [...new Set(events.filter(event => event.kind === 'run' && event.phase === 'start')
    .map(event => event.attemptId))];
  return <section className="trace-timeline" aria-label="运行轨迹">
    <div className="section-subheading"><Activity size={15} />运行轨迹
      {run.parentRunId && <span>重试自 {run.parentRunId.slice(0, 8)}</span>}</div>
    {error && <p className="trace-empty" role="status">轨迹读取失败，请稍后重试。</p>}
    {!error && events.length === 0 && <p className="trace-empty">{['RUNNING', 'CANCELLING'].includes(run.status)
      ? '轨迹生成中' : '暂无轨迹'}</p>}
    {rows(events).map(span => <div key={span.spanId} className={`trace-row trace-${span.status.toLowerCase()}`}
      style={{ paddingLeft: `${8 + span.depth * 15}px` }}>
      <span className="trace-kind">{names[span.kind] ?? span.kind}</span>
      <strong>{span.kind === 'run' ? `尝试 ${attempts.indexOf(span.attemptId) + 1}`
        : span.nodeId ? nodeNames.get(span.nodeId) ?? span.nodeId : span.model ?? span.tool ?? span.workflowVersionId ?? ''}</strong>
      <span className="trace-meta">{span.phase === 'start' ? '执行中' : span.status}
        {span.durationMs !== undefined ? ` · ${span.durationMs} ms` : ''}
        {span.totalTokens !== undefined ? ` · ${span.totalTokens} Token` : ''}
        {span.costMicroUsd !== undefined ? ` · $${(span.costMicroUsd / 1_000_000).toFixed(6)}` : ''}
        {span.kind === 'model' && span.phase === 'end' && span.costMicroUsd === undefined ? ' · 成本未知' : ''}
        {span.errorCode ? ` · ${span.errorCode}` : ''}</span>
    </div>)}
  </section>;
}
