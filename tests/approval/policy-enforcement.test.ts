import { describe, it, expect } from 'vitest';
import { PolicyEngine } from '../../human-in-loop/policies.js';
import type { SkillMetadata } from '../../skills/base-skill.js';

describe('PolicyEngine', () => {
  const engine = new PolicyEngine();

  const lowRiskSkill: SkillMetadata = {
    name: 'search_contacts', description: '', hub: 'crm',
    requiredScopes: ['crm.objects.contacts.read'], requiresApproval: false, destructive: false, riskLevel: 'low',
  };

  const highRiskCmsSkill: SkillMetadata = {
    name: 'create_page', description: '', hub: 'cms',
    requiredScopes: ['content'], requiresApproval: true, destructive: false, riskLevel: 'high',
  };

  const emailSkill: SkillMetadata = {
    name: 'create_email_campaign', description: '', hub: 'marketing',
    requiredScopes: ['content'], requiresApproval: true, destructive: false, riskLevel: 'high',
  };

  it('does not require approval for low-risk read operations', () => {
    expect(engine.requiresApproval(lowRiskSkill, {})).toBe(false);
  });

  it('requires approval for high-risk CMS operations', () => {
    expect(engine.requiresApproval(highRiskCmsSkill, {})).toBe(true);
  });

  it('requires approval for email campaigns', () => {
    expect(engine.requiresApproval(emailSkill, {})).toBe(true);
  });

  it('returns matching policy names', () => {
    const matches = engine.getMatchingPolicies(highRiskCmsSkill, {});
    const names = matches.map((m) => m.name);
    expect(names).toContain('high-risk');
    expect(names).toContain('requires-approval-flag');
    expect(names).toContain('content-publishing');
  });
});
