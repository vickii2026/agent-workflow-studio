import { ProxyAgent } from 'undici';

const models = new Set(['gpt-image-2.5-flare', 'gpt-image-2.5-sunburst']);
const endpoint = 'https://api.openai.com/v1/images/generations';
const signature = Buffer.from('89504e470d0a1a0a', 'hex');
const fail = code => { throw Error(code); };

async function readImageResponse(response) {
  if (!response.body?.getReader) return response.json();
  const reader = response.body.getReader();
  const chunks = []; let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 11_100_000) fail('IMAGE_RESPONSE_TOO_LARGE');
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export function createImageGateway({ env = process.env, fetchImpl = fetch } = {}) {
  const model = env.IMAGE_MODEL ?? 'gpt-image-2.5-flare';
  if (!models.has(model)) fail('IMAGE_MODEL_NOT_ALLOWED');
  let dispatcher;
  return {
    async generate({ prompt, signal } = {}) {
      if (typeof prompt !== 'string' || prompt.length < 20 || prompt.length > 1800) fail('IMAGE_PROMPT_INVALID');
      const key = env.OPENAI_API_KEY;
      if (typeof key !== 'string' || !key.trim()) fail('IMAGE_MODEL_NOT_CONFIGURED');
      const timeout = AbortSignal.timeout(120_000);
      let response;
      try {
        if (env.IMAGE_HTTPS_PROXY) dispatcher ??= new ProxyAgent(env.IMAGE_HTTPS_PROXY);
        response = await fetchImpl(endpoint, { method: 'POST', signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
          ...(dispatcher && { dispatcher }),
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
          body: JSON.stringify({ model, prompt, n: 1, size: '1024x1536', quality: 'medium', output_format: 'png' }) });
      } catch { fail(signal?.aborted ? 'IMAGE_CANCELLED' : timeout.aborted ? 'IMAGE_TIMEOUT' : 'IMAGE_TRANSPORT_FAILED'); }
      if (!response.ok) {
        const category = (await readImageResponse(response).catch(() => null))?.error?.code;
        if (['insufficient_quota', 'billing_hard_limit_reached'].includes(category)) fail('IMAGE_QUOTA_EXHAUSTED');
        if (category === 'model_not_found') fail('IMAGE_MODEL_UNAVAILABLE');
        if (category === 'moderation_blocked') fail('IMAGE_CONTENT_REJECTED');
        const codes = { 400: 'IMAGE_REQUEST_REJECTED', 401: 'IMAGE_AUTH_FAILED', 403: 'IMAGE_ACCESS_DENIED',
          429: 'IMAGE_RATE_LIMITED' };
        fail(codes[response.status] ?? 'IMAGE_UPSTREAM_FAILED');
      }
      let payload;
      try { payload = await readImageResponse(response); }
      catch (error) { fail(error?.message === 'IMAGE_RESPONSE_TOO_LARGE' ? error.message : 'IMAGE_RESPONSE_INVALID'); }
      const encoded = payload?.data?.[0]?.b64_json;
      if (typeof encoded !== 'string' || encoded.length > 11_000_000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
        fail('IMAGE_RESPONSE_INVALID');
      }
      const body = Buffer.from(encoded, 'base64');
      if (!body.length || body.length > 8_000_000 || !body.subarray(0, 8).equals(signature)) {
        fail('IMAGE_RESPONSE_INVALID');
      }
      return { body, mimeType: 'image/png', model };
    },
  };
}
