import type { Version } from '../types';

export function VersionPanel({ versions, selectedId, onSelect }: {
  versions: Version[]; selectedId: string; onSelect: (id: string) => void;
}) {
  return <aside className="version-panel">
    <div className="section-heading">已验收流程</div>
    {versions.length === 0 ? <p className="empty">暂无已验收版本</p> : versions.map(item => <button key={item.workflowVersionId}
      className={`version-item ${selectedId === item.workflowVersionId ? 'active' : ''}`}
      onClick={() => onSelect(item.workflowVersionId)}>
      <strong>{item.name ?? item.workflowId}</strong><span>{item.workflowVersionId}</span>
      <small>{new Date(item.publishedAt).toLocaleString()}</small>
    </button>)}
  </aside>;
}
