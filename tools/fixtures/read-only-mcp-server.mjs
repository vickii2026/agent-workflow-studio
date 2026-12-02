import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import * as z from 'zod/v4';

void serveStdio(() => {
  const server = new McpServer({ name: 'read-only-fixture', version: '1.0.0' });
  server.registerTool('lookup', { inputSchema: z.object({ value: z.string() }) }, async ({ value }) => ({
    content: [{ type: 'text', text: JSON.stringify({ value: `fixture:${value}` }) }],
  }));
  server.registerTool('slow', { inputSchema: z.object({ value: z.string() }) }, async () => new Promise(() => {}));
  return server;
});
