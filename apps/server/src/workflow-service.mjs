import { compileWorkflow, WorkflowError } from '@agent-workflow-studio/workflow-core';
import { RuntimeError } from '@agent-workflow-studio/node-runtime';
import { guestCanRun } from './guest-policy.mjs';
import { createRunService } from './run-service.mjs';
import { createServerRuntime } from './runtime-factory.mjs';
import { manifest as configReview } from '../../../demos/config-review-demo/src/registration.mjs';
import { manifest as incident } from '../../../demos/incident-analysis-agent/src/registration.mjs';

const catalog = [
  { appId: 'editorial-demo', title: 'Editorial outline', workflowId: 'editorial-plan' },
  { appId: configReview.appId, title: 'Configuration review', workflowId: configReview.workflow.id },
  { appId: incident.appId, title: 'Incident analysis', workflowId: incident.workflow.id },
  { appId: 'quiz-lab', title: 'Interactive quiz generation', workflowId: 'quiz-creation-demo' },
  { appId: 'creative-lab', title: 'Creative image generation', workflowId: 'creative-image-demo' },
];
const supported = new Set(['start', 'end', 'transform', 'condition', 'approval', 'effect', 'subflow', 'llm', 'agent', 'plan', 'tool', 'mcp', 'artifact', 'image']);

export class ServiceError extends Error {
  constructor(code, status = 400) { super(code); this.code = code; this.status = status; }
}

async function loadSubflows(workflow, store, versions = new Map(), depth = 0) {
  if (depth >= 16) throw new WorkflowError('SUBFLOW_DEPTH_EXCEEDED');
  for (const node of workflow?.nodes ?? []) {
    if (node.type !== 'subflow') continue;
    const id = node.config?.workflowVersionId;
    if (typeof id !== 'string' || versions.has(id)) continue;
    const published = await store.getVersion(id);
    if (!published) continue;
    versions.set(id, published);
    await loadSubflows(published.workflow, store, versions, depth + 1);
  }
  return versions;
}

export function createWorkflowService(store, { runtime = createServerRuntime({ store }) } = {}) {
  if (!store?.getVersion || !store?.publish || !store?.createRun || !store?.saveCheckpoint
    || !store?.listCheckpoints || !store?.claimRecovery || !store?.listRuns) throw new ServiceError('INVALID_STORE');
  const runs = createRunService(store, runtime, async id => {
    const version = await store.getVersion(id);
    if (!version) throw new ServiceError('VERSION_NOT_FOUND', 404);
    return version;
  }, ServiceError);
  return {
    ...runs,
    async listAssets(kind, tenantId = 'local') {
      if (!store.listAssets) throw new ServiceError('ASSET_STORE_NOT_CONFIGURED', 503);
      return store.listAssets({ kind, tenantId });
    },
    async getAsset(id, tenantId = 'local') {
      const item = await store.getAsset?.(id, tenantId);
      if (!item) throw new ServiceError('ASSET_NOT_FOUND', 404);
      return item;
    },
    catalog: () => structuredClone(catalog),
    async listVersions(acceptedOnly = false, guest = false) {
      const entries = acceptedOnly ? await store.listAcceptedVersions() : await store.listVersions();
      return entries.filter(item => !guest || guestCanRun(item.workflow)).map(({ workflow, ...meta }) => ({ ...meta, name: workflow?.name ?? workflow?.id,
        executionAvailable: workflow?.nodes?.every(node => supported.has(node.type)) ?? false }));
    },
    async getVersion(id) {
      const version = await store.getVersion(id);
      if (!version) throw new ServiceError('VERSION_NOT_FOUND', 404);
      return { ...version, executionAvailable: version.workflow.nodes.every(node => supported.has(node.type)) };
    },
    async validate(workflow) {
      const versions = await loadSubflows(workflow, store);
      return compileWorkflow(workflow, { resolveSubflow: id => versions.get(id) ?? null });
    },
    async publish(workflow) {
      const plan = await this.validate(workflow);
      return store.publish(plan);
    },
  };
}

export function publicError(error) {
  if (error instanceof WorkflowError) return { status: 422, body: { code: error.code, location: error.location ?? null } };
  if (error instanceof RuntimeError) return { status: 422, body: { code: error.code } };
  if (error instanceof ServiceError) return { status: error.status, body: { code: error.code } };
  return { status: 500, body: { code: 'INTERNAL_ERROR' } };
}
