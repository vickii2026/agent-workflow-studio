import { request } from './api';
import type { Run, Version } from './types';

export const statusText: Record<string, string> = {
  IDLE: '未运行', PENDING: '待执行', READY: '已就绪', RUNNING: '执行中', COMPLETED: '已完成',
  FAILED: '失败', SKIPPED: '已跳过', CANCELLED: '已取消', WAITING_APPROVAL: '等待审批',
  CANCELLING: '取消中', INTERRUPTED: '等待恢复', TIMED_OUT: '已超时', PERSISTENCE_ERROR: '持久化异常', UNKNOWN: '状态未知',
};
const active = (s: string) => s === 'RUNNING' || s === 'CANCELLING';
const needsProjection = (r: Run) => !r.result || active(r.status) || ['INTERRUPTED', 'PERSISTENCE_ERROR'].includes(r.status);

export async function readRunSnapshot(id: string, signal?: AbortSignal, read = request): Promise<Run> {
  const path = 'runs/' + encodeURIComponent(id);
  const run = await read<Run>(path, undefined, signal);
  if (!needsProjection(run)) return run;
  const { nodes } = await read<{ nodes: { nodeId: string; status: string }[] }>(path + '/nodes', undefined, signal);
  return { ...run, liveNodes: Object.fromEntries(nodes.map(n => [n.nodeId, n.status])) };
}

export function nodeStatus(version: Pick<Version, 'workflowVersionId'> | null, run: Run | null, id: string): string {
  if (!run || run.workflowVersionId !== version?.workflowVersionId) return 'IDLE';
  const state = needsProjection(run) ? run.liveNodes?.[id] : run.result?.nodes[id]?.status;
  if ((run.status === 'INTERRUPTED' || run.status === 'PERSISTENCE_ERROR') && ['RUNNING', 'READY'].includes(state ?? '')) return run.status;
  return state ?? (active(run.status) ? 'PENDING' : 'UNKNOWN');
}
