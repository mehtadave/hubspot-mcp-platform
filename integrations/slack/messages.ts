import type { App } from '@slack/bolt';
import type { SlackDependencies } from './types.js';
import type { SlackAuthMiddleware } from './auth-middleware.js';
import { formatToolList, formatPendingList } from './formatters.js';

export function registerMessageHandler(app: App, deps: SlackDependencies, _auth: SlackAuthMiddleware): void {
  app.event('app_mention', async ({ event, say }) => {
    const text = event.text.replace(/<@[A-Z0-9]+>/gi, '').trim().toLowerCase();

    if (text.includes('help') || text.includes('list')) {
      await say({ blocks: formatToolList(deps.registry.listTools()) });
      return;
    }

    if (text.includes('pending') || text.includes('approval')) {
      await say({ blocks: formatPendingList(deps.approvalQueue.getPending()) });
      return;
    }

    await say({
      text:
        `👋 I can help with HubSpot operations! Here's how:\n\n` +
        `• \`/hubspot create_contact {"email": "jane@acme.com"}\` — Run a skill\n` +
        `• \`/hubspot-list\` — See all available skills\n` +
        `• \`/hubspot-pending\` — Check pending approvals\n\n` +
        `For full natural language support, connect this MCP server to Claude or another AI agent.`,
    });
  });
}
