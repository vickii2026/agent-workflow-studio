import { fileURLToPath } from 'node:url';
import { createAgentExecutors, createMcpRegistry, createStdioMcpConnector,
  createToolRegistry } from '@agent-workflow-studio/agent-runtime';
import { createModelGateway, createToolCallingModel } from '@agent-workflow-studio/model-gateway';
import { RuntimeError, startWorkflowRun } from '@agent-workflow-studio/node-runtime';
import { hashCandidate } from './mysql-durability.mjs';
import { registerConfigReviewTools } from '../../../demos/config-review-demo/src/tools.mjs';
import { registerIncidentTools } from '../../../demos/incident-analysis-agent/src/tools.mjs';
import { inspectQuiz, validateQuiz } from '../../../demos/quiz-demo/src/validate.mjs';
import { createTrendsProvider, verifyTrendSelection } from '../../../demos/creative-demo/src/trends.mjs';
import { createImageGateway } from '../../../demos/creative-demo/src/image-gateway.mjs';
import { designIllustration } from '../../../demos/creative-demo/src/illustration.mjs';

const schema = { type: 'object', properties: { value: { type: 'string' } }, required: ['value'], additionalProperties: false };
const apps = new Map([
  ['config-review-flow', 'config-review-demo'], ['incident-analysis-flow', 'incident-analysis-demo'],
  ['quiz-creation-demo', 'quiz-lab'], ['creative-image-demo', 'creative-lab'],
]);
const objectSchema = { type: 'object' };

function priceFrom(env) {
  const inputUsdPerMillion = Number(env.LLM_INPUT_USD_PER_MILLION);
  const outputUsdPerMillion = Number(env.LLM_OUTPUT_USD_PER_MILLION);
  if (!env.LLM_INPUT_USD_PER_MILLION || !env.LLM_OUTPUT_USD_PER_MILLION
    || !Number.isFinite(inputUsdPerMillion) || !Number.isFinite(outputUsdPerMillion)
    || inputUsdPerMillion < 0 || outputUsdPerMillion < 0) throw new RuntimeError('MODEL_PRICING_NOT_CONFIGURED');
  return { inputUsdPerMillion, outputUsdPerMillion };
}

