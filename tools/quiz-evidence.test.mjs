import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectQuiz } from '../demos/quiz-demo/src/validate.mjs';
import { cases, compare } from '../eval/quiz/paired.mjs';

test('a repeated mapping has a stable location; a rejected repair never counts as a pass', async () => {
  const sample = cases().find(item => item.id === 'duplicate');
  const report = inspectQuiz(sample.draft);
  assert.deepEqual(report.issues[0], { rule: 'DUPLICATE_DIMENSION', path: '/questions/0/options/1/dimension' });
  const rows = await compare([sample], async () => ({ dimension: 'not-a-dimension' }));
  assert.equal(rows[0].initialPass, false);
  assert.equal(rows[0].finalPass, false);
  assert.equal(rows[0].attempts, 1);
});

test('blindly filling a missing dimension can pass validation and still be wrong', async () => {
  const [row] = await compare(cases().filter(c => c.id === 'wrong-first'), async () => ({ dimension: '规划' }));
  assert.equal(row.finalPass, true); assert.equal(row.finalGold, false);
});
