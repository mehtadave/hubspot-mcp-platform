import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { SSEServerTransport } from '@modelcontextprotocol/sdk/server/sse.js';
import express from 'express';
import helmet from 'helmet';

export type TransportMode = 'stdio' | 'sse';

/** Start the MCP server on the configured transport. */
export async function startTransport(
  server: Server,
  mode: TransportMode,
  port: number
): Promise<void> {
  if (mode === 'stdio') {
    const transport = new StdioServerTransport();
    await server.connect(transport);
    console.log('[transport] MCP server running on stdio');
    return;
  }

  // SSE transport
  const app = express();
  app.use(helmet());

  let sseTransport: SSEServerTransport | null = null;

  app.get('/sse', (req, res) => {
    sseTransport = new SSEServerTransport('/messages', res);
    server.connect(sseTransport);
  });

  app.post('/messages', (req, res) => {
    if (!sseTransport) {
      res.status(400).json({ error: 'No SSE connection established' });
      return;
    }
    sseTransport.handlePostMessage(req, res);
  });

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
  });

  app.listen(port, () => {
    console.log(`[transport] MCP server running on SSE at http://localhost:${port}/sse`);
  });
}
