import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { loadMcpTools } from '@langchain/mcp-adapters';

export function createStdioMcpConnector({ catalog }) {
  if (!catalog || typeof catalog !== 'object') throw Error('INVALID_MCP_CATALOG');
  return async ({ serverId, credentialRef, expectedTools, signal }) => {
    const config = Object.hasOwn(catalog, serverId) ? catalog[serverId] : null;
    if (!config || config.credentialRef !== credentialRef || typeof config.command !== 'string'
      || !Array.isArray(config.args) || !Array.isArray(expectedTools) || signal?.aborted) throw Error('MCP_NOT_ALLOWED');
    const client = new Client({ name: 'agent-workflow-studio', version: '0.1.0' });
    const transport = new StdioClientTransport({ command: config.command, args: config.args,
      env: { PATH: process.env.PATH ?? '', ...(config.env ?? {}) }, stderr: 'pipe' });
    let closing;
    const close = () => {
      if (!closing) { signal?.removeEventListener('abort', onAbort); closing = client.close(); }
      return closing;
    };
    const onAbort = () => { void close().catch(() => {}); };
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      await client.connect(transport);
      const discovered = await loadMcpTools(serverId, client, { prefixToolNameWithServerName: false, throwOnLoadError: true });
      const allowed = new Map(discovered.filter(tool => expectedTools.some(item => item.name === tool.name)).map(tool => [tool.name, tool]));
      if (!expectedTools.every(item => allowed.has(item.name))) throw Error('MCP_TOOL_MISSING');
      return {
        async callTool(name, args) {
          if (!allowed.has(name) || signal?.aborted) throw Error('MCP_TOOL_NOT_ALLOWED');
          const result = await allowed.get(name).invoke(args, { signal });
          if (typeof result !== 'string') throw Error('MCP_TOOL_FAILED');
          return JSON.parse(result);
        },
        close,
      };
    } catch (error) {
      await close().catch(() => {});
      throw error;
    }
  };
}
