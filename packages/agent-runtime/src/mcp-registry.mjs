import { idPattern } from './common.mjs';

export function createMcpRegistry({ allowedServerIds = [], connect } = {}) {
  if (!Array.isArray(allowedServerIds) || typeof connect !== 'function') throw Error('INVALID_MCP_REGISTRY');
  const servers = new Map();
  return {
    register(item) {
      if (!item || !idPattern.test(item.appId) || !idPattern.test(item.serverId)
        || !allowedServerIds.includes(item.serverId) || !idPattern.test(item.credentialRef)
        || !Array.isArray(item.tools) || servers.has(`${item.appId}.${item.serverId}`)) throw Error('MCP_SERVER_NOT_ALLOWED');
      servers.set(`${item.appId}.${item.serverId}`, item);
    },
    bindTools(tools) {
      for (const server of servers.values()) for (const tool of server.tools) {
        tools.register({ ...tool, appId: server.appId, source: 'mcp', idempotent: tool.idempotent ?? false,
          execute: async (args, context) => {
            const client = await connect({ serverId: server.serverId, credentialRef: server.credentialRef,
              expectedTools: server.tools, signal: context.signal });
            if (!client || typeof client.callTool !== 'function' || typeof client.close !== 'function') throw Error('MCP_CLIENT_INVALID');
            try { return await client.callTool(tool.name, args, { signal: context.signal }); }
            finally { await client.close(); }
          } });
      }
    },
  };
}
