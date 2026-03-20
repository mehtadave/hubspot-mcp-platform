import { z } from 'zod';
import { BaseSkill, type SkillMetadata, type SkillResult, type SkillContext } from '../base-skill.js';

const Input = z.object({
  campaignId: z.string().describe('HubSpot campaign ID'),
});
type In = z.infer<typeof Input>;

const Output = z.object({
  campaignId: z.string(),
  name: z.string(),
  sent: z.number(),
  opens: z.number(),
  clicks: z.number(),
  bounces: z.number(),
  unsubscribes: z.number(),
});
type Out = z.infer<typeof Output>;

class GetCampaignAnalyticsSkill extends BaseSkill<In, Out> {
  readonly meta: SkillMetadata = {
    name: 'get_campaign_analytics',
    description: 'Retrieve analytics for a HubSpot marketing email campaign (opens, clicks, bounces, etc.).',
    hub: 'marketing',
    requiredScopes: ['content'],
    requiresApproval: false,
    destructive: false,
    riskLevel: 'low',
  };
  readonly inputSchema = Input;
  readonly outputSchema = Output;

  async execute(input: In, ctx: SkillContext): Promise<SkillResult<Out>> {
    const start = Date.now();
    try {
      const result = await ctx.rateLimiter.add(() =>
        ctx.hubspotClient.apiRequest({ method: 'GET', path: `/marketing/v3/emails/${input.campaignId}` })
      );
      const data = await (result as Response).json() as Record<string, unknown>;
      const stats = (data.statistics || {}) as Record<string, number>;

      return this.success({
        campaignId: input.campaignId,
        name: (data.name as string) || '',
        sent: stats.sent || 0,
        opens: stats.opens || 0,
        clicks: stats.clicks || 0,
        bounces: stats.bounces || 0,
        unsubscribes: stats.unsubscribes || 0,
      }, start, 1);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      return this.fail('HUBSPOT_API_ERROR', msg, msg.includes('429'), start, 1);
    }
  }
}

export default new GetCampaignAnalyticsSkill();
