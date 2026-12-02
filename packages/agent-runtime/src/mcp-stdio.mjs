import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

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
      const { tools } = await client.listTools();
      if (!expectedTools.every(item => tools.some(remote => remote.name === item.name))) throw Error('MCP_TOOL_MISSING');
      return {
        async callTool(name, args) {
          if (!expectedTools.some(item => item.name === name)) throw Error('MCP_TOOL_NOT_ALLOWED');
          const result = await client.callTool({ name, arguments: args });
          if (result.isError || result.content?.length !== 1 || result.content[0].type !== 'text') throw Error('MCP_TOOL_FAILED');
          return JSON.parse(result.content[0].text);
        },
        close,
      };
    } catch (error) {
      await close().catch(() => {});
      throw error;
    }
  };
}
