import type { AuditLogger } from '../audit/logger.js';
import type { ApprovalQueue } from './approval-queue.js';

export class OverrideManager {
  constructor(private queue: ApprovalQueue, private auditLogger: AuditLogger) {}

  async requestOverride(actionId: string, requestedBy: string, justification: string): Promise<void> {
    const action = await this.queue.override(actionId, requestedBy, justification);

    await this.auditLogger.log({
      user: requestedBy,
      action: 'approval_override',
      target: `action:${actionId}`,
      input: { skillName: action.skillName, justification },
      result: 'override_granted',
    });
  }
}
