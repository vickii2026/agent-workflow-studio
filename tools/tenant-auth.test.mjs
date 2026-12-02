import test from 'node:test';
import assert from 'node:assert/strict';
import { createAuth } from '../apps/server/src/auth.mjs';

const env = { STUDIO_SESSION_SECRET: 's'.repeat(48), STUDIO_VIEWER_TOKEN: 'v'.repeat(32),
  STUDIO_OPERATOR_TOKEN: 'o'.repeat(32), STUDIO_ADMIN_TOKEN: 'a'.repeat(32),
  STUDIO_TENANT_TOKENS_JSON: JSON.stringify({ 'tenant-b': { operator: 'b'.repeat(32) } }) };

test('tenant identity is fixed by a configured token and signed into the session', () => {
  const auth = createAuth(env);
  const login = auth.login('b'.repeat(32));
  assert.equal(login.role, 'operator');
  assert.equal(login.tenantId, 'tenant-b');
  assert.equal(auth.authorize({ cookie: login.cookie }, 'GET', 'viewer').tenantId, 'tenant-b');
  assert.equal(auth.authorize({ authorization: `Bearer ${env.STUDIO_OPERATOR_TOKEN}` }, 'GET').tenantId, 'local');
  const rotated = createAuth({ ...env, STUDIO_TENANT_TOKENS_JSON: JSON.stringify({ 'tenant-b': { operator: 'c'.repeat(32) } }) });
  assert.equal(rotated.authorize({ cookie: login.cookie }, 'GET').code, 'UNAUTHENTICATED');
});

test('tenant token configuration rejects duplicates and invalid tenant IDs', () => {
  assert.throws(() => createAuth({ ...env, STUDIO_TENANT_TOKENS_JSON: JSON.stringify({ 'tenant-b': {
    operator: env.STUDIO_OPERATOR_TOKEN,
  } }) }), /AUTH_CONFIG_REQUIRED/);
  assert.throws(() => createAuth({ ...env, STUDIO_TENANT_TOKENS_JSON: JSON.stringify({ '../bad': {
    operator: 'b'.repeat(32),
  } }) }), /AUTH_CONFIG_REQUIRED/);
  assert.throws(() => createAuth({ ...env, STUDIO_TENANT_TOKENS_JSON: JSON.stringify({ 'tenant-b': {
    admin: 'b'.repeat(32),
  } }) }), /AUTH_CONFIG_REQUIRED/);
});
