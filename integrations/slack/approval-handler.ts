import type { App } from '@slack/bolt';
import type { SlackDependencies } from './types.js';
import { formatSkillResult, formatApprovalConfirmation } from './formatters.js';

export function registerApprovalHandler(app: App, deps: SlackDependencies): void {
  app.action('approve_action', async ({ body, ack, respond }) => {
    await ack();
    const actionId = (body as any).actions?.[0]?.value;
    const reviewerId = body.user.id;

    if (!actionId) {
      await respond({ text: '❌ Missing action ID.' });
      return;
    }

    try {
      const action = await deps.approvalQueue.approve(actionId, `slack:${reviewerId}`);

      // Execute the now-approved skill
      const skillResult = await deps.registry.executeTool(action.skillName, action.input, {
        user: action.requestedBy,
        role: 'admin', // Already approved by human
      });

      await deps.auditLogger.log({
        user: `slack:${reviewerId}`,
        action: 'slack_approval',
        target: `action:${actionId}`,
        input: { skillName: action.skillName },
        result: 'approved',
      });

      const resultBlocks = 'pendingApproval' in skillResult
        ? [{ type: 'section', text: { type: 'mrkdwn', text: '⚠️ Action generated another approval request.' } }]
        : formatSkillResult(action.skillName, JSON.parse(skillResult.content[0].text));

      await respond({
        replace_original: true,
        blocks: [...formatApprovalConfirmation(actionId, reviewerId, true), ...resultBlocks],
      });
    } catch (error) {
      await respond({ text: `❌ Approval failed: ${error instanceof Error ? error.message : String(error)}` });
    }
  });

  app.action('reject_action', async ({ body, ack, respond }) => {
    await ack();
    const actionId = (body as any).actions?.[0]?.value;
    const reviewerId = body.user.id;

    if (!actionId) {
      await respond({ text: '❌ Missing action ID.' });
      return;
    }

    try {
      await deps.approvalQueue.reject(actionId, `slack:${reviewerId}`, 'Rejected via Slack');

      await deps.auditLogger.log({
        user: `slack:${reviewerId}`,
        action: 'slack_rejection',
        target: `action:${actionId}`,
        input: {},
        result: 'rejected',
      });

      await respond({
        replace_original: true,
        blocks: formatApprovalConfirmation(actionId, reviewerId, false),
      });
    } catch (error) {
      await respond({ text: `❌ Rejection failed: ${error instanceof Error ? error.message : String(error)}` });
    }
  });
}
