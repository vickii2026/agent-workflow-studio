import test from 'node:test';
import assert from 'node:assert/strict';
import { createTrendsProvider, verifyTrendSelection } from '../demos/creative-demo/src/trends.mjs';
import { createImageGateway } from '../demos/creative-demo/src/image-gateway.mjs';
import { validateQuiz } from '../demos/quiz-demo/src/validate.mjs';

const rss = `<?xml version="1.0"?><rss><channel><item><title>Night sky festival</title>
  <link>https://example.org/night</link><pubDate>Wed, 11 Nov 2026 09:00:00 GMT</pubDate></item>
  <item><title>Paper art</title><link>https://example.org/paper</link></item></channel></rss>`;

test('trend feed keeps source IDs and unavailable state without inventing ranking', async () => {
  const provider = createTrendsProvider({ fetchImpl: async () => ({ ok: true, text: async () => rss }),
    now: () => new Date('2026-11-11T09:00:00Z') });
  const result = await provider.search({ theme: 'night sky' });
  assert.equal(result.status, 'fresh');
  assert.equal(result.signals.length, 2);
  assert.match(result.signals[0].id, /^[a-f0-9]{16}$/);
  assert.equal(result.signals[0].title, 'Night sky festival');
  assert.equal(result.signals[0].url, 'https://example.org/night');
  const selected = verifyTrendSelection({ analysis: { angle: 'A calm night',
    selectedSignalIds: [result.signals[0].id], confidence: 'supported' }, trends: result });
  assert.equal(selected.selectedSignals[0].id, result.signals[0].id);
  assert.throws(() => verifyTrendSelection({ analysis: { angle: 'Invented',
    selectedSignalIds: ['not-from-source'], confidence: 'supported' }, trends: result }), /TREND_EVIDENCE_INVALID/);
  const failed = await createTrendsProvider({ fetchImpl: async () => { throw Error('network'); } })
    .search({ theme: 'night sky' });
  assert.equal(failed.status, 'unavailable');
  assert.deepEqual(failed.signals, []);
  assert.throws(() => verifyTrendSelection({ analysis: { angle: 'False',
    selectedSignalIds: [result.signals[0].id], confidence: 'supported' }, trends: failed }), /TREND_EVIDENCE_INVALID/);
});

test('quiz validator requires seven questions, four choices and mapped results', () => {
  const dimensions = ['A', 'B', 'C', 'D'];
  const quiz = { title: 'Original quiz', intro: 'Explore your style', dimensions,
    questions: Array.from({ length: 7 }, (_, i) => ({ prompt: `Question ${i + 1}`,
      options: dimensions.map(dimension => ({ text: `Choice ${dimension}`, dimension })) })),
    results: dimensions.map(dimension => ({ dimension, title: `Result ${dimension}`, description: 'Original result' })) };
  assert.deepEqual(validateQuiz(quiz), quiz);
  assert.throws(() => validateQuiz({ ...quiz, questions: quiz.questions.slice(1) }), /QUIZ_INVALID/);
  assert.throws(() => validateQuiz({ ...quiz, questions: [{ ...quiz.questions[0], options: [
    { text: 'wrong', dimension: 'X' }, ...quiz.questions[0].options.slice(1),
  ] }, ...quiz.questions.slice(1)] }), /QUIZ_INVALID/);
});

test('image gateway uses a server key, explicit model and validates base64 image bytes', async () => {
  const png = Buffer.from('89504e470d0a1a0a0000000049454e44ae426082', 'hex');
  let request;
  const gateway = createImageGateway({ env: { OPENAI_API_KEY: 'test-only', IMAGE_MODEL: 'gpt-image-2.5-flare' },
    fetchImpl: async (url, options) => {
      request = { url, headers: options.headers, body: JSON.parse(options.body) };
      return { ok: true, json: async () => ({ data: [{ b64_json: png.toString('base64') }] }) };
    } });
  const result = await gateway.generate({ prompt: 'An original paper collage under a night sky' });
  assert.equal(request.url, 'https://api.openai.com/v1/images/generations');
  assert.equal(request.body.model, 'gpt-image-2.5-flare');
  assert.equal(request.body.output_format, 'png');
  assert.deepEqual(result.body, png);
  assert.equal(result.mimeType, 'image/png');
  await assert.rejects(createImageGateway({ env: {} }).generate({ prompt: 'A long enough original image prompt' }),
    /IMAGE_MODEL_NOT_CONFIGURED/);
  await assert.rejects(createImageGateway({ env: { OPENAI_API_KEY: 'x' }, fetchImpl: async () => ({
    ok: true, json: async () => ({ data: [{ b64_json: Buffer.from('bad').toString('base64') }] }),
  }) }).generate({ prompt: 'A long enough original image prompt' }), /IMAGE_RESPONSE_INVALID/);
});

test('image gateway rejects an oversized upstream body before JSON parsing', async () => {
  const gateway = createImageGateway({ env: { OPENAI_API_KEY: 'test-only' },
    fetchImpl: async () => new Response(new ReadableStream({
      start(controller) { controller.enqueue(new Uint8Array(11_100_001)); controller.close(); },
    }), { status: 200 }) });
  await assert.rejects(gateway.generate({ prompt: 'An original paper collage under a night sky' }),
    /IMAGE_RESPONSE_TOO_LARGE/);
});
