import { z } from 'zod';
import { BaseSkill, type SkillMetadata, type SkillResult, type SkillContext } from '../base-skill.js';
import { portalUrl, PropertiesSchema } from '../skill-types.js';

const Input = z.object({
  dealName: z.string().min(1).max(256).describe('Deal name'),
  pipeline: z.string().optional().describe('Pipeline ID (uses default if omitted)'),
  stage: z.string().optional().describe('Deal stage ID'),
  amount: z.number().optional().describe('Deal amount'),
  closeDate: z.string().optional().describe('Expected close date (ISO 8601)'),
  properties: PropertiesSchema,
});
type In = z.infer<typeof Input>;

const Output = z.object({ dealId: z.string(), dealName: z.string(), createdAt: z.string(), portalUrl: z.string() });
type Out = z.infer<typeof Output>;

class CreateDealSkill extends BaseSkill<In, Out> {
  readonly meta: SkillMetadata = {
    name: 'create_deal',
    description: 'Create a new deal in HubSpot CRM with optional pipeline, stage, and amount.',
    hub: 'crm',
    requiredScopes: ['crm.objects.deals.write'],
    requiresApproval: false,
    destructive: false,
    riskLevel: 'low',
  };
  readonly inputSchema = Input;
  readonly outputSchema = Output;

  async execute(input: In, ctx: SkillContext): Promise<SkillResult<Out>> {
    const start = Date.now();
    try {
      const properties: Record<string, string> = {
        dealname: input.dealName,
        ...(input.pipeline && { pipeline: input.pipeline }),
        ...(input.stage && { dealstage: input.stage }),
        ...(input.amount !== undefined && { amount: String(input.amount) }),
        ...(input.closeDate && { closedate: input.closeDate }),
        ...input.properties,
      };

      const result = await ctx.rateLimiter.add(() =>
        ctx.hubspotClient.crm.deals.basicApi.create({ properties, associations: [] })
      );

      await ctx.auditLogger.log({ user: ctx.user, action: 'create_deal', target: `deal:${result.id}`, input: { dealName: input.dealName }, result: 'success' });

      return this.success({ dealId: result.id, dealName: input.dealName, createdAt: result.createdAt.toISOString(), portalUrl: portalUrl('deal', result.id) }, start, 1);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      return this.fail('HUBSPOT_API_ERROR', msg, msg.includes('429'), start, 1);
    }
  }
}

export default new CreateDealSkill();
