import { Check, CircleStop, Play, RotateCcw, X } from 'lucide-react';
import { labels } from '../graph';
import { nodeStatus, statusText } from '../run-snapshot';
import { VersionDiff } from './VersionDiff';
import { TraceTimeline } from './TraceTimeline';
import type { Run, RunSummary, Version, WorkflowNode } from '../types';

const failureText: Record<string, string> = { INVALID_NODE_INPUT: '节点输入不符合契约', INVALID_NODE_OUTPUT: '节点输出不符合契约',
  INVALID_LLM_OUTPUT: '模型返回的结构不合法', MODEL_NOT_CONFIGURED: '模型密钥未配置',
  MODEL_RATE_LIMITED: '模型服务限流', MODEL_UPSTREAM_ERROR: '模型服务失败', MODEL_TIMEOUT: '模型调用超时',
  TOKEN_LIMIT: '单节点 Token 上限', RUN_TOKEN_LIMIT: '整条流程 Token 上限',
  CONTEXT_WINDOW_EXCEEDED: '输入与预留输出超过单次模型窗口', MODEL_UNAVAILABLE: '模型服务暂不可用',
  TOOL_TIMEOUT: '工具调用超时', TOOL_EXECUTION_FAILED: '工具调用失败', IMAGE_TIMEOUT: '生图服务超时',
  CHECKPOINT_FAILED: '检查点写入失败' };