export function createServerRuntime({ env = process.env, gateway = createModelGateway({ env }),
  agentModelFor, mcpConnector, store, trendProvider = createTrendsProvider(),
  imageGateway = createImageGateway({ env }) } = {}) {
  const tools = createToolRegistry();
  registerConfigReviewTools(tools);
  registerIncidentTools(tools);
  tools.register({ appId: 'quiz-lab', name: 'diagnose', version: 1, inputSchema: objectSchema,
    outputSchema: objectSchema, permission: 'quiz-read', risk: 'read', idempotent: true,
    execute: async ({ quiz }) => inspectQuiz(quiz) });
  tools.register({ appId: 'quiz-lab', name: 'validate', version: 1, inputSchema: objectSchema,
    outputSchema: objectSchema, permission: 'quiz-read', risk: 'read', idempotent: true,
    execute: async ({ quiz }) => validateQuiz(quiz) });
  tools.register({ appId: 'creative-lab', name: 'trending', version: 1, inputSchema: objectSchema,
    outputSchema: objectSchema, permission: 'trend-read', risk: 'read', idempotent: true,
    execute: async ({ theme }, { signal }) => trendProvider.search({ theme, signal }) });
  tools.register({ appId: 'creative-lab', name: 'verify-trend', version: 1, inputSchema: objectSchema,
    outputSchema: objectSchema, permission: 'trend-read', risk: 'read', idempotent: true,
    execute: async ({ analysis, trends }) => verifyTrendSelection({ analysis, trends }) });
  tools.register({ appId: 'demo-lab', name: 'echo', version: 1, inputSchema: schema, outputSchema: schema,
    permission: 'demo-read', risk: 'read', idempotent: true, execute: async ({ value }) => ({ value }) });
  const fixture = fileURLToPath(new URL('../../../demos/read-only-mcp-server.mjs', import.meta.url));
  const connect = mcpConnector ?? createStdioMcpConnector({ catalog: {
    'local-fixture': { command: process.execPath, args: [fixture], credentialRef: 'local-fixture' },
  } });
  const mcp = createMcpRegistry({ allowedServerIds: ['local-fixture'], connect });
  mcp.register({ appId: 'demo-lab', serverId: 'local-fixture', credentialRef: 'local-fixture', tools: [
    { name: 'lookup', version: 1, inputSchema: schema, outputSchema: schema,
      permission: 'demo-read', risk: 'read', idempotent: true },
  ] });
  mcp.bindTools(tools);

  function registryFor(published, resolveSubflow, depth = 0) {
    if (depth >= 16) throw new RuntimeError('SUBFLOW_DEPTH_EXCEEDED');
    const appId = apps.get(published.workflow.id) ?? 'demo-lab';
    const permissions = appId === 'config-review-demo' ? ['config-read']
      : appId === 'incident-analysis-demo' ? ['incident-read']
        : appId === 'quiz-lab' ? ['quiz-read'] : appId === 'creative-lab' ? ['trend-read'] : ['demo-read'];
    const registry = createAgentExecutors({ gateway, tools,
      agentModelFor: (config, node) => agentModelFor?.(config, node) ?? createToolCallingModel({
        model: config.model ?? env.LLM_MODEL ?? 'deepseek-flash', env, price: priceFrom(env),
      }),
      contextForNode: node => ({ appId, permissions,
        ...(Array.isArray(node.config?.allowedTools) ? { allowedTools: node.config.allowedTools } : {}) }),
    });
    registry.register('transform', async ({ config }) => ({ outputs: { value: config.value ?? null } }));
    registry.register('artifact', async ({ config, node, run }) => {
      if (appId !== 'quiz-lab' || config.kind !== 'quiz' || !store?.saveAsset || !store?.findAssetForNode) {
        throw new RuntimeError('ARTIFACT_NOT_CONFIGURED');
      }
      const tenantId = run.metadata.tenantId ?? 'local';
      const prior = await store.findAssetForNode(run.id, node.id, tenantId);
      if (prior) return { outputs: { assetId: prior.assetId, mimeType: prior.mimeType } };
      let quiz;
      try { quiz = validateQuiz(config.value); } catch { throw new RuntimeError('QUIZ_INVALID'); }
      const item = await store.saveAsset({ tenantId, runId: run.id, nodeId: node.id,
        workflowVersionId: run.versionId, kind: 'quiz', title: config.title,
        mimeType: 'application/json', body: Buffer.from(JSON.stringify(quiz)),
        metadata: { theme: config.title } });
      return { outputs: { assetId: item.assetId, mimeType: item.mimeType } };
    });
    registry.register('image', async ({ config, node, run, signal, traceCall }) => {
      if (appId !== 'creative-lab' || !store?.saveAsset || !store?.findAssetForNode) {
        throw new RuntimeError('IMAGE_STORE_NOT_CONFIGURED');
      }
      const tenantId = run.metadata.tenantId ?? 'local';
      const prior = await store.findAssetForNode(run.id, node.id, tenantId);
      const output = item => ({ outputs: { assetId: item.assetId, mimeType: item.mimeType,
        ...(config.fallback === 'ai-vector' && { tokens: item.metadata?.designTokens ?? 0 }) } });
      if (prior) return output(prior);
      if (typeof config.theme !== 'string' || !config.theme.trim() || config.theme.length > 80
        || typeof config.prompt !== 'string' || config.prompt.length < 20 || config.prompt.length > 1800
        || typeof config.copy?.headline !== 'string' || config.copy.headline.length > 40
        || !['supported', 'theme_only'].includes(config.trend?.confidence)) {
        throw new RuntimeError('IMAGE_CONFIG_INVALID');
      }
      let generated;
      try { generated = await (traceCall ? traceCall('image', {}, () => imageGateway.generate({ prompt: config.prompt, signal }))
        : imageGateway.generate({ prompt: config.prompt, signal })); }
      catch (error) {
        if (!signal?.aborted && config.fallback === 'ai-vector' && error?.message === 'IMAGE_RATE_LIMITED') {
          generated = await designIllustration({ registry, prompt: config.prompt, signal, traceCall });
        } else throw new RuntimeError(/^IMAGE_[A-Z_]+$/.test(error?.message) ? error.message : 'IMAGE_FAILED');
      }
      const item = await store.saveAsset({ tenantId, runId: run.id, nodeId: node.id,
        workflowVersionId: run.versionId, kind: 'image', title: config.copy.headline || config.theme,
        mimeType: generated.mimeType, body: generated.body,
        metadata: { theme: config.theme, prompt: config.prompt, copy: config.copy,
          trend: config.trend, model: generated.model, generationMode: generated.generationMode ?? 'image-model',
          designTokens: generated.tokens ?? 0 } });
      return output(item);
    });
    registry.register('condition', async ({ config }) => ({ outputs: {}, route: config.route }));
    registry.register('approval', async ({ config }) => {
      if (typeof config.reviewerId !== 'string' || typeof config.target !== 'string'
        || config.candidate === undefined || !Number.isSafeInteger(config.baselineVersion)) {
        throw new RuntimeError('INVALID_APPROVAL_CONFIG');
      }
      return { waitForApproval: true, approval: { reviewerId: config.reviewerId, target: config.target,
        candidateHash: hashCandidate(config.candidate), candidate: config.candidate,
        baselineVersion: config.baselineVersion,
        ttlMs: config.ttlMs ?? 60_000 } };
    });
    registry.register('effect', async ({ config, run }) => {
      if (!store?.executeOperation) throw new RuntimeError('OPERATION_STORE_NOT_CONFIGURED');
      const result = await store.executeOperation({ ...config, runId: run.id });
      return { outputs: { result } };
    });
    registry.register('subflow', async ({ config, inputs, signal, traceCall }) => {
      const nested = await resolveSubflow(config.workflowVersionId);
      if (!nested) throw new RuntimeError('SUBFLOW_NOT_FOUND');
      const child = startWorkflowRun({ published: nested, registry: registryFor(nested, resolveSubflow, depth + 1),
        inputs: config.inputs ?? inputs, signal, maxConcurrency: 3 });
      const result = await (traceCall ? traceCall('subflow', { workflowVersionId: nested.workflowVersionId },
        () => child.completion) : child.completion);
      if (result.status !== 'COMPLETED') throw new RuntimeError('SUBFLOW_FAILED');
      return { outputs: { status: result.status, nodes: result.nodes } };
    });
    return registry;
  }
  return { registryFor, tools };
}
