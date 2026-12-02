import { useEffect, useState } from 'react';
import { Download, RefreshCw } from 'lucide-react';
import { request } from '../api';

type Asset = {
  assetId: string; kind: 'image' | 'quiz'; title: string; mimeType: string;
  byteLength: number; createdAt: string; workflowVersionId: string;
  metadata?: { theme?: string; generationMode?: string; copy?: { caption?: string }; trend?: { sourceStatus?: string } };
};

export function AssetLibrary({ refreshKey }: { refreshKey: string }) {
  const [kind, setKind] = useState<'all' | 'image' | 'quiz'>('all');
  const [assets, setAssets] = useState<Asset[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const reload = async () => {
    setBusy(true);
    try {
      const path = kind === 'all' ? 'assets' : `assets?kind=${kind}`;
      const result = await request<{ assets: Asset[] }>(path);
      setAssets(result.assets); setError('');
    } catch (cause) { setError((cause as Error).message); }
    finally { setBusy(false); }
  };
  useEffect(() => { void reload(); }, [kind, refreshKey]);
  const selected = assets.find(item => item.assetId === selectedId) ?? null;
  return <main className="asset-library">
    <div className="asset-toolbar">
      <h1>素材库</h1>
      <div className="asset-filters" role="group" aria-label="素材类型">
        {(['all', 'image', 'quiz'] as const).map(value => <button key={value}
          className={kind === value ? 'active' : ''} aria-pressed={kind === value}
          onClick={() => { setKind(value); setSelectedId(null); }}>{value === 'all' ? '全部' : value === 'image' ? '图片' : '测试题'}</button>)}
      </div>
      <button className="icon-button" title="刷新素材" aria-label="刷新素材" disabled={busy} onClick={() => void reload()}><RefreshCw size={17} /></button>
    </div>
    {error && <p className="asset-error" role="alert">{error}</p>}
    <div className="asset-layout">
      <div className="asset-table-wrap">
        <table className="asset-table"><thead><tr><th>素材</th><th>类型</th><th>大小</th><th>生成时间</th><th>操作</th></tr></thead>
          <tbody>{assets.map(item => <tr key={item.assetId} className={selectedId === item.assetId ? 'selected' : ''}>
            <td><button className="asset-name" onClick={() => setSelectedId(item.assetId)}>{item.title}</button><small>{item.metadata?.theme}</small></td>
            <td>{item.kind === 'image' ? item.metadata?.generationMode === 'ai-designed-illustration' ? 'AI 设计插画（备用）' : '模型生成图片' : '测试题'}</td>
            <td>{Math.ceil(item.byteLength / 1024)} KB</td>
            <td>{new Date(item.createdAt).toLocaleString()}</td>
            <td><a className="asset-download" href={`/api/assets/${encodeURIComponent(item.assetId)}/content?download=1`}
              title="下载原件" aria-label={`下载 ${item.title}`}><Download size={16} /></a></td>
          </tr>)}</tbody></table>
        {!assets.length && !busy && <p className="empty">暂无素材</p>}
      </div>
      {selected && <aside className="asset-preview">
        <h2>{selected.title}</h2>
        {selected.metadata?.generationMode === 'ai-designed-illustration' && <p>AI 设计插画 · 图片接口限流，构图与配色由文本模型设计，PNG 由服务端绘制。</p>}
        {selected.kind === 'image' && <img src={`/api/assets/${encodeURIComponent(selected.assetId)}/content`} alt={selected.title} />}
        <dl><dt>类型</dt><dd>{selected.mimeType}</dd><dt>流程版本</dt><dd>{selected.workflowVersionId}</dd>
          {selected.metadata?.trend?.sourceStatus && <><dt>趋势证据</dt><dd>{selected.metadata.trend.sourceStatus === 'fresh' ? '已尝试核验公开来源' : '来源不可用，仅按主题创作'}</dd></>}
          {selected.metadata?.copy?.caption && <><dt>文案</dt><dd>{selected.metadata.copy.caption}</dd></>}
        </dl>
      </aside>}
    </div>
  </main>;
}
