import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { gradeTrial, summarizeTrials } from '@agent-workflow-studio/eval-runtime';
import { evaluateCases } from '../scripts/run-eval.mjs';

test('execution completion is not task success and unknown cost stays unknown', () => {
  assert.equal(gradeTrial({ executionStatus: 'COMPLETED', actual: 'errors', expected: 'auth',
    observedTool: 'triage.logs@1', expectedTool: 'triage.docs@1', evidence: true }).outcome, 'fail');
  assert.equal(gradeTrial({ executionStatus: 'TIMED_OUT', actual: null, expected: 'auth',
    observedTool: null, expectedTool: 'triage.docs@1', evidence: false }).outcome, 'unknown');
  assert.equal(summarizeTrials([{ variant: 'a', outcome: 'unknown', durationMs: 10,
    observedTool: null, expectedTool: null, actual: null, costMicroUsd: null }]).a.costMicroUsd, null);
});

test('20 paired synthetic cases run through the scheduler and bounded Agent Loop', async () => {
  const dataset = JSON.parse(await readFile(new URL('../eval/cases.json', import.meta.url), 'utf8'));
  const report = await evaluateCases({ cases: dataset.cases });
  assert.equal(report.engine, 'synthetic_fixture_not_live_model');
  assert.equal(report.trials.length, 40);
  assert.equal(report.summary['fixture-agent'].trials, 20);
  assert.equal(report.summary['fixture-agent'].unknown, 0);
  assert.equal(report.summary['fixture-agent'].costMicroUsd, null);
  assert.equal(report.summary.baseline.pass, 12);
  assert.equal(report.summary.baseline.toolErrorRate, 0);
  assert.equal(report.summary.baseline.toolOmissionRate, 0.5);
  assert.ok(report.trials.every(item => item.evidenceSpanIds.length >= 2));
});
