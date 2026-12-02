import type { Version, WorkflowNode } from './types';

export type VersionChange = { kind: 'added' | 'removed' | 'changed'; label: string };
const normalized = (value: unknown): unknown => Array.isArray(value) ? value.map(normalized)
  : value && typeof value === 'object'
    ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => [key, normalized(item)])) : value;
const same = (a: unknown, b: unknown) => JSON.stringify(normalized(a)) === JSON.stringify(normalized(b));

export function compareVersions(before: Version, after: Version): VersionChange[] {
  if (before.workflowId !== after.workflowId || !before.workflow || !after.workflow) throw Error('VERSION_COMPARE_INVALID');
  const changes: VersionChange[] = [];
  const left = before.workflow; const right = after.workflow;
  if (!same(left.inputSchema, right.inputSchema)) changes.push({ kind: 'changed', label: '流程输入契约' });
  if (!same(left.outputSchema, right.outputSchema)) changes.push({ kind: 'changed', label: '流程输出契约' });
  if (!same(left.contractMode, right.contractMode)) changes.push({ kind: 'changed', label: '节点契约模式' });
  if (!same(left.runPolicy, right.runPolicy)) changes.push({ kind: 'changed', label: '运行时长、并发与 Token 策略' });
  if (!same(left.edges, right.edges)) changes.push({ kind: 'changed', label: '节点连线与路由' });
  const beforeNodes = new Map(left.nodes.map(node => [node.id, node]));
  const afterNodes = new Map(right.nodes.map(node => [node.id, node]));
  for (const id of new Set([...beforeNodes.keys(), ...afterNodes.keys()])) {
    const old = beforeNodes.get(id); const current = afterNodes.get(id);
    if (!old) changes.push({ kind: 'added', label: `节点 ${current?.name ?? id}` });
    else if (!current) changes.push({ kind: 'removed', label: `节点 ${old.name ?? id}` });
    else for (const [key, title] of Object.entries({ name: '名称', description: '说明', type: '类型',
      config: '配置', configSchema: '输入契约', outputSchema: '输出契约', policy: '执行策略' }) as [keyof WorkflowNode, string][]) {
      if (!same(old[key], current[key])) changes.push({ kind: 'changed', label: `${current.name ?? id} · ${title}` });
    }
  }
  return changes;
}
