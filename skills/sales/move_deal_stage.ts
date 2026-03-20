import { z } from 'zod';
import { BaseSkill, type SkillMetadata, type SkillResult, type SkillContext } from '../base-skill.js';
import { portalUrl } from '../skill-types.js';

const Input = z.object({
  dealId: z.string().describe('HubSpot deal ID'),
  stageId: z.string().describe('Target deal stage ID'),
  pipeline: z.string().optional().describe('Pipeline ID (if changing pipelines)'),
});
type In = z.infer<typeof Input>;
const Output = z.object({ dealId: z.string(), newStage: z.string(), updatedAt: z.string(), portalUrl: z.string() });
type Out = z.infer<typeof Output>;

class MoveDealStageSkill extends BaseSkill<In, Out> {
  readonly meta: SkillMetadata = {
    name: 'move_deal_stage', description: 'Move a deal to a different stage in its pipeline.',
    hub: 'sales', requiredScopes: ['crm.objects.deals.write'], requiresApproval: false, destructive: false, riskLevel: 'low',
  };
  readonly inputSchema = Input;
  readonly outputSchema = Output;

  async execute(input: In, ctx: SkillContext): Promise<SkillResult<Out>> {
    const start = Date.now();
    try {
      const props: Record<string, string> = { dealstage: input.stageId };
      if (input.pipeline) props.pipeline = input.pipeline;

      const result = await ctx.rateLimiter.add(() =>
        ctx.hubspotClient.crm.deals.basicApi.update(input.dealId, { properties: props })
      );
      await ctx.auditLogger.log({ user: ctx.user, action: 'move_deal_stage', target: `deal:${input.dealId}`, input: { stageId: input.stageId }, result: 'success' });
      return this.success({ dealId: result.id, newStage: input.stageId, updatedAt: result.updatedAt.toISOString(), portalUrl: portalUrl('deal', result.id) }, start, 1);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      return this.fail('HUBSPOT_API_ERROR', msg, msg.includes('429'), start, 1);
    }
  }
}
export default new MoveDealStageSkill();
