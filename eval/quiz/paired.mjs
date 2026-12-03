import { createHash } from 'node:crypto';
import { inspectQuiz } from '../../demos/quiz-demo/src/validate.mjs';

// Synthetic, deliberately small regression set. No provider output or production data.
export function cases() {
  const dimensions = ['规划', '探索', '联结', '观察'];
  const canonical = { title: '你的周末旅行风格', intro: '选出更像你的做法', dimensions,
    questions: ['如何选目的地', '到了车站先做什么', '遇到下雨怎么安排', '午餐如何决定',
      '空闲一小时做什么', '更喜欢哪种纪念品', '回家后先做什么'].map(prompt => ({ prompt,
      options: ['核对行程清单', '尝试未走过的路线', '找朋友交流', '记录周围细节'].map((text, i) => ({ text, dimension: dimensions[i] })) })),
    results: dimensions.map(dimension => ({ dimension, title: dimension + '型', description: '你的旅行偏好：' + dimension })) };
  return [
    ['clean', () => {}],
    ['duplicate', q => { q.questions[0].options[1].dimension = dimensions[0]; }],
    ['unknown', q => { q.questions[3].options[2].dimension = '其他'; }],
    ['wrong-first', q => { q.questions[0].options[0].dimension = dimensions[1]; }],
    ['two-faults', q => { for (const i of [0, 4]) q.questions[i].options[2].dimension = '其他'; }],
    ['result', q => { q.results[2].dimension = dimensions[0]; }],
    ['semantic-swap', q => { const opts = q.questions[1].options;
      [opts[0].dimension, opts[1].dimension] = [opts[1].dimension, opts[0].dimension]; }],
  ].map(([id, change]) => { const draft = structuredClone(canonical); change(draft); return { id, draft, canonical }; });
}

export async function compare(samples, repair) {
  const rows = [];
  for (const { id, draft, canonical } of samples) {
    const json = JSON.stringify(draft);
    const report = inspectQuiz(draft);
    const candidate = structuredClone(draft);
    const path = report.issues[0]?.path;
    const target = path?.match(/^\/questions\/(\d+)\/options\/(\d+)\/dimension$/);
    let attempts = 0; let tokens = null; let repairError = false;
    if (target) {
      const question = candidate.questions[Number(target[1])];
      attempts++;
      try {
        const response = await repair({ question: structuredClone(question), optionIndex: Number(target[2]),
          dimensions: [...candidate.dimensions], rule: report.issues[0].rule });
        const value = response?.dimension;
        tokens = response?.tokens ?? null;
        if (candidate.dimensions.includes(value)) question.options[Number(target[2])].dimension = value;
      } catch { repairError = true; }
    }
    const finalPass = inspectQuiz(candidate).pass;
    const gold = JSON.stringify(canonical);
    rows.push({ id, inputHash: createHash('sha256').update(json).digest('hex'), report,
      initialPass: report.pass, initialGold: report.pass && json === gold,
      attempts, tokens, repairError, finalPass, finalGold: finalPass && JSON.stringify(candidate) === gold });
  }
  return rows;
}