export function RunPanel({ version, versions, run, recent, selectedNode, inputText, busy, canRun, onInput,
  canDecide, onStart, onCancel, onResume, onDecide, onRetry, onSelectRun, onClearSelection }: {
  version: Version | null; versions: Version[]; run: Run | null; recent: RunSummary[]; selectedNode: WorkflowNode | undefined;
  inputText: string; busy: boolean; canRun: boolean; canDecide: boolean; onInput: (value: string) => void;
  onStart: () => void; onCancel: () => void; onResume: () => void;
  onDecide: (value: 'approve' | 'reject') => void; onRetry: (mode: 'snapshot' | 'latest') => void;
  onSelectRun: (id: string) => void; onClearSelection: () => void;
}) {
  return <aside className="detail-panel">
    <div className="section-heading">{selectedNode ? '节点详情' : '运行'}</div>
    {version?.workflowId === 'quiz-creation-demo' && run?.workflowVersionId === version.workflowVersionId &&
      <QuizEvidence outputs={run?.result?.nodes.diagnose?.outputs} />}
    {selectedNode ? <div className="detail-content">
      <div className="detail-row"><span>节点</span><strong>{selectedNode.name ?? selectedNode.id}</strong></div>
      {selectedNode.name && <div className="detail-row"><span>标识</span><strong>{selectedNode.id}</strong></div>}
      <div className="detail-row"><span>类型</span><strong>{labels[selectedNode.type] ?? selectedNode.type}</strong></div>
      {selectedNode.description && <p className="node-description">{selectedNode.description}</p>}
      <div className="detail-row"><span>状态</span><strong>{statusText[nodeStatus(version, run, selectedNode.id)] ?? '状态未知'}</strong></div>
      {run?.result?.nodes[selectedNode.id]?.code && <div className="detail-row"><span>错误码</span>
        <strong>{failureText[run.result.nodes[selectedNode.id].code!] ?? run.result.nodes[selectedNode.id].code}</strong></div>}
      <div className="detail-block"><span>配置</span><pre>{JSON.stringify(selectedNode.config ?? {}, null, 2)}</pre></div>
      <div className="detail-block"><span>输入校验</span><pre>{JSON.stringify(selectedNode.configSchema ?? { type: 'object' }, null, 2)}</pre></div>
      <div className="detail-block"><span>结构化输出</span><pre>{JSON.stringify(selectedNode.outputSchema ?? { type: 'object' }, null, 2)}</pre></div>
      {run?.result?.nodes[selectedNode.id]?.outputs != null && <div className="detail-block"><span>输出</span>
        <pre>{JSON.stringify(run.result.nodes[selectedNode.id].outputs, null, 2)}</pre></div>}
      <button className="subtle-button" onClick={onClearSelection}>返回运行</button>
    </div> : <div className="detail-content">
      <div className="detail-row"><span>版本</span><strong>{version?.workflowVersionId ?? '-'}</strong></div>
      <div className="detail-row"><span>执行状态</span><strong>{statusText[run?.status ?? ''] ?? '未运行'}</strong></div>
      {version && <VersionDiff version={version} versions={versions} />}
      {version?.workflow?.runPolicy && <div className="detail-row"><span>运行上限</span>
        <strong>{Math.round((version.workflow.runPolicy.maxDurationMs ?? 600000) / 1000)} 秒 · {version.workflow.runPolicy.maxTokens ?? 100000} Token · {version.workflow.runPolicy.maxConcurrency ?? 3} 并发</strong></div>}
      {run?.result?.usage && <div className="detail-row"><span>Token</span><strong>{run.result.usage.totalTokens}</strong></div>}
      {run?.parentRunId && <div className="detail-row"><span>原运行</span><strong>{run.parentRunId}</strong></div>}
      {recent.length > 0 && <label className="input-label">历史运行
        <select value={run?.runId ?? ''} onChange={event => onSelectRun(event.target.value)}>
          <option value="">选择运行</option>
          {recent.map(item => <option key={item.runId} value={item.runId}>{item.runId.slice(0, 8)} · {item.status}</option>)}
        </select></label>}
      {version && !version.executionAvailable && <p className="notice">此版本仅供查看，执行器尚未接入。</p>}
      <label className="input-label">输入 JSON<textarea value={inputText} onChange={event => onInput(event.target.value)}
        spellCheck={false} rows={7} disabled={!version?.executionAvailable || run?.status === 'RUNNING'} /></label>
      <div className="run-actions"><button className="run-button" disabled={!canRun || !version?.executionAvailable || busy || run?.status === 'RUNNING'}
        onClick={onStart}><Play size={16} />执行</button>
        <button className="icon-button" title="取消运行" aria-label="取消运行" disabled={!canRun || run?.status !== 'RUNNING'}
          onClick={onCancel}><CircleStop size={18} /></button></div>
      {['INTERRUPTED', 'PERSISTENCE_ERROR'].includes(run?.status ?? '') && <button className="subtle-button" disabled={!canRun || busy}
        onClick={onResume}><RotateCcw size={15} />恢复运行</button>}
      {['FAILED', 'TIMED_OUT', 'CANCELLED'].includes(run?.status ?? '') && <div className="retry-actions">
        <button className="subtle-button" disabled={!canRun || busy}
          onClick={() => onRetry('snapshot')}><RotateCcw size={15} />按原版本重试</button>
        <button className="subtle-button" disabled={!canRun || busy}
          onClick={() => onRetry('latest')}><RotateCcw size={15} />按最新兼容版本重试</button>
      </div>}
      {run?.approval?.status === 'PENDING' && <div className="approval-panel">
        <div className="section-subheading">待确认 · {run.approval.nodeId}</div>
        <div className="detail-row"><span>目标</span><strong>{run.approval.target}</strong></div>
        <div className="detail-row"><span>基线</span><strong>{run.approval.baselineVersion}</strong></div>
        <div className="detail-block"><span>待批准内容</span>
          <pre>{JSON.stringify(run.approval.candidate, null, 2)}</pre></div>
        <div className="detail-row"><span>候选摘要</span><strong>{run.approval.candidateHash}</strong></div>
        <div className="detail-row"><span>截止时间</span><strong>{new Date(run.approval.expiresAt).toLocaleString()}</strong></div>
        <div className="run-actions"><button className="run-button" disabled={!canDecide || busy}
          onClick={() => onDecide('approve')}><Check size={15} />批准</button>
          <button className="subtle-button" disabled={!canDecide || busy}
            onClick={() => onDecide('reject')}><X size={15} />拒绝</button></div>
      </div>}
      {run?.result && <div className="run-result"><div className="section-subheading">节点结果</div>
        {Object.entries(run.result.nodes).map(([id, node]) => <div key={id} className="result-row"><span>{id}{node.code ? ` · ${failureText[node.code] ?? node.code}` : ''}</span>
          <strong className={`result-${node.status.toLowerCase()}`}>{statusText[node.status] ?? node.status}</strong></div>)}</div>}
      <TraceTimeline run={run} version={version} />
    </div>}
  </aside>;
}

function QuizEvidence({ outputs }: { outputs: unknown }) {
  const report = (outputs as { result?: { pass?: boolean; issues?: { rule: string; path: string }[] } } | null)?.result;
  if (typeof report?.pass !== 'boolean') return null;
  const issue = report.issues?.[0];
  const reasons: Record<string, string> = { DUPLICATE_DIMENSION: '同题选项重复使用维度', UNKNOWN_DIMENSION: '选项引用未定义的维度',
    INVALID_RESULT: '结果与维度映射或文案不合格', INVALID_SHAPE: '题目字段不合格' };
  return <div className="detail-content"><strong>{report.pass ? '题目规则校验通过' : '题目未通过，不予入库'}</strong>
    {issue && <p>{reasons[issue.rule] ?? issue.rule} · <code>{issue.path || '/'}</code></p>}</div>;
}
