import { z } from 'zod';
import { BaseSkill, type SkillMetadata, type SkillResult, type SkillContext } from '../base-skill.js';

const Input = z.object({
  pipelineId: z.string().describe('Pipeline ID to forecast'),
  period: z.enum(['this_month', 'this_quarter', 'this_year']).default('this_quarter'),
});
type In = z.infer<typeof Input>;
const Output = z.object({ pipelineId: z.string(), totalDeals: z.number(), totalValue: z.number(), weightedValue: z.number(), stageBreakdown: z.array(z.object({ stage: z.string(), count: z.number(), value: z.number() })) });
type Out = z.infer<typeof Output>;

class GetForecastSkill extends BaseSkill<In, Out> {
  readonly meta: SkillMetadata = {
    name: 'get_forecast', description: 'Get a sales forecast summary for a pipeline, broken down by stage with weighted values.',
    hub: 'sales', requiredScopes: ['crm.objects.deals.read'], requiresApproval: false, destructive: false, riskLevel: 'low',
  };
  readonly inputSchema = Input;
  readonly outputSchema = Output;

  async execute(input: In, ctx: SkillContext): Promise<SkillResult<Out>> {
    const start = Date.now();
    let reqs = 0;
    try {
      // Get pipeline stages for probability data
      reqs++;
      const pipeline = await ctx.rateLimiter.add(() =>
        ctx.hubspotClient.crm.pipelines.pipelinesApi.getById('deals', input.pipelineId)
      );
      const stageProbs = new Map(pipeline.stages.map((s) => [s.id, parseFloat(s.metadata?.probability || '0')]));

      // Search deals in pipeline
      reqs++;
      const deals = await ctx.rateLimiter.add(() =>
        ctx.hubspotClient.crm.deals.searchApi.doSearch({
          filterGroups: [{ filters: [{ propertyName: 'pipeline', operator: 'EQ', value: input.pipelineId }] }],
          properties: ['dealstage', 'amount', 'closedate'],
          limit: 100, after: '0', sorts: [],
        })
      );

      const stageMap = new Map<string, { count: number; value: number }>();
      let totalValue = 0;
      let weightedValue = 0;

      for (const deal of deals.results) {
        const stage = deal.properties.dealstage || 'unknown';
        const amount = parseFloat(deal.properties.amount || '0');
        const prob = stageProbs.get(stage) || 0;

        totalValue += amount;
        weightedValue += amount * prob;

        const entry = stageMap.get(stage) || { count: 0, value: 0 };
        entry.count++;
        entry.value += amount;
        stageMap.set(stage, entry);
      }

      const stageBreakdown = Array.from(stageMap.entries()).map(([stage, data]) => ({
        stage, count: data.count, value: data.value,
      }));

      return this.success({ pipelineId: input.pipelineId, totalDeals: deals.total, totalValue, weightedValue, stageBreakdown }, start, reqs);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      return this.fail('HUBSPOT_API_ERROR', msg, msg.includes('429'), start, reqs);
    }
  }
}
export default new GetForecastSkill();
