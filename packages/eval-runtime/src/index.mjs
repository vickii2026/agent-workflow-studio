const outcomes = new Set(['pass', 'fail', 'unknown']);

export function gradeTrial({ executionStatus, actual, expected, observedTool, expectedTool, evidence }) {
  if (executionStatus !== 'COMPLETED' || !evidence) return { outcome: 'unknown', reason: 'EXECUTION_OR_EVIDENCE_INCOMPLETE' };
  if (actual !== expected || observedTool !== expectedTool) return { outcome: 'fail', reason: 'TASK_OR_TOOL_MISMATCH' };
  return { outcome: 'pass', reason: 'PROGRAM_CHECKS_PASSED' };
}

export function summarizeTrials(trials) {
  if (!Array.isArray(trials) || trials.some(item => !outcomes.has(item.outcome))) throw Error('INVALID_EVAL_TRIALS');
  const byVariant = {};
  for (const variant of new Set(trials.map(item => item.variant))) {
    const items = trials.filter(item => item.variant === variant);
    const sorted = items.map(item => item.durationMs).filter(Number.isFinite).sort((a, b) => a - b);
    const calls = items.filter(item => item.observedTool !== null);
    const expectedCalls = items.filter(item => item.expectedTool !== null);
    const knownCost = items.every(item => Number.isSafeInteger(item.costMicroUsd));
    byVariant[variant] = { trials: items.length, pass: items.filter(item => item.outcome === 'pass').length,
      fail: items.filter(item => item.outcome === 'fail').length,
      unknown: items.filter(item => item.outcome === 'unknown').length,
      taskPassRate: items.length ? items.filter(item => item.outcome === 'pass').length / items.length : null,
      toolErrorRate: calls.length ? calls.filter(item => item.observedTool !== item.expectedTool).length / calls.length : null,
      toolOmissionRate: expectedCalls.length ? expectedCalls.filter(item => item.observedTool === null).length / expectedCalls.length : null,
      clarificationRate: items.length ? items.filter(item => item.actual === 'clarify').length / items.length : null,
      p95DurationMs: sorted.length ? sorted[Math.ceil(sorted.length * 0.95) - 1] : null,
      costMicroUsd: knownCost ? items.reduce((sum, item) => sum + item.costMicroUsd, 0) : null };
  }
  return byVariant;
}
