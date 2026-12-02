import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const rank = { viewer: 1, runner: 2, guest: 2, operator: 3, admin: 4 };
const ttlSeconds = 8 * 60 * 60;
const digest = value => createHash('sha256').update(value).digest();

export function createAuth(env = process.env, now = () => Date.now()) {
  const secret = env.STUDIO_SESSION_SECRET;
  const tokens = { viewer: env.STUDIO_VIEWER_TOKEN, operator: env.STUDIO_OPERATOR_TOKEN,
    admin: env.STUDIO_ADMIN_TOKEN };
  let extra;
  try { extra = env.STUDIO_TENANT_TOKENS_JSON ? JSON.parse(env.STUDIO_TENANT_TOKENS_JSON) : {}; }
  catch { throw Error('AUTH_CONFIG_REQUIRED'); }
  if (!extra || typeof extra !== 'object' || Array.isArray(extra) || Object.keys(extra).length > 32) {
    throw Error('AUTH_CONFIG_REQUIRED');
  }
  const entries = Object.entries(tokens).map(([role, token]) => ({ tenantId: 'local', role, token }));
  for (const [tenantId, roles] of Object.entries(extra)) {
    if (tenantId === 'local' || tenantId.startsWith('guest-') || !/^[a-z][a-z0-9-]{0,63}$/.test(tenantId)
      || !roles || typeof roles !== 'object' || Array.isArray(roles)
      || !Object.keys(roles).length || Object.keys(roles).some(role => !['viewer', 'operator'].includes(role))) {
      throw Error('AUTH_CONFIG_REQUIRED');
    }
    for (const [role, token] of Object.entries(roles)) entries.push({ tenantId, role, token });
  }
  if (typeof secret !== 'string' || secret.length < 32 || secret.startsWith('replace_')
    || entries.some(item => typeof item.token !== 'string' || item.token.length < 24 || item.token.startsWith('replace_'))
    || new Set(entries.map(item => item.token)).size !== entries.length) throw Error('AUTH_CONFIG_REQUIRED');
  const expectedOrigin = env.STUDIO_ORIGIN ?? 'http://127.0.0.1:4345';
  const failures = new Map();
  const principalFor = (tenantId, role) => role === 'guest' && /^guest-[a-f0-9]{32}$/.test(tenantId)
    ? { tenantId, role, token: 'guest-session-v1' }
    : entries.find(item => item.tenantId === tenantId && item.role === role);
  const sign = (payload, principal) => createHmac('sha256', digest(`${secret}:${principal.token}`))
    .update(payload).digest('base64url');
  const roleFor = token => {
    if (typeof token !== 'string' || token.length > 512) return null;
    const actual = digest(token);
    return entries.find(item => timingSafeEqual(actual, digest(item.token))) ?? null;
  };
  const allowedOrigin = headers => {
    if (headers.origin && headers.origin !== expectedOrigin) return false;
    return headers['sec-fetch-site'] !== 'cross-site';
  };
  const cookieFor = principal => {
    const payload = Buffer.from(JSON.stringify({ role: principal.role, tenantId: principal.tenantId,
      exp: now() + ttlSeconds * 1000,
      nonce: randomBytes(16).toString('hex') })).toString('base64url');
    const value = `${payload}.${sign(payload, principal)}`;
    return `studio_session=${value}; HttpOnly; SameSite=Strict; Path=/api; Max-Age=${ttlSeconds}${
      env.STUDIO_COOKIE_SECURE === '1' ? '; Secure' : ''}`;
  };
  const sessionPrincipal = headers => {
    const match = /(?:^|;\s*)studio_session=([^;]+)/.exec(headers.cookie ?? '');
    if (match?.[1]?.length > 2048) return null;
    const [payload, signature] = match?.[1]?.split('.') ?? [];
    if (!payload || !signature) return null;
    try {
      const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
      const principal = principalFor(data.tenantId, data.role);
      if (!principal) return null;
      const expected = sign(payload, principal);
      if (signature.length !== expected.length || !timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) return null;
      return Number.isSafeInteger(data.exp) && data.exp > now() ? principal : null;
    } catch { return null; }
  };
  return {
    bootstrap(headers = {}) {
      if (headers.origin !== expectedOrigin || !allowedOrigin(headers)) return null;
      const existing = sessionPrincipal(headers);
      if (existing) return { role: existing.role, tenantId: existing.tenantId, cookie: null };
      const principal = principalFor('guest-' + randomBytes(16).toString('hex'), 'guest');
      return { role: principal.role, tenantId: principal.tenantId, cookie: cookieFor(principal) };
    },
    login(token, headers = {}, address = 'local') {
      if (!allowedOrigin(headers)) return null;
      const entry = failures.get(address) ?? { count: 0, until: now() + 60_000 };
      if (entry.until < now()) { entry.count = 0; entry.until = now() + 60_000; }
      if (entry.count >= 5) return null;
      const principal = roleFor(token);
      if (!principal) { entry.count++; failures.set(address, entry); return null; }
      failures.delete(address);
      return { role: principal.role, tenantId: principal.tenantId, cookie: cookieFor(principal) };
    },
    authorize(headers = {}, method = 'GET', required = 'viewer') {
      if (method !== 'GET' && !allowedOrigin(headers)) return { ok: false, code: 'ORIGIN_FORBIDDEN' };
      const bearer = /^Bearer (.+)$/.exec(headers.authorization ?? '');
      const principal = bearer ? roleFor(bearer[1]) : sessionPrincipal(headers);
      if (!principal) return { ok: false, code: 'UNAUTHENTICATED' };
      if (rank[principal.role] < rank[required]) return { ok: false, code: 'FORBIDDEN' };
      return { ok: true, role: principal.role, tenantId: principal.tenantId };
    },
    clearCookie: () => 'studio_session=; HttpOnly; SameSite=Strict; Path=/api; Max-Age=0',
  };
}
