import { z } from 'zod';
import { BaseSkill, type SkillMetadata, type SkillResult, type SkillContext } from '../base-skill.js';

const Input = z.object({
  name: z.string().min(1).describe('Automation name'),
  triggerType: z.enum(['form_submission', 'property_change', 'date_based', 'event']).describe('What triggers the automation'),
  triggerConfig: z.record(z.string(), z.unknown()).describe('Trigger-specific configuration'),
  actions: z.array(z.object({
    type: z.enum(['set_property', 'send_email', 'create_task', 'enroll_workflow', 'delay']),
    config: z.record(z.string(), z.unknown()),
  })).min(1).describe('Ordered list of automation actions'),
});
type In = z.infer<typeof Input>;
const Output = z.object({ automationId: z.string(), name: z.string(), status: z.string() });
type Out = z.infer<typeof Output>;

class CreateAutomationSkill extends BaseSkill<In, Out> {
  readonly meta: SkillMetadata = {
    name: 'create_automation', description: 'Create a custom automation rule in HubSpot Operations Hub. Requires approval.',
    hub: 'operations', requiredScopes: ['automation'], requiresApproval: true, destructive: false, riskLevel: 'medium',
  };
  readonly inputSchema = Input;
  readonly outputSchema = Output;

  async execute(input: In, ctx: SkillContext): Promise<SkillResult<Out>> {
    const start = Date.now();
    try {
      const result = await ctx.rateLimiter.add(() =>
        ctx.hubspotClient.apiRequest({
          method: 'POST', path: '/automation/v4/actions',
          body: { name: input.name, triggerType: input.triggerType, triggerConfig: input.triggerConfig, actions: input.actions },
        })
      );
      const data = await (result as Response).json() as { id: string; name: string; status: string };
      await ctx.auditLogger.log({ user: ctx.user, action: 'create_automation', target: `automation:${data.id}`, input: { name: input.name }, result: 'success' });
      return this.success({ automationId: data.id, name: data.name, status: data.status || 'draft' }, start, 1);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      return this.fail('HUBSPOT_API_ERROR', msg, msg.includes('429'), start, 1);
    }
  }
}
export default new CreateAutomationSkill();
