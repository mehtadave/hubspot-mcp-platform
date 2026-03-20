import { z } from 'zod';
import { BaseSkill, type SkillMetadata, type SkillResult, type SkillContext } from '../base-skill.js';

const StageSchema = z.object({
  label: z.string().describe('Stage name'),
  displayOrder: z.number().int(),
  probability: z.number().min(0).max(1).optional().describe('Win probability (0-1)'),
});

const Input = z.object({
  label: z.string().min(1).describe('Pipeline name'),
  stages: z.array(StageSchema).min(1).describe('Pipeline stages in order'),
  objectType: z.enum(['deals', 'tickets']).default('deals'),
});
type In = z.infer<typeof Input>;

const Output = z.object({ pipelineId: z.string(), label: z.string(), stageCount: z.number() });
type Out = z.infer<typeof Output>;

class CreatePipelineSkill extends BaseSkill<In, Out> {
  readonly meta: SkillMetadata = {
    name: 'create_pipeline',
    description: 'Create a new deal or ticket pipeline in HubSpot. Requires approval as it changes sales/service structure.',
    hub: 'sales', requiredScopes: ['crm.objects.deals.write'], requiresApproval: true, destructive: false, riskLevel: 'medium',
  };
  readonly inputSchema = Input;
  readonly outputSchema = Output;

  async execute(input: In, ctx: SkillContext): Promise<SkillResult<Out>> {
    const start = Date.now();
    try {
      const result = await ctx.rateLimiter.add(() =>
        ctx.hubspotClient.crm.pipelines.pipelinesApi.create(input.objectType, {
          label: input.label,
          displayOrder: 0,
          stages: input.stages.map((s, i) => ({
            label: s.label,
            displayOrder: s.displayOrder ?? i,
            metadata: s.probability !== undefined ? { probability: String(s.probability) } : {},
          })),
        })
      );

      await ctx.auditLogger.log({ user: ctx.user, action: 'create_pipeline', target: `pipeline:${result.id}`, input: { label: input.label }, result: 'success' });
      return this.success({ pipelineId: result.id, label: result.label, stageCount: result.stages.length }, start, 1);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      return this.fail('HUBSPOT_API_ERROR', msg, msg.includes('429'), start, 1);
    }
  }
}

export default new CreatePipelineSkill();
