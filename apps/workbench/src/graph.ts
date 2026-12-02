import { MarkerType, Position, type Edge, type Node } from '@xyflow/react';
import type { Run, Version } from './types';
import { nodeStatus, statusText } from './run-snapshot';
import { nodeLabel } from './components/node-label';

export const labels: Record<string, string> = { start: '开始', end: '结束', llm: '模型', agent: 'Agent',
  tool: '工具', mcp: 'MCP', condition: '条件', transform: '转换', approval: '审批', effect: '写入', subflow: '子流程',
  artifact: '素材', image: '生图', plan: '任务拆分与汇总' };

export function graph(version: Version, run: Run | null): { nodes: Node[]; edges: Edge[] } {
  const workflow = version.workflow;
  if (!workflow) return { nodes: [], edges: [] };
  const positions = new Map<string, { x: number; y: number }>();
  for (const [level, layer] of (version.plan?.layers ?? []).entries()) {
    layer.forEach((id, column) => positions.set(id, { x: (column - (layer.length - 1) / 2) * 205, y: level * 118 }));
  }
  return {
    nodes: workflow.nodes.map((item, index) => {
      const state = nodeStatus(version, run, item.id);
      const type = labels[item.type] ?? item.type;
      const title = item.name ?? type;
      const status = statusText[state] ?? state;
      return { id: item.id, position: positions.get(item.id) ?? { x: index * 215, y: 80 },
        data: { label: nodeLabel(title, `${type} · ${item.id}`, status) },
        ariaLabel: `${title} · ${item.id}：${status}`, sourcePosition: Position.Bottom, targetPosition: Position.Top,
        className: `flow-node flow-node-${item.type} node-status-${state}` };
    }),
    edges: workflow.edges.map((edge, index) => ({ id: `edge-${index}`, source: edge.from, target: edge.to,
      label: edge.when, type: 'smoothstep', markerEnd: { type: MarkerType.ArrowClosed },
      style: { stroke: '#819c94', strokeWidth: 1.7 } })),
  };
}
