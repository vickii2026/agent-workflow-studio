const basic = new Set(['start', 'end', 'transform', 'condition']);
const creation = new Map([
  ['quiz-creation-demo', new Set(['llm', 'artifact', 'tool:quiz-lab.diagnose@1', 'tool:quiz-lab.validate@1'])],
  ['creative-image-demo', new Set(['llm', 'image', 'tool:creative-lab.trending@1', 'tool:creative-lab.verify-trend@1'])],
]);
export function guestCanRun(workflow, enableCreation = process.env.STUDIO_GUEST_CREATION === '1') {
  const allowed = enableCreation && creation.get(workflow?.id);
  return Array.isArray(workflow?.nodes) && workflow.nodes.every(n => basic.has(n.type)
    || (allowed && allowed.has(n.type === 'tool' ? 'tool:' + n.config?.tool : n.type))
    || (workflow.id === 'tool-mcp-demo' && ((n.type === 'tool' && n.config?.tool === 'demo-lab.echo@1')
      || (n.type === 'mcp' && n.config?.tool === 'demo-lab.lookup@1'))));
}

// Single API instance: new anonymous cookies share the same global ceiling.
export function guestCreationQuota(now = Date.now) {
  let window = -1, total = 0;
  const perGuest = new Map();
  return (tenantId, workflowId) => {
    if (!tenantId.startsWith('guest-') || !creation.has(workflowId)) return true;
    const hour = Math.floor(now() / 3600000);
    if (window !== hour) { window = hour; total = 0; perGuest.clear(); }
    const count = perGuest.get(tenantId) ?? 0;
    if (count >= 3 || total >= 12) return false;
    perGuest.set(tenantId, count + 1); total++; return true;
  };
}
