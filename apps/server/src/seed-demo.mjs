import { createConnection, createStore } from './mysql-store.mjs';
import { createWorkflowService } from './workflow-service.mjs';
import { manifest as configReview } from '../../../demos/config-review-demo/src/registration.mjs';
import { manifest as incident } from '../../../demos/incident-analysis-agent/src/registration.mjs';
import { loadWorkflowDraft } from '../../../scripts/draft-builder.mjs';
import { fileURLToPath } from 'node:url';

import { runnable, editorial, toolMcp, multiAgent, approvalEffect, subflowFor } from '../../../demos/catalog.mjs';

const connection = createConnection(process.env);
try {
  await connection.authenticate();
  const store = createStore(connection);
  const service = createWorkflowService(store);
  const existing = await service.listVersions();
  const quiz = await loadWorkflowDraft(fileURLToPath(new URL('../../../demos/quiz-demo/draft/', import.meta.url)));
  const creative = await loadWorkflowDraft(fileURLToPath(new URL('../../../demos/creative-demo/draft/', import.meta.url)));
  for (const workflow of [runnable, editorial, toolMcp, multiAgent, approvalEffect, configReview.workflow,
    incident.workflow, quiz.workflow, creative.workflow]) {
    const plan = await service.validate(workflow);
    if (existing.some(item => item.workflowId === workflow.id && item.contentHash === plan.contentHash)) continue;
    const published = await service.publish(workflow);
    process.stdout.write(`Published ${published.workflowVersionId}\n`);
  }
  const toolVersion = (await service.listVersions()).find(item => item.workflowId === toolMcp.id)?.workflowVersionId;
  const subflow = subflowFor(toolVersion);
  const plan = await service.validate(subflow);
  if (!existing.some(item => item.workflowId === subflow.id && item.contentHash === plan.contentHash)) {
    const published = await service.publish(subflow);
    process.stdout.write(`Published ${published.workflowVersionId}\n`);
  }
  // A new installation needs one verified, free entry point. Never run arbitrary published heads.
  const head = await store.getLatestVersion(runnable.id);
  if (!(await store.getAcceptedVersion(runnable.id)) && head.contentHash === (await service.validate(runnable)).contentHash) {
    const inputs = { request: 'synthetic acceptance check' };
    const { runId } = await service.startRun({ workflowVersionId: head.workflowVersionId, inputs });
    let row;
    for (let i = 0; i < 200; i++) {
      row = await service.getRun(runId);
      if (row.status !== 'RUNNING') break;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    if (row?.status !== 'COMPLETED' || row.result.nodes.normalize.outputs.value !== inputs.request
      || row.result.nodes.summarize.outputs.value !== 'ready') throw Error('DEMO_ACCEPTANCE_FAILED');
    await store.acceptRun(runId);
  }
} finally {
  await connection.close();
}
