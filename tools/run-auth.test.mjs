import test from 'node:test';
import assert from 'node:assert/strict';
import { createAuth } from '../apps/server/src/auth.mjs';

const env = { STUDIO_SESSION_SECRET: 's'.repeat(48), STUDIO_VIEWER_TOKEN: 'v'.repeat(32),
  STUDIO_OPERATOR_TOKEN: 'o'.repeat(32), STUDIO_ADMIN_TOKEN: 'a'.repeat(32) };

test('signed session enforces roles, expiry and same-origin writes', () => {
  let time = 1000;
  const auth = createAuth(env, () => time);
  const viewer = auth.login(env.STUDIO_VIEWER_TOKEN, { origin: 'http://127.0.0.1:4345' });
  assert.equal(viewer.role, 'viewer');
  assert.match(viewer.cookie, /HttpOnly; SameSite=Strict/);
  const headers = { cookie: viewer.cookie.split(';')[0], origin: 'http://127.0.0.1:4345' };
  assert.equal(auth.authorize(headers, 'GET', 'viewer').ok, true);
  assert.equal(auth.authorize(headers, 'POST', 'operator').code, 'FORBIDDEN');
  assert.equal(auth.authorize({ ...headers, origin: 'http://evil.invalid' }, 'POST', 'viewer').code, 'ORIGIN_FORBIDDEN');
  assert.equal(auth.authorize({ cookie: `${headers.cookie}x` }, 'GET').code, 'UNAUTHENTICATED');
  const rotated = createAuth({ ...env, STUDIO_VIEWER_TOKEN: 'n'.repeat(32) }, () => time);
  assert.equal(rotated.authorize(headers, 'GET').code, 'UNAUTHENTICATED');
  time += 8 * 60 * 60 * 1000 + 1;
  assert.equal(auth.authorize(headers, 'GET').code, 'UNAUTHENTICATED');
});

test('invalid login is bounded and admin bearer can publish', () => {
  const auth = createAuth(env);
  for (let i = 0; i < 5; i++) assert.equal(auth.login('wrong', {}, 'one'), null);
  assert.equal(auth.login(env.STUDIO_ADMIN_TOKEN, {}, 'one'), null);
  assert.equal(auth.authorize({ authorization: `Bearer ${env.STUDIO_ADMIN_TOKEN}` }, 'POST', 'admin').ok, true);
  assert.throws(() => createAuth({ ...env, STUDIO_SESSION_SECRET: 'short' }), /AUTH_CONFIG_REQUIRED/);
});
