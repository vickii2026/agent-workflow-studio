import Ajv from 'ajv';

export const ajv = new Ajv({ strict: true, allErrors: true });
export const idPattern = /^[a-z][a-z0-9-]{0,63}$/;
export const bounded = (value, max) => Number.isInteger(value) && value > 0 && value <= max;
export const toolName = item => `${item.appId}.${item.name}@${item.version}`;
export const errorResult = code => ({ ok: false, code });

export function validSchema(schema) {
  try { return schema && typeof schema === 'object' && typeof ajv.compile(schema) === 'function'; }
  catch { return false; }
}

export async function within(promise, ms, signal, controller) {
  if (signal?.aborted) throw Object.assign(Error('CANCELLED'), { code: 'CANCELLED' });
  let timer; let listener;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => { controller?.abort(); reject(Object.assign(Error('TIME_LIMIT'), { code: 'TIME_LIMIT' })); }, ms);
    listener = () => reject(Object.assign(Error('CANCELLED'), { code: 'CANCELLED' }));
    signal?.addEventListener('abort', listener, { once: true });
  });
  try { return await Promise.race([promise, timeout]); }
  finally { clearTimeout(timer); signal?.removeEventListener('abort', listener); }
}
