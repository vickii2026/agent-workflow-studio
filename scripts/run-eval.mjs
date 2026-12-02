import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createWorkflowRepository } from '@agent-workflow-studio/workflow-core';
import { createExecutorRegistry, startWorkflowRun } from '@agent-workflow-studio/node-runtime';
import { runBoundedAgent } from '@agent-workflow-studio/agent-runtime';
import { gradeTrial, summarizeTrials } from '@agent-workflow-studio/eval-runtime';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const toolFor = category => ['errors', 'latency'].includes(category) ? 'triage.logs@1'
  : ['auth', 'deployment'].includes(category) ? 'triage.docs@1' : null;
const baseline = text => /timeout|slow/i.test(text) ? 'latency'
  : /500|exception/i.test(text) ? 'errors'
    : /403|permission/i.test(text) ? 'auth'
      : /release|deploy/i.test(text) ? 'deployment' : 'clarify';
const agentFixture = text => /timeout|latency|slow|queue|cache miss/i.test(text) ? 'latency'
  : /500|502|exception|failed jobs|stack trace/i.test(text) ? 'errors'
    : /403|permission|token|role/i.test(text) ? 'auth'
      : /rollout|release|canary|deploy|migration/i.test(text) ? 'deployment' : 'clarify';

function publishedFlow() {
  const workflow = { id: 'synthetic-triage-eval', inputSchema: { type: 'object', required: ['symptom'],
    properties: { symptom: { type: 'string' } }, additionalProperties: false }, outputSchema: { type: 'object' },
  runPolicy: { maxConcurrency: 1, maxDurationMs: 5000, maxTokens: 1000 },
  nodes: [{ id: 'start', type: 'start' }, { id: 'triage', type: 'agent', outputSchema: { type: 'object',
    required: ['summary', 'usage'], properties: { summary: { type: 'string' }, usage: { type: 'object' } } } },
  { id: 'end', type: 'end' }], edges: [{ from: 'start', to: 'triage' }, { from: 'triage', to: 'end' }] };
  const repo = createWorkflowRepository(); repo.saveDraft(workflow);
  return repo.publish(workflow.id);
}

async function trial(published, sample, variant, trialIndex) {
  const observedTools = [];
  const tools = { list: () => [], async invoke(name) {
    observedTools.push(name);
    return { ok: ['triage.logs@1', 'triage.docs@1'].includes(name), data: { source: name } };
  } };
  const registry = createExecutorRegistry({ agent: async ({ signal, traceCall }) => {
    if (variant === 'baseline') {
      const category = baseline(sample.symptom);
      const tool = toolFor(category);
      if (tool) await traceCall('tool', { tool }, () => tools.invoke(tool));
      return { outputs: { summary: JSON.stringify({ category }), usage: { totalTokens: 0 } } };
    }
    const model = { async step({ prompt, observations }) {
      const category = agentFixture(prompt);
      const usage = { inputTokens: 10, outputTokens: 5, costMicroUsd: 0 };
      if (!observations.length && toolFor(category)) return { kind: 'tool',
        calls: [{ id: 'lookup-1', name: toolFor(category), arguments: { symptom: prompt } }], usage };
      return { kind: 'finish', success: true, summary: JSON.stringify({ category }), usage };
    } };
    const result = await runBoundedAgent({ model, tools, prompt: sample.symptom,
      context: { appId: 'synthetic-triage', permissions: [] }, signal, traceCall,
      limits: { maxTurns: 3, maxToolCalls: 1, maxTokens: 200, maxCostMicroUsd: 1, timeoutMs: 2000 } });
    if (result.status !== 'COMPLETED') throw Error(result.status);
    return { outputs: { summary: result.summary, usage: result.usage } };
  } });
  const startedAt = performance.now();
  const handle = startWorkflowRun({ published, registry, inputs: { symptom: sample.symptom } });
  const eventsPromise = (async () => { const events = []; for await (const item of handle.events) events.push(item); return events; })();
  const run = await handle.completion; const events = await eventsPromise;
  let actual = null;
  try { actual = JSON.parse(run.nodes.triage.outputs?.summary ?? '').category; } catch { /* invalid result */ }
  const evidence = events.some(item => item.type === 'trace.span' && item.kind === 'node'
    && item.nodeId === 'triage' && item.phase === 'end');
  const observedTool = observedTools[0] ?? null;
  const grade = gradeTrial({ executionStatus: run.status, actual, expected: sample.expected,
    observedTool, expectedTool: sample.tool, evidence });
  return { caseId: sample.id, variant, trialIndex, executionStatus: run.status,
    outcome: grade.outcome, reason: grade.reason, actual, expected: sample.expected,
    observedTool, expectedTool: sample.tool, durationMs: Number((performance.now() - startedAt).toFixed(3)),
    syntheticTokens: run.result?.usage?.totalTokens ?? run.usage?.totalTokens ?? null,
    costMicroUsd: null, spans: events.filter(item => item.type === 'trace.span' && item.phase === 'end'),
    evidenceSpanIds: events.filter(item => item.type === 'trace.span' && item.phase === 'end')
      .map(item => item.spanId) };
}

export async function evaluateCases({ cases, repetitions = 1 } = {}) {
  if (!Array.isArray(cases) || cases.length !== 20 || new Set(cases.map(item => item.id)).size !== cases.length
    || !Number.isInteger(repetitions) || repetitions < 1 || repetitions > 5) throw Error('INVALID_EVAL_DATASET');
  const published = publishedFlow(); const trials = [];
  for (const sample of cases) for (let i = 1; i <= repetitions; i++) {
    for (const variant of ['baseline', 'fixture-agent']) trials.push(await trial(published, sample, variant, i));
  }
  return { benchmarkVersion: 1, engine: 'synthetic_fixture_not_live_model',
    workflowVersionId: published.workflowVersionId, contentHash: published.contentHash,
    datasetHash: createHash('sha256').update(JSON.stringify(cases)).digest('hex'),
    createdAt: new Date().toISOString(), trials, summary: summarizeTrials(trials) };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const repetitions = process.argv[2] ? Number(process.argv[2]) : 1;
  const dataset = JSON.parse(await readFile(resolve(root, 'eval/cases.json'), 'utf8'));
  const report = await evaluateCases({ cases: dataset.cases, repetitions });
  const directory = resolve(root, '.eval-runs');
  await mkdir(directory, { recursive: true });
  const output = resolve(directory, `${Date.now()}-${randomUUID().slice(0, 8)}.json`);
  await writeFile(output, JSON.stringify(report, null, 2));
  process.stdout.write(`Eval fixture: ${report.trials.length} trials; report ${output}\n`);
}
