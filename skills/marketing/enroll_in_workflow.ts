import { z } from 'zod';
import { BaseSkill, type SkillMetadata, type SkillResult, type SkillContext } from '../base-skill.js';

const Input = z.object({
  workflowId: z.string().describe('HubSpot workflow ID'),
  contactEmail: z.string().email().describe('Email of contact to enroll'),
});
type In = z.infer<typeof Input>;

const Output = z.object({ enrolled: z.boolean(), workflowId: z.string(), contactEmail: z.string() });
type Out = z.infer<typeof Output>;

class EnrollInWorkflowSkill extends BaseSkill<In, Out> {
  readonly meta: SkillMetadata = {
    name: 'enroll_in_workflow',
    description: 'Enroll a contact into a HubSpot workflow by email. Requires approval as it triggers automated actions.',
    hub: 'marketing',
    requiredScopes: ['automation'],
    requiresApproval: true,
    destructive: false,
    riskLevel: 'medium',
  };
  readonly inputSchema = Input;
  readonly outputSchema = Output;

  async execute(input: In, ctx: SkillContext): Promise<SkillResult<Out>> {
    const start = Date.now();
    try {
      await ctx.rateLimiter.add(() =>
        ctx.hubspotClient.apiRequest({
          method: 'POST',
          path: `/automation/v2/workflows/${input.workflowId}/enrollments/contacts/${input.contactEmail}`,
        })
      );

      await ctx.auditLogger.log({ user: ctx.user, action: 'enroll_in_workflow', target: `workflow:${input.workflowId}`, input: { contactEmail: input.contactEmail }, result: 'success' });

      return this.success({ enrolled: true, workflowId: input.workflowId, contactEmail: input.contactEmail }, start, 1);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      return this.fail('HUBSPOT_API_ERROR', msg, msg.includes('429'), start, 1);
    }
  }
}

export default new EnrollInWorkflowSkill();
