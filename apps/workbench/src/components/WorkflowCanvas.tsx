import { useEffect, useMemo, useRef, type CSSProperties } from 'react';
import { Background, Controls, ReactFlow, type ReactFlowInstance } from '@xyflow/react';
import { GitBranch } from 'lucide-react';
import { graph } from '../graph';
import type { Run, Version } from '../types';

export function WorkflowCanvas({ version, run, message, onSelectNode }: {
  version: Version | null; run: Run | null; message: string; onSelectNode: (id: string | null) => void;
}) {
  const flowRef = useRef<ReactFlowInstance | null>(null);
  const view = useMemo(() => version ? graph(version, run) : { nodes: [], edges: [] }, [version, run]);
  useEffect(() => {
    let timer: number;
    const fit = () => { window.clearTimeout(timer); timer = window.setTimeout(() => void flowRef.current?.fitView({ padding: 0.18 }), 120); };
    window.addEventListener('resize', fit);
    return () => { window.clearTimeout(timer); window.removeEventListener('resize', fit); };
  }, []);
  return <main className="canvas-area">
    <div className="canvas-bar"><div><GitBranch size={17} /><strong>{version?.workflow?.id ?? '未选择流程'}</strong>
      <span>{view.nodes.length} 节点 / {view.edges.length} 连线</span></div>
      {version && <code>{version.contentHash.slice(0, 12)}</code>}</div>
    <div className="canvas" style={{ '--flow-node-count': Math.max(view.nodes.length, 3) } as CSSProperties}>{version ? <ReactFlow key={version.workflowVersionId} nodes={view.nodes} edges={view.edges}
      nodesDraggable={false} nodesConnectable={false} edgesReconnectable={false}
      onInit={instance => { flowRef.current = instance; window.setTimeout(() => void instance.fitView({ padding: 0.18 }), 180); }}
      onNodeClick={(_, node) => onSelectNode(node.id)} onPaneClick={() => onSelectNode(null)}
      fitView fitViewOptions={{ padding: 0.08 }} minZoom={0.15}>
      <Background color="#dce5e0" gap={20} size={1} /><Controls showInteractive={false} />
    </ReactFlow> : <div className="canvas-empty">{message || '选择一个已发布版本'}</div>}</div>
    <div className={`statusbar ${message ? 'error' : ''}`} role="status">
      <span>{message || (run ? `运行 ${run.runId}：${run.status}` : version ? `版本 ${version.workflowVersionId}` : '未连接')}</span>
    </div>
  </main>;
}
