import type { App } from '@slack/bolt';
import type { SlackDependencies } from './types.js';
import type { SlackAuthMiddleware } from './auth-middleware.js';
import { formatSkillResult, formatToolList, formatPendingList, formatPendingApproval } from './formatters.js';

export function registerCommands(app: App, deps: SlackDependencies, auth: SlackAuthMiddleware): void {
  // /hubspot <skill_name> <json_args>
  app.command('/hubspot', async ({ command, ack, respond }) => {
    await ack();
    const parts = command.text.trim().split(/\s+/);
    const skillName = parts[0];
    const argsRaw = parts.slice(1).join(' ');

    if (!skillName) {
      await respond({ text: 'Usage: `/hubspot <skill_name> {"key": "value"}`\nUse `/hubspot-list` to see available skills.' });
      return;
    }

    const userRole = auth.resolveRole(command.user_id);
    let args: unknown;
    try {
      args = argsRaw ? JSON.parse(argsRaw) : {};
    } catch {
      await respond({ text: `❌ Invalid JSON arguments.\nUsage: \`/hubspot ${skillName} {"key": "value"}\`` });
      return;
    }

    try {
      const result = await deps.registry.executeTool(skillName, args, { user: `slack:${command.user_id}`, role: userRole });

      if ('pendingApproval' in result && result.pendingApproval) {
        const channel = process.env.SLACK_APPROVAL_CHANNEL;
        if (channel) {
          await app.client.chat.postMessage({
            token: process.env.SLACK_BOT_TOKEN,
            channel,
            text: `🔔 Approval needed: ${result.skillName}`,
            blocks: formatPendingApproval(result.actionId, result.skillName, result.riskLevel, result.description, command.user_id, result.expiresAt, result.maskedInput),
          });
        }
        await respond({ text: `⏳ *${skillName}* requires approval. Action ID: \`${result.actionId}\`` });
      } else {
        const parsed = JSON.parse(result.content[0].text);
        await respond({ blocks: formatSkillResult(skillName, parsed) });
      }
    } catch (error) {
      await respond({ text: `❌ Error: ${error instanceof Error ? error.message : String(error)}` });
    }
  });

  // /hubspot-list — Show available skills
  app.command('/hubspot-list', async ({ ack, respond }) => {
    await ack();
    await respond({ blocks: formatToolList(deps.registry.listTools()) });
  });

  // /hubspot-pending — Show pending approvals
  app.command('/hubspot-pending', async ({ ack, respond }) => {
    await ack();
    await respond({ blocks: formatPendingList(deps.approvalQueue.getPending()) });
  });
}
