import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { createAuth } from '../apps/server/src/auth.mjs';
import { guestCanRun, guestCreationQuota } from '../apps/server/src/guest-policy.mjs';
import { createConnection, createStore, initializeSchema } from '../apps/server/src/mysql-store.mjs';
import { compileWorkflow } from '@agent-workflow-studio/workflow-core';
import { fileURLToPath } from 'node:url';
import { loadWorkflowDraft } from '../scripts/draft-builder.mjs';

test('released quiz draft is guest-eligible only with opt-in; a repair tool is never eligible', async () => {
  const { workflow } = await loadWorkflowDraft(fileURLToPath(new URL('../demos/quiz-demo/draft/', import.meta.url)));
  assert.equal(guestCanRun(workflow, false), false);
  assert.equal(guestCanRun(workflow, true), true);
  const unapproved = { ...workflow, nodes: [...workflow.nodes, { type: 'tool', config: { tool: 'quiz-lab.repair@1' } }] };
  assert.equal(guestCanRun(unapproved, true), false);
});

test('visitors get distinct signed sessions, reuse them until expiry and cannot approve or publish', () => {
  let now = 0;
  const auth = createAuth({ STUDIO_SESSION_SECRET: 's'.repeat(48), STUDIO_ADMIN_TOKEN: 'a'.repeat(32),
    STUDIO_OPERATOR_TOKEN: 'o'.repeat(32), STUDIO_VIEWER_TOKEN: 'v'.repeat(32) }, () => now);
  const origin = 'http://127.0.0.1:4345';
  assert.equal(auth.bootstrap({}), null);
  assert.equal(auth.bootstrap({ origin: 'https://other.invalid' }), null);
  const a = auth.bootstrap({ origin }); const b = auth.bootstrap({ origin });
  assert.notEqual(a.tenantId, b.tenantId);
  assert.match(a.cookie, /HttpOnly; SameSite=Strict/);
  const cookie = a.cookie.split(';')[0];
  assert.deepEqual(auth.bootstrap({ cookie, origin }), { role: 'guest', tenantId: a.tenantId, cookie: null });
  assert.equal(auth.authorize({ cookie, origin }, 'POST', 'runner').ok, true);
  for (const role of ['operator', 'admin']) assert.equal(auth.authorize({ cookie, origin }, 'POST', role).ok, false);
  now += 8 * 3600 * 1000;
  assert.notEqual(auth.bootstrap({ cookie, origin }).tenantId, a.tenantId);
  for (const type of ['llm','plan','image','effect','approval','subflow','agent','mcp']) {
    assert.equal(guestCanRun({ nodes: [{ type }] }), false);
  }
});

test('publishing does not promote; only a reviewed successful local run can advance its release',
  { skip: process.env.DB_INTEGRATION !== '1' }, async () => {
    const db = createConnection(process.env); const id = 'release-' + randomUUID().slice(0,8); const ids = [];
    try {
      await initializeSchema(db); const store = createStore(db);
      const workflow = { id, inputSchema: { type: 'object' }, outputSchema: { type: 'object' },
        nodes: [{ id: 'start', type: 'start' }, { id: 'end', type: 'end' }], edges: [{ from: 'start', to: 'end' }] };
      const publish = async name => (await store.publish(compileWorkflow({ ...workflow, name }))).workflowVersionId;
      const record = async (workflowVersionId, status) => { const runId = randomUUID(); ids.push(runId);
        await store.createRun({ runId, workflowVersionId, tenantId: 'local', inputs: {}, status, result: { workflowVersionId, status } }); return runId; };
      const v1 = await publish('one'); const r1 = await record(v1, 'COMPLETED');
      assert.equal(await store.getAcceptedVersion(id), null); await store.acceptRun(r1);
      const v2 = await publish('two');
      await assert.rejects(store.acceptRun(await record(v2, 'FAILED')), /REQUIRES_COMPLETED/);
      assert.equal((await store.getAcceptedVersion(id)).workflowVersionId, v1);
      await store.acceptRun(await record(v2, 'COMPLETED'));
      await assert.rejects(store.acceptRun(r1), /NEWER_VERSION/);
      assert.deepEqual((await store.listAcceptedVersions()).filter(v => v.workflowId === id).map(v => v.workflowVersionId), [v2]);
      assert.ok(await store.getVersion(v1));
    } finally {
      await db.models.WorkflowAcceptance.destroy({ where: { workflowId: id } });
      await db.models.WorkflowRun.destroy({ where: { runId: ids } });
      await db.models.WorkflowVersion.destroy({ where: { workflowId: id } });
      await db.models.WorkflowHead.destroy({ where: { workflowId: id } }); await db.close();
    }
  });
test('guest creation is opt-in, tool-scoped and capped across fresh guest identities', () => {
  const flow = { id: 'quiz-creation-demo', nodes: [{ type: 'llm' }, { type: 'tool', config: { tool: 'quiz-lab.validate@1' } }] };
  assert.equal(guestCanRun(flow, false), false); assert.equal(guestCanRun(flow, true), true);
  assert.equal(guestCanRun({ ...flow, nodes: [{ type: 'subflow' }] }, true), false);
  let now = 0; const reserve = guestCreationQuota(() => now);
  for (let i = 0; i < 3; i++) assert.equal(reserve('guest-a', flow.id), true);
  assert.equal(reserve('guest-a', 'creative-image-demo'), false);
  for (let i = 0; i < 9; i++) assert.equal(reserve('guest-' + i, flow.id), true);
  assert.equal(reserve('guest-new', flow.id), false);
  now += 3600000; assert.equal(reserve('guest-new', flow.id), true);
});
