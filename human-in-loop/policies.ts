import type { SkillMetadata } from '../skills/base-skill.js';

export interface ApprovalPolicy {
  name: string;
  description: string;
  condition: (skill: SkillMetadata, input: unknown) => boolean;
}

export const DEFAULT_POLICIES: ApprovalPolicy[] = [
  { name: 'destructive-actions', description: 'All destructive actions require approval', condition: (s) => s.destructive },
  { name: 'high-risk', description: 'High-risk actions require approval', condition: (s) => s.riskLevel === 'high' },
  { name: 'requires-approval-flag', description: 'Skills that explicitly require approval', condition: (s) => s.requiresApproval },
  { name: 'content-publishing', description: 'CMS publishing requires approval', condition: (s) => s.hub === 'cms' && s.riskLevel !== 'low' },
  { name: 'workflow-modification', description: 'Workflow/automation changes require approval', condition: (s) => s.name.includes('workflow') || s.name.includes('automation') || s.name.includes('chatflow') },
  { name: 'email-sending', description: 'Sending emails requires approval', condition: (s) => s.requiredScopes.some((sc) => sc.includes('email') || sc.includes('send')) || s.name.includes('email_campaign') },
];

export class PolicyEngine {
  constructor(private policies: ApprovalPolicy[] = DEFAULT_POLICIES) {}

  requiresApproval(skill: SkillMetadata, input: unknown): boolean {
    return this.policies.some((p) => p.condition(skill, input));
  }

  getMatchingPolicies(skill: SkillMetadata, input: unknown): ApprovalPolicy[] {
    return this.policies.filter((p) => p.condition(skill, input));
  }
}
