export function nodeLabel(title: string, meta: string, status: string) {
  return <div className="flow-node-content"><strong>{title}</strong>
    <span className="flow-node-meta">{meta}</span><span className="flow-node-status">{status}</span></div>;
}
