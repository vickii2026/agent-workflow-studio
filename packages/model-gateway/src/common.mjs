export const profiles = Object.freeze({
  'deepseek-flash': { provider: 'deepseek', url: 'https://api.deepseek.com/chat/completions' },
  'deepseek-v4-pro': { provider: 'deepseek', url: 'https://api.deepseek.com/chat/completions' },
  'gpt-6-astra': { provider: 'openai', url: 'https://api.openai.com/v1/chat/completions' },
  'gpt-6-sol': { provider: 'openai', url: 'https://api.openai.com/v1/chat/completions' },
  'gpt-6-luna': { provider: 'openai', url: 'https://api.openai.com/v1/chat/completions' },
});

export class ModelGatewayError extends Error {
  constructor(code, status = 502) {
    super(code);
    this.name = 'ModelGatewayError';
    this.code = code;
    this.status = status;
  }
}

export function boundedInteger(value, fallback, max) {
  const parsed = Number(value ?? fallback);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > max) {
    throw new ModelGatewayError('MODEL_CONFIG_INVALID', 503);
  }
  return parsed;
}

export function validMessages(messages) {
  return Array.isArray(messages) && messages.length > 0 && messages.length <= 100
    && messages.reduce((total, message) => total + (typeof message?.content === 'string' ? message.content.length : 0), 0) <= 100_000
    && messages.every(message => message && typeof message === 'object'
      && ['system', 'user', 'assistant'].includes(message.role)
      && typeof message.content === 'string'
      && message.content.length > 0 && message.content.length <= 100_000);
}
