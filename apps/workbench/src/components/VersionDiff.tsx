import { useEffect, useState } from 'react';
import { GitCompareArrows } from 'lucide-react';
import { request } from '../api';
import { compareVersions, type VersionChange } from '../version-diff';
import type { Version } from '../types';

export function VersionDiff({ version, versions }: { version: Version; versions: Version[] }) {
  const [open, setOpen] = useState(false);
  const [baseId, setBaseId] = useState('');
  const [changes, setChanges] = useState<VersionChange[] | null>(null);
  const [error, setError] = useState('');
  const options = versions.filter(item => item.workflowId === version.workflowId
    && item.workflowVersionId !== version.workflowVersionId);
  useEffect(() => { setBaseId(''); setChanges(null); setOpen(false); setError(''); }, [version.workflowVersionId]);
  const compare = async (id: string) => {
    setBaseId(id); setChanges(null); setError('');
    if (!id) return;
    try {
      const baseline = await request<Version>(`workflows/versions/${encodeURIComponent(id)}`);
      setChanges(compareVersions(baseline, version));
    } catch (cause) { setError((cause as Error).message); }
  };
  return <div className="version-diff">
    <button className="subtle-button" disabled={!options.length} onClick={() => setOpen(value => !value)}
      title={options.length ? '比较已发布版本' : '暂无可比较版本'}><GitCompareArrows size={15} />版本对比</button>
    {open && <div className="version-diff-body">
      <label className="input-label">对比基准版本<select value={baseId} onChange={event => void compare(event.target.value)}>
        <option value="">选择版本</option>
        {options.map(item => <option key={item.workflowVersionId} value={item.workflowVersionId}>{item.workflowVersionId}</option>)}
      </select></label>
      {error && <p className="notice">{error}</p>}
      {changes && <div className="version-changes">{changes.length ? changes.map((item, index) =>
        <div key={`${item.label}-${index}`}><strong>{item.kind === 'added' ? '新增' : item.kind === 'removed' ? '移除' : '变更'}</strong><span>{item.label}</span></div>)
        : <p>定义相同</p>}</div>}
    </div>}
  </div>;
}
