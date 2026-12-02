const transitions = {
  PENDING: ['READY', 'SKIPPED', 'CANCELLED'],
  READY: ['RUNNING', 'SKIPPED', 'CANCELLED'],
  RUNNING: ['COMPLETED', 'FAILED', 'WAITING_APPROVAL', 'CANCELLED'],
  WAITING_APPROVAL: ['READY', 'CANCELLED'],
  COMPLETED: [], FAILED: [], SKIPPED: [], CANCELLED: [],
};
export const terminal = new Set(['COMPLETED', 'FAILED', 'SKIPPED', 'CANCELLED']);

export class RuntimeError extends Error {
  constructor(code) { super(code); this.code = code; }
}

export function transitionNode(from, to) {
  if (!transitions[from]?.includes(to)) throw new RuntimeError('INVALID_NODE_TRANSITION');
  return to;
}

export function createExecutorRegistry(initial = {}) {
  const executors = new Map([['start', async () => ({ outputs: {} })], ['end', async () => ({ outputs: {} })]]);
  const registry = {
    register(type, execute) {
      if (typeof type !== 'string' || typeof execute !== 'function' || executors.has(type)) throw new RuntimeError('INVALID_EXECUTOR');
      executors.set(type, execute);
      return registry;
    },
    execute(type, context) {
      const execute = executors.get(type);
      if (!execute) throw new RuntimeError('EXECUTOR_NOT_FOUND');
      return execute(context);
    },
  };
  for (const [type, execute] of Object.entries(initial)) registry.register(type, execute);
  return registry;
}
