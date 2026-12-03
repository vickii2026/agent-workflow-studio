import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { loadWorkflowDraft } from '../scripts/draft-builder.mjs';
import { createServerRuntime } from '../apps/server/src/runtime-factory.mjs';
import { startWorkflowRun } from '@agent-workflow-studio/node-runtime';

const apps = fileURLToPath(new URL('../demos/', import.meta.url));
const dimensions = ['A', 'B', 'C', 'D'];
const quiz = { title: 'Original quiz', intro: 'Explore your style', dimensions,
  questions: Array.from({ length: 7 }, (_, i) => ({ prompt: `Question ${i + 1}`,
    options: dimensions.map(dimension => ({ text: `Choice ${dimension}`, dimension })) })),
  results: dimensions.map(dimension => ({ dimension, title: `Result ${dimension}`, description: 'Original result' })) };

async function published(folder) {
  const { workflow, plan } = await loadWorkflowDraft(join(apps, folder, 'draft'));
  return { workflowVersionId: `${workflow.id}:v1`, workflow, plan, contentHash: plan.contentHash };
}

function fixture({ malformedQuiz = false } = {}) {
  const assets = new Map(); let imageCalls = 0;
  const store = {
    async getVersion() { return null; },
    async findAssetForNode(runId, nodeId) { return assets.get(`${runId}:${nodeId}`) ?? null; },
    async saveAsset({ runId, nodeId, kind, mimeType, body, metadata }) {
      const asset = { assetId: randomUUID(), kind, mimeType, body, metadata };
      assets.set(`${runId}:${nodeId}`, asset);
      return asset;
    },
  };
  const signal = { id: 'signal001', title: 'Night sky event', url: 'https://example.org/night', publishedAt: null };
  const trendProvider = { async search() { return { status: 'fresh', source: 'test-feed',
    fetchedAt: '2026-11-11T00:00:00.000Z', signals: [signal] }; } };
  const gateway = { async generate({ messages }) {
    const prompt = messages.at(-1).content;
    let value;
    if (prompt.includes('JSON 字段为 title')) value = malformedQuiz ? { ...quiz, questions: [] } : quiz;
    else if (prompt.includes('公开趋势候选')) value = { angle: 'Quiet night art', selectedSignalIds: [signal.id], confidence: 'supported' };
    else if (prompt.includes('已验证的创意角度')) value = { headline: 'Night studio', caption: 'A calm night',
      imagePrompt: 'An original paper collage of a vibrant night sky with bold shapes', styleTags: ['paper'] };
    else if (messages[0].content.includes('paper-cut poster')) value = { background: '#FFFFFF',
      shapes: Array.from({ length: 6 }, (_, i) => ({ fill: '#336644', points: [[i, i], [90, i], [40, 95]] })) };
    else throw Error('UNEXPECTED_PROMPT');
    return { model: 'test-model', text: JSON.stringify(value), usage: { totalTokens: 100 } };
  } };
  const imageGateway = { async generate() { imageCalls++; return { body: Buffer.from('89504e470d0a1a0a', 'hex'),
    mimeType: 'image/png', model: 'test-image' }; } };
  return { assets, store, trendProvider, gateway, imageGateway, imageCalls: () => imageCalls };
}

test('quiz workflow validates seven questions and persists a JSON asset', async () => {
  const f = fixture(); const flow = await published('quiz-demo');
  const registry = createServerRuntime(f).registryFor(flow, async () => null);
  const result = await startWorkflowRun({ published: flow, registry, inputs: { theme: 'Creative energy' } }).completion;
  assert.equal(result.status, 'COMPLETED');
  assert.equal(result.nodes.save.outputs.mimeType, 'application/json');
  assert.equal(f.assets.size, 1);
});

test('malformed quiz fails before the asset node', async () => {
  const f = fixture({ malformedQuiz: true }); const flow = await published('quiz-demo');
  const registry = createServerRuntime(f).registryFor(flow, async () => null);
  const result = await startWorkflowRun({ published: flow, registry, inputs: { theme: 'Creative energy' } }).completion;
  assert.equal(result.status, 'FAILED');
  assert.equal(f.assets.size, 0);
});

test('schema-valid quiz with a duplicate mapping records evidence and cannot reach storage', async () => {
  const f = fixture(); const flow = await published('quiz-demo');
  const draft = structuredClone(quiz); draft.questions[0].options[1].dimension = 'A';
  let modelCalls = 0;
  f.gateway.generate = async () => { modelCalls++; return { model: 'test-model', text: JSON.stringify(draft), usage: { totalTokens: 50 } }; };
  const run = await startWorkflowRun({ published: flow, registry: createServerRuntime(f).registryFor(flow),
    inputs: { theme: 'Creative energy' } }).completion;
  assert.equal(run.status, 'FAILED'); assert.equal(f.assets.size, 0); assert.equal(modelCalls, 1);
  assert.deepEqual(run.nodes.diagnose.outputs.result.issues, [{ rule: 'DUPLICATE_DIMENSION', path: '/questions/0/options/1/dimension' }]);
});

test('429 switches to a labelled, metered PNG; content rejection never renders a substitute', async () => {
  const flow = await published('creative-demo');
  for (const code of ['IMAGE_RATE_LIMITED', 'IMAGE_CONTENT_REJECTED']) {
    const f = fixture();
    const registry = createServerRuntime({ ...f, imageGateway: { generate: async () => { throw Error(code); } } }).registryFor(flow);
    const run = await startWorkflowRun({ published: flow, registry, inputs: { theme: 'Night sky' } }).completion;
    if (code === 'IMAGE_CONTENT_REJECTED') {
      assert.equal(run.nodes.render.code, code); assert.equal(f.assets.size, 0); continue;
    }
    assert.equal(run.status, 'COMPLETED'); assert.equal(run.usage.totalTokens, 300);
    const [asset] = f.assets.values();
    assert.equal(asset.metadata.generationMode, 'ai-designed-illustration');
    assert.equal(asset.metadata.designTokens, 100);
    assert.equal(asset.body.readUInt32BE(16), 768); assert.equal(asset.body.readUInt32BE(20), 1024);
  }
});

test('image workflow uses verified trend evidence and reuses an existing asset', async () => {
  const f = fixture(); const flow = await published('creative-demo');
  const registry = createServerRuntime(f).registryFor(flow, async () => null);
  const runId = randomUUID();
  const first = await startWorkflowRun({ published: flow, registry, runId, inputs: { theme: 'Night sky' } }).completion;
  assert.equal(first.status, 'COMPLETED');
  assert.equal(first.nodes.render.outputs.mimeType, 'image/png');
  assert.equal(f.imageCalls(), 1);
  assert.equal(f.assets.size, 1);
  const second = await startWorkflowRun({ published: flow, registry, runId, inputs: { theme: 'Night sky' } }).completion;
  assert.equal(second.status, 'COMPLETED');
  assert.equal(f.imageCalls(), 1);
  assert.equal(second.nodes.render.outputs.assetId, first.nodes.render.outputs.assetId);
  assert.equal(JSON.stringify(first).includes('iVBOR'), false);
});
