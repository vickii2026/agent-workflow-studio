import assert from 'node:assert/strict';
import test from 'node:test';
import { createConnection, createStore, initializeSchema } from '../apps/server/src/mysql-store.mjs';
import { compileWorkflow } from '../packages/workflow-core/src/index.mjs';

const enabled = process.env.DB_INTEGRATION === '1';
test('MySQL publishes immutable versions atomically and survives reconnect', { skip: !enabled }, async () => {
  const sequelize = createConnection(process.env);
  await initializeSchema(sequelize);
  const store = createStore(sequelize);
  const id = `store-test-${Date.now()}`;
  const plan = compileWorkflow({ id, inputSchema: { type: 'object' }, outputSchema: { type: 'object' },
    nodes: [{ id: 'start', type: 'start' }, { id: 'end', type: 'end' }], edges: [{ from: 'start', to: 'end' }] });
  const [first, second] = await Promise.all([store.publish(plan), store.publish(plan)]);
  assert.deepEqual([first.workflowVersionId, second.workflowVersionId].sort(), [`${id}:v1`, `${id}:v2`]);
  await sequelize.close();
  const reopened = createConnection(process.env);
  const persisted = await createStore(reopened).getVersion(`${id}:v1`);
  assert.equal(persisted.plan.contentHash, plan.contentHash);
  assert.equal(persisted.workflow.id, id);
  await reopened.models.WorkflowVersion.destroy({ where: { workflowId: id } });
  await reopened.models.WorkflowHead.destroy({ where: { workflowId: id } });
  await reopened.close();
});
