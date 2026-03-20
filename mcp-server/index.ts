import 'dotenv/config';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { defaultConfig } from '../configs/default.js';
import { HubSpotAuth } from './auth.js';
import { SkillRegistry } from './registry.js';
import { createRateLimiter } from './middleware.js';
import { startTransport } from './transport.js';
import { AuditLogger } from '../audit/logger.js';
import { ApprovalQueue } from '../human-in-loop/approval-queue.js';
import type { ExecutionContext } from './types.js';

async function main() {
  const config = defaultConfig;

  // ─── Validate environment ───────────────────────────────────────────
  const required = ['HUBSPOT_CLIENT_ID', 'HUBSPOT_CLIENT_SECRET'];
  for (const key of required) {
    if (!process.env[key]) {
      console.error(`Missing required environment variable: ${key}`);
      console.error('Copy .env.example to .env and fill in your HubSpot credentials.');
      process.exit(1);
    }
  }

  // ─── Initialize core services ───────────────────────────────────────
  const auth = new HubSpotAuth(config);
  const hubspotClient = await auth.getClient();
  const rateLimiter = createRateLimiter(config.rateLimit.perSecond);
  const auditLogger = new AuditLogger(config.audit.logPath, config.audit.hashChain);
  const approvalQueue = new ApprovalQueue(config.hitl.timeoutSeconds);

  // ─── Discover and register skills ───────────────────────────────────
  const registry = new SkillRegistry(approvalQueue, auditLogger, hubspotClient, rateLimiter);
  await registry.discoverSkills();

  // ─── Create MCP server ──────────────────────────────────────────────
  const server = new Server(
    { name: 'hubspot-mcp-platform', version: '1.0.0' },
    { capabilities: { tools: {} } }
  );

  // ListTools — returns all registered skill definitions
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    return { tools: registry.listTools() };
  });

  // CallTool — execute a skill by name
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;

    // Default execution context (in production, extract from auth headers or MCP metadata)
    const ctx: ExecutionContext = {
      user: 'mcp-client',
      role: config.security.defaultRole,
    };

    const result = await registry.executeTool(name, args || {}, ctx);
    return result;
  });

  // ─── Start transport ────────────────────────────────────────────────
  await startTransport(server, config.server.transport, config.server.port);

  const tools = registry.listTools();
  console.log(`[server] HubSpot MCP Platform ready — ${tools.length} tools available`);
  tools.forEach((t) => console.log(`  • ${t.name}`));

  // ─── Start Slack bot (conditional) ──────────────────────────────────
  if (config.slack.enabled) {
    try {
      const { startSlackApp } = await import('../integrations/slack/app.js');
      await startSlackApp({ registry, approvalQueue, auditLogger });
    } catch (err) {
      console.warn('[server] Slack integration failed to start:', err);
    }
  }

  // ─── Graceful shutdown ──────────────────────────────────────────────
  const shutdown = async (signal: string) => {
    console.log(`\n[server] ${signal} received. Shutting down...`);
    await auditLogger.flush();
    process.exit(0);
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('[server] Fatal error:', err);
  process.exit(1);
});
