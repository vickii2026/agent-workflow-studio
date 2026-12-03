import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

const server = new McpServer({ name: 'read-only-fixture', version: '1.0.0' });
server.registerTool('lookup', { inputSchema: z.object({ value: z.string() }) }, async ({ value }) => ({
  content: [{ type: 'text', text: JSON.stringify({ value: `fixture:${value}` }) }],
}));
server.registerTool('slow', { inputSchema: z.object({ value: z.string() }) }, async () => new Promise(() => {}));
await server.connect(new StdioServerTransport());
