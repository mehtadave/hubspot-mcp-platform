import type { SkillRegistry } from '../../mcp-server/registry.js';
import type { ApprovalQueue } from '../../human-in-loop/approval-queue.js';
import type { AuditLogger } from '../../audit/logger.js';

export interface SlackDependencies {
  registry: SkillRegistry;
  approvalQueue: ApprovalQueue;
  auditLogger: AuditLogger;
}

export interface PendingResult {
  pendingApproval: true;
  actionId: string;
  skillName: string;
  description: string;
  riskLevel: string;
  expiresAt: number;
  maskedInput: unknown;
}
