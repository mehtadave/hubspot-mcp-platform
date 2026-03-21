import { zodToJsonSchema } from 'zod-to-json-schema';
import type { BaseSkill } from '../skills/base-skill.js';
import type { ToolDefinition, ToolResult, ExecutionContext, PendingApprovalResult } from './types.js';
import type { SkillContext } from '../skills/base-skill.js';
import { validateInput } from './middleware.js';
import { RBACManager, type Role } from '../security/rbac.js';
import { PolicyEngine } from '../human-in-loop/policies.js';
import { ApprovalQueue } from '../human-in-loop/approval-queue.js';
import { AuditLogger } from '../audit/logger.js';
import { PIIMasker } from '../security/pii-masker.js';
import PQueue from 'p-queue';
import type { Client } from '@hubspot/api-client';

export class SkillRegistry {
  private skills: Map<string, BaseSkill> = new Map();
  private rbac: RBACManager;
  private policyEngine: PolicyEngine;
  private piiMasker: PIIMasker;

  constructor(
    private approvalQueue: ApprovalQueue,
    private auditLogger: AuditLogger,
    private hubspotClient: Client,
    private rateLimiter: PQueue
  ) {
    this.rbac = new RBACManager();
    this.policyEngine = new PolicyEngine();
    this.piiMasker = new PIIMasker();
  }

  /** Register a skill manually. */
  register(skill: BaseSkill): void {
    this.skills.set(skill.name, skill);
  }

  /** Discover and register all skills from Hub barrel exports. */
  async discoverSkills(): Promise<void> {
    const hubs = ['crm', 'marketing', 'sales', 'service', 'cms', 'operations', 'strategy'];

    for (const hub of hubs) {
      try {
        const module = await import(`../skills/${hub}/index.js`);
        for (const [, skill] of Object.entries(module)) {
          if (skill && typeof skill === 'object' && 'name' in skill && 'execute' in skill) {
            this.register(skill as BaseSkill);
          }
        }
      } catch (err) {
        console.warn(`[registry] Could not load skills from ${hub}:`, err);
      }
    }

    console.log(`[registry] ${this.skills.size} skills registered`);
  }

  /** Return all skills as MCP tool definitions. */
  listTools(): ToolDefinition[] {
    return Array.from(this.skills.values()).map((skill) => ({
      name: skill.name,
      description: skill.description,
      inputSchema: zodToJsonSchema(skill.inputSchema) as Record<string, unknown>,
    }));
  }

  /** Execute a tool by name, enforcing RBAC, approval, and audit. */
  async executeTool(
    name: string,
    args: unknown,
    ctx: ExecutionContext
  ): Promise<ToolResult | PendingApprovalResult> {
    const skill = this.skills.get(name);
    if (!skill) {
      return {
        content: [{ type: 'text', text: `Unknown tool: ${name}. Use list_tools to see available skills.` }],
        isError: true,
      };
    }

    // 1. RBAC check
    const requiredPerms = this.rbac.getRequiredPermissions(skill.meta);
    if (!this.rbac.checkPermission(ctx.role as Role, requiredPerms)) {
      return {
        content: [{ type: 'text', text: `Permission denied. Role '${ctx.role}' cannot execute '${name}'.` }],
        isError: true,
      };
    }

    // 2. Validate input
    const validation = validateInput(skill.inputSchema, args);
    if (!validation.valid) {
      return {
        content: [{ type: 'text', text: validation.error || 'Invalid input' }],
        isError: true,
      };
    }

    // 3. Approval check
    if (this.policyEngine.requiresApproval(skill.meta, validation.data)) {
      const maskedInput = this.piiMasker.maskObject(validation.data);
      const actionId = await this.approvalQueue.submit({
        skillName: name,
        input: validation.data,
        requestedBy: ctx.user,
        riskLevel: skill.meta.riskLevel,
        description: `Execute ${name}: ${skill.description}`,
      });

      await this.auditLogger.log({
        user: ctx.user,
        action: 'approval_requested',
        target: `skill:${name}`,
        input: { actionId },
        result: 'pending',
      });

      return {
        pendingApproval: true,
        actionId,
        skillName: name,
        description: `Action requires human approval. Use 'check_approval_status' with ID: ${actionId}`,
        riskLevel: skill.meta.riskLevel,
        expiresAt: Date.now() + 300_000,
        maskedInput,
      };
    }

    // 4. Execute
    const skillContext: SkillContext = {
      hubspotClient: this.hubspotClient,
      auditLogger: this.auditLogger,
      user: ctx.user,
      rateLimiter: this.rateLimiter,
    };

    const result = await skill.execute(validation.data, skillContext);

    // 5. Audit
    await this.auditLogger.log({
      user: ctx.user,
      action: name,
      target: `skill:${name}`,
      input: this.piiMasker.maskObject(validation.data),
      result: result.success ? 'success' : 'error',
      error: result.error?.message,
    });

    // 6. Return
    return {
      content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
      isError: !result.success,
    };
  }
}
