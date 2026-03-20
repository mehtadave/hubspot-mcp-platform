import type { SkillResult } from '../../skills/base-skill.js';
import type { ToolDefinition } from '../../mcp-server/types.js';
import type { PendingAction } from '../../human-in-loop/approval-queue.js';

type Block = Record<string, unknown>;

export function formatSkillResult(skillName: string, result: SkillResult): Block[] {
  if (result.success) {
    return [
      { type: 'section', text: { type: 'mrkdwn', text: `✅ *${skillName}* completed successfully` } },
      { type: 'section', text: { type: 'mrkdwn', text: `\`\`\`${JSON.stringify(result.data, null, 2)}\`\`\`` } },
      { type: 'context', elements: [{ type: 'mrkdwn', text: `⏱ ${result.metadata.executionTimeMs}ms · ${result.metadata.hubspotRequestCount} API calls` }] },
    ];
  }
  return [{ type: 'section', text: { type: 'mrkdwn', text: `❌ *${skillName}* failed: ${result.error?.message}\nCode: \`${result.error?.code}\` · Retryable: ${result.error?.retryable ? 'Yes' : 'No'}` } }];
}

export function formatToolList(tools: ToolDefinition[]): Block[] {
  const grouped = new Map<string, ToolDefinition[]>();
  for (const t of tools) {
    const hub = (t as any).hub || 'general';
    if (!grouped.has(hub)) grouped.set(hub, []);
    grouped.get(hub)!.push(t);
  }

  const blocks: Block[] = [{ type: 'header', text: { type: 'plain_text', text: '📋 Available HubSpot Skills' } }];
  for (const [hub, hubTools] of grouped) {
    blocks.push({
      type: 'section',
      text: { type: 'mrkdwn', text: `*${hub.toUpperCase()}*\n${hubTools.map((t) => `• \`${t.name}\` — ${t.description}`).join('\n')}` },
    });
  }
  return blocks;
}

export function formatPendingList(pending: PendingAction[]): Block[] {
  if (pending.length === 0) {
    return [{ type: 'section', text: { type: 'mrkdwn', text: '✅ No pending approvals.' } }];
  }
  return [
    { type: 'header', text: { type: 'plain_text', text: `⏳ ${pending.length} Pending Approval(s)` } },
    ...pending.map((a) => ({
      type: 'section',
      text: { type: 'mrkdwn', text: `*${a.skillName}* (${a.riskLevel} risk)\nID: \`${a.id}\` · By: ${a.requestedBy}\nExpires: <!date^${Math.floor(a.expiresAt.getTime() / 1000)}^{date_short_pretty} at {time}|soon>` },
    })),
  ];
}

export function formatPendingApproval(actionId: string, skillName: string, riskLevel: string, description: string, requestedBy: string, expiresAt: number, maskedInput: unknown): Block[] {
  return [
    { type: 'section', text: { type: 'mrkdwn', text: `🔔 *Approval Required*\n\n*Skill:* \`${skillName}\`\n*Requested by:* <@${requestedBy}>\n*Risk:* ${riskLevel}\n*Description:* ${description}\n*Expires:* <!date^${Math.floor(expiresAt / 1000)}^{date_short_pretty} at {time}|soon>` } },
    { type: 'section', text: { type: 'mrkdwn', text: `*Input:*\n\`\`\`${JSON.stringify(maskedInput, null, 2)}\`\`\`` } },
    { type: 'actions', elements: [
      { type: 'button', text: { type: 'plain_text', text: '✅ Approve' }, style: 'primary', action_id: 'approve_action', value: actionId },
      { type: 'button', text: { type: 'plain_text', text: '❌ Reject' }, style: 'danger', action_id: 'reject_action', value: actionId },
    ] },
  ];
}

export function formatApprovalConfirmation(actionId: string, reviewerId: string, approved: boolean): Block[] {
  return [{ type: 'section', text: { type: 'mrkdwn', text: `${approved ? '✅ *Approved*' : '❌ *Rejected*'} by <@${reviewerId}> (Action: \`${actionId}\`)` } }];
}
