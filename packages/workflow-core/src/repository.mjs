import { randomUUID } from 'node:crypto';
import { clone, fail, freeze } from './common.mjs';
import { compileWorkflow } from './compiler.mjs';

export function createWorkflowRepository({ resolveSubflow } = {}) {
  const drafts = new Map();
  const versions = new Map();
  const runs = new Map();
  const counts = new Map();
  return {
    saveDraft(draft) {
      const plan = compileWorkflow(draft, { resolveSubflow });
      drafts.set(plan.workflowId, clone(plan.workflow));
      return plan.workflowId;
    },
    publish(workflowId) {
      const draft = drafts.get(workflowId);
      if (!draft) fail('DRAFT_NOT_FOUND');
      const plan = compileWorkflow(draft, { resolveSubflow });
      const version = (counts.get(workflowId) ?? 0) + 1;
      counts.set(workflowId, version);
      const published = freeze({ workflowVersionId: `${workflowId}:v${version}`, contentHash: plan.contentHash,
        workflow: clone(plan.workflow), plan });
      versions.set(published.workflowVersionId, published);
      return published;
    },
    getPublished(workflowVersionId) { return versions.get(workflowVersionId) ?? null; },
    createRun(workflowVersionId) {
      if (!versions.has(workflowVersionId)) fail('VERSION_NOT_FOUND');
      const run = freeze({ runId: randomUUID(), workflowVersionId });
      runs.set(run.runId, run);
      return run;
    },
    getRunPlan(runId) {
      const run = runs.get(runId);
      return run ? versions.get(run.workflowVersionId) : null;
    },
  };
}
