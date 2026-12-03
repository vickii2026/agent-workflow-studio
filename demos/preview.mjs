import { createWorkflowRepository, validateIntegration } from '../packages/workflow-core/src/index.mjs';
import * as configReview from '../demos/config-review-demo/src/registration.mjs';
import * as incidentAnalysis from '../demos/incident-analysis-agent/src/registration.mjs';

const registrations = [configReview, incidentAnalysis];
for (const registration of registrations) validateIntegration(registration);

const repository = createWorkflowRepository();
repository.saveDraft(configReview.manifest.workflow);
const published = repository.publish(configReview.manifest.workflow.id);
const run = repository.createRun(published.workflowVersionId);

process.stdout.write(`${JSON.stringify({
  appIds: registrations.map(registration => registration.manifest.appId),
  runId: run.runId,
  workflowVersionId: published.workflowVersionId,
  contentHash: published.contentHash,
  layers: published.plan.layers,
  runBoundToVersion: repository.getRunPlan(run.runId) === published,
  executionStatus: 'not_started',
}, null, 2)}\n`);
